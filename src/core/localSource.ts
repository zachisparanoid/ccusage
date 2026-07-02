import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Dirent } from 'node:fs';
import { WINDOW_IDS } from '../types.js';
import type { RawUsageData, RawWindow, UsageAccount, WindowId } from '../types.js';
import { getProjectsDir } from './paths.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// Files at or under this size are read whole (as a Buffer, never decoded to
// a JS string in full — see accumulateWholeFile) instead of via
// createReadStream/readline. This threshold exists purely as a memory-safety
// ceiling against a pathological single file, not for performance: on a
// real, heavily-used account (934 in-window files, 294MB, up to 30MB for a
// single file), the whole-file Buffer approach processed everything —
// including the 30MB files — in ~1.5s total, while line-by-line streaming
// (createReadStream+readline) took 4s+ regardless of concurrency, because
// its cost is per-file/per-line setup overhead rather than disk throughput.
// 20MB comfortably covers every file size observed there with headroom.
export const STREAM_THRESHOLD_BYTES = 20 * 1024 * 1024;

// Buffer.prototype.indexOf resolves this once instead of re-encoding a
// string literal on every call.
const NEWLINE_BYTE = 10; // '\n'
const USAGE_NEEDLE = Buffer.from('"usage"');

// Matches Claude Code's premium/reasoning-tier model ids (e.g.
// "claude-opus-4-8", "claude-fable-5") — "Fable" is this account's current
// premium tier, "opus" covers older premium-tier ids and the API's own
// legacy `seven_day_opus` naming.
const PREMIUM_MODEL_PATTERN = /opus|fable/i;

export const LOCAL_ESTIMATE_WARNING =
  'Live usage unavailable — showing estimate from local session logs (limits unknown).';

interface Accumulator {
  allTokens: number;
  premiumTokens: number;
  earliestTs: number | null;
  unreadableFiles: number;
  /**
   * Claude Code writes more than one JSONL line for a single logical turn
   * (each with its own line `uuid`, chained via `parentUuid`, but sharing
   * one `message.id`/`requestId`) — a checkpoint/replay artifact of how the
   * transcript is persisted, not one API call per line. Every line in such
   * a group repeats the *same* usage numbers, so counting every line
   * multiplies real usage by the group size (observed 2-3x on real data).
   * This set makes sure each underlying API call is only counted once,
   * keyed by whichever of message.id / requestId is present.
   */
  seenCallIds: Set<string>;
}

interface SessionUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface SessionLine {
  timestamp?: string;
  requestId?: string;
  message?: {
    id?: string;
    model?: string;
    usage?: SessionUsage;
  };
}

export interface LocalSourceOptions {
  claudeHome?: string;
  now?: number;
}

/**
 * Aggregates trailing-7-day token usage from local session transcripts as a
 * fallback when the live API is unavailable. Always marks its windows
 * `estimated: true` with `limit: null` — this is a best-effort local
 * approximation, not an authoritative count of plan quota.
 */
export async function collectLocalUsage(opts: LocalSourceOptions = {}): Promise<RawUsageData> {
  const now = opts.now ?? Date.now();
  const cutoff = now - SEVEN_DAYS_MS;
  const warnings: string[] = [LOCAL_ESTIMATE_WARNING];
  const account: UsageAccount = { email: null, plan: null };

  const allFiles = await findJsonlFiles(getProjectsDir(opts.claudeHome));
  const relevantFiles = await filterByMtime(allFiles, cutoff);

  const acc: Accumulator = {
    allTokens: 0,
    premiumTokens: 0,
    earliestTs: null,
    unreadableFiles: 0,
    seenCallIds: new Set(),
  };

  await accumulateFiles(relevantFiles, cutoff, acc);

  if (acc.unreadableFiles > 0) {
    warnings.push(
      `Could not read ${acc.unreadableFiles} session log file${acc.unreadableFiles === 1 ? '' : 's'}; they were skipped.`,
    );
  }

  if (acc.earliestTs === null) {
    return { source: 'local', account, windows: [], warnings };
  }

  const resetsAt = new Date(acc.earliestTs + SEVEN_DAYS_MS).toISOString();
  const windows: RawWindow[] = [
    rawTokenWindow(WINDOW_IDS.weekAll, 'Current week (all models)', acc.allTokens, resetsAt),
    rawTokenWindow(WINDOW_IDS.weekFable, 'Current week (Fable)', acc.premiumTokens, resetsAt),
  ];

  return { source: 'local', account, windows, warnings };
}

function rawTokenWindow(id: WindowId, label: string, used: number, resetsAt: string): RawWindow {
  return { id, label, used, limit: null, unit: 'tokens', resetsAt, estimated: true };
}

async function findJsonlFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // missing/unreadable directory — nothing to scan, not an error
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        results.push(full);
      }
    }
  }

  await walk(rootDir);
  return results;
}

interface FileCandidate {
  path: string;
  /** Infinity when stat() itself failed, so the file still gets attempted
   *  (and its failure counted) via the streaming path below. */
  size: number;
}

/**
 * Session logs are append-only, so a file's mtime is always >= the
 * timestamp of its last written line. Skipping files last touched before
 * the 7-day cutoff avoids reading logs that cannot possibly contain
 * in-window activity — this is what keeps a large `~/.claude` history
 * (thousands of session files) from making every run feel slow. The size
 * captured here is reused by accumulateFile() to pick a read strategy,
 * avoiding a second stat() per file.
 */
async function filterByMtime(files: string[], cutoffMs: number): Promise<FileCandidate[]> {
  const checked = await Promise.all(
    files.map(async (file): Promise<FileCandidate | null> => {
      try {
        const info = await stat(file);
        return info.mtimeMs >= cutoffMs ? { path: file, size: info.size } : null;
      } catch {
        return { path: file, size: Infinity }; // let the read step surface/report the failure
      }
    }),
  );
  return checked.filter((f): f is FileCandidate => f !== null);
}

// Bounded concurrency across files. Node stays single-threaded so this
// doesn't parallelize JSON.parse's CPU cost, but it does let one file's
// disk I/O overlap with another file's work.
const FILE_CONCURRENCY = 8;

async function accumulateFiles(
  files: FileCandidate[],
  cutoffMs: number,
  acc: Accumulator,
): Promise<void> {
  let nextIndex = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = nextIndex++;
      if (i >= files.length) return;
      await accumulateFile(files[i]!, cutoffMs, acc);
    }
  }
  const workerCount = Math.min(FILE_CONCURRENCY, files.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

async function accumulateFile(
  file: FileCandidate,
  cutoffMs: number,
  acc: Accumulator,
): Promise<void> {
  if (file.size <= STREAM_THRESHOLD_BYTES) {
    await accumulateWholeFile(file.path, cutoffMs, acc);
  } else {
    await accumulateFileStreaming(file.path, cutoffMs, acc);
  }
}

/**
 * Reads the whole file as a raw Buffer — never decoded to a JS string in
 * full — and finds line boundaries with Buffer#indexOf (native code, not a
 * JS-level loop). Each line is only UTF-8 decoded if a cheap byte-level
 * search finds `"usage"` in it first. Most lines in a transcript (user
 * turns, tool_use/tool_result blocks, system reminders) don't, so this
 * skips decoding and JSON.parse entirely for the majority of the file —
 * decoding the *entire* file upfront (e.g. `readFile(path, 'utf8')`) turned
 * out to be the actual bottleneck, not disk I/O or JSON.parse itself.
 */
async function accumulateWholeFile(
  filePath: string,
  cutoffMs: number,
  acc: Accumulator,
): Promise<void> {
  let buf: Buffer;
  try {
    buf = await readFile(filePath);
  } catch {
    acc.unreadableFiles += 1;
    return;
  }

  let start = 0;
  let newlineIndex: number;
  while ((newlineIndex = buf.indexOf(NEWLINE_BYTE, start)) !== -1) {
    processBufferLine(buf, start, newlineIndex, cutoffMs, acc);
    start = newlineIndex + 1;
  }
  if (start < buf.length) {
    processBufferLine(buf, start, buf.length, cutoffMs, acc);
  }
}

function processBufferLine(
  buf: Buffer,
  start: number,
  end: number,
  cutoffMs: number,
  acc: Accumulator,
): void {
  if (end <= start) return; // empty line
  const lineBuf = buf.subarray(start, end);
  if (lineBuf.indexOf(USAGE_NEEDLE) === -1) return;
  processLine(lineBuf.toString('utf8'), cutoffMs, acc);
}

/** True line-by-line streaming, never holding the whole file in memory —
 *  reserved for the rare file above STREAM_THRESHOLD_BYTES. */
async function accumulateFileStreaming(
  filePath: string,
  cutoffMs: number,
  acc: Accumulator,
): Promise<void> {
  try {
    const stream = createReadStream(filePath, { encoding: 'utf8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.trim()) processLine(line, cutoffMs, acc);
    }
  } catch {
    acc.unreadableFiles += 1;
  }
}

function processLine(line: string, cutoffMs: number, acc: Accumulator): void {
  // A full JSON.parse is the expensive step; most lines in a transcript
  // (user turns, tool_use/tool_result blocks, system reminders) don't
  // carry a message.usage object at all, so a cheap substring check first
  // skips parsing the majority of lines outright.
  if (!line.includes('"usage"')) return;

  let parsed: SessionLine;
  try {
    parsed = JSON.parse(line);
  } catch {
    return; // corrupt line — skip silently, per spec
  }

  const usage = parsed.message?.usage;
  if (!usage || !parsed.timestamp) return;

  const ts = Date.parse(parsed.timestamp);
  if (Number.isNaN(ts) || ts < cutoffMs) return;

  const callId = parsed.message?.id ?? parsed.requestId;
  if (callId) {
    if (acc.seenCallIds.has(callId)) return; // duplicate line for the same turn — already counted
    acc.seenCallIds.add(callId);
  }

  const tokens = sumTokens(usage);
  if (tokens <= 0) return;

  acc.allTokens += tokens;
  acc.earliestTs = acc.earliestTs === null ? ts : Math.min(acc.earliestTs, ts);

  if (parsed.message?.model && PREMIUM_MODEL_PATTERN.test(parsed.message.model)) {
    acc.premiumTokens += tokens;
  }
}

function sumTokens(usage: SessionUsage): number {
  return (
    safeNumber(usage.input_tokens) +
    safeNumber(usage.output_tokens) +
    safeNumber(usage.cache_read_input_tokens) +
    safeNumber(usage.cache_creation_input_tokens)
  );
}

function safeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

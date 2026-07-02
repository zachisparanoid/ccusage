import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  collectLocalUsage,
  LOCAL_ESTIMATE_WARNING,
  STREAM_THRESHOLD_BYTES,
} from '../src/core/localSource.js';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'session.sample.jsonl');
// Anchors the 7-day cutoff for every test; the fixture's timestamps were
// hand-picked against this exact value (see the file layout comment there).
const NOW = new Date('2026-07-02T12:00:00.000Z').getTime();

let claudeHome: string;

beforeEach(async () => {
  claudeHome = await mkdtemp(join(tmpdir(), 'ccusage-local-'));
});

afterEach(async () => {
  await rm(claudeHome, { recursive: true, force: true });
});

async function seedProject(relativeJsonlPath: string, content: string): Promise<void> {
  const full = join(claudeHome, 'projects', relativeJsonlPath);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, content, 'utf8');
}

describe('collectLocalUsage', () => {
  it('sums tokens once per unique call, buckets premium models, and windows the trailing 7 days', async () => {
    const fixtureContent = await readFile(FIXTURE, 'utf8');
    await seedProject(join('my-project', 'session-a.jsonl'), fixtureContent);

    const result = await collectLocalUsage({ claudeHome, now: NOW });

    expect(result.source).toBe('local');
    expect(result.warnings).toContain(LOCAL_ESTIMATE_WARNING);

    const all = result.windows.find((w) => w.id === 'week_all');
    const fable = result.windows.find((w) => w.id === 'week_fable');
    expect(all).toBeDefined();
    expect(fable).toBeDefined();

    // req_AAA1/msg_AAA1 appears twice (a duplicate checkpoint line) and must
    // only be counted once: 1000+500+200+300 = 2000. Plus msg_BBB2 (fable,
    // 5000+1000+0+4000=10000) and msg_CCC3 (opus, 2000+800+1200+0=4000).
    // msg_OLD is outside the 7-day window, msg_ZERO sums to 0 and is
    // dropped, msg_NOTS has no timestamp, and the corrupt line is skipped.
    expect(all!.used).toBe(16000);
    expect(fable!.used).toBe(14000); // msg_BBB2 (fable) + msg_CCC3 (opus) — sonnet excluded
    expect(all!.limit).toBeNull();
    expect(all!.unit).toBe('tokens');
    expect(all!.estimated).toBe(true);
    expect(fable!.estimated).toBe(true);

    // resetsAt = earliest *counted* activity (msg_AAA1 @ 2026-06-26T10:00:00Z) + 7 days.
    expect(all!.resetsAt).toBe('2026-07-03T10:00:00.000Z');
    expect(fable!.resetsAt).toBe(all!.resetsAt);
  });

  it('never double-counts a duplicated message id across repeated lines', async () => {
    const dupe = [
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-07-01T00:00:00.000Z',
        requestId: 'req_X',
        message: {
          id: 'msg_X',
          model: 'claude-sonnet-5',
          usage: { input_tokens: 100, output_tokens: 100 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-07-01T00:00:01.000Z',
        requestId: 'req_X',
        message: {
          id: 'msg_X',
          model: 'claude-sonnet-5',
          usage: { input_tokens: 100, output_tokens: 100 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-07-01T00:00:02.000Z',
        requestId: 'req_X',
        message: {
          id: 'msg_X',
          model: 'claude-sonnet-5',
          usage: { input_tokens: 100, output_tokens: 100 },
        },
      }),
    ].join('\n');
    await seedProject(join('proj', 'dupe.jsonl'), dupe);

    const result = await collectLocalUsage({ claudeHome, now: NOW });
    const all = result.windows.find((w) => w.id === 'week_all');
    expect(all!.used).toBe(200); // one call's worth, not three
  });

  it('aggregates across multiple nested project files', async () => {
    const line = (id: string, ts: string, tokens: number) =>
      JSON.stringify({
        type: 'assistant',
        timestamp: ts,
        message: { id, model: 'claude-sonnet-5', usage: { input_tokens: tokens } },
      });
    await seedProject(
      join('proj-a', 'nested', 'deep', 's1.jsonl'),
      line('msg_1', '2026-07-01T00:00:00.000Z', 111),
    );
    await seedProject(join('proj-b', 's2.jsonl'), line('msg_2', '2026-07-01T00:00:00.000Z', 222));

    const result = await collectLocalUsage({ claudeHome, now: NOW });
    const all = result.windows.find((w) => w.id === 'week_all');
    expect(all!.used).toBe(333);
  });

  it('returns no windows when there is nothing to scan', async () => {
    const result = await collectLocalUsage({ claudeHome, now: NOW });
    expect(result.windows).toEqual([]);
    expect(result.warnings).toContain(LOCAL_ESTIMATE_WARNING);
  });

  it('handles a small file (under the streaming threshold) via the whole-read fast path', async () => {
    const lines: string[] = [];
    for (let i = 0; i < 5000; i += 1) {
      lines.push(
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-07-01T00:00:00.000Z',
          message: { id: `msg_${i}`, model: 'claude-sonnet-5', usage: { input_tokens: 1 } },
        }),
      );
    }
    const content = lines.join('\n');
    expect(content.length).toBeLessThan(STREAM_THRESHOLD_BYTES); // asserts this exercises the fast path
    await seedProject(join('small', 'small.jsonl'), content);

    const result = await collectLocalUsage({ claudeHome, now: NOW });
    const all = result.windows.find((w) => w.id === 'week_all');
    expect(all!.used).toBe(5000);
  });

  it('handles a file over the streaming threshold via true line-by-line streaming', async () => {
    // Each line is padded with a dummy field so the file comfortably
    // exceeds STREAM_THRESHOLD_BYTES with far fewer than a million
    // JSON.stringify calls, keeping the test itself fast.
    const padding = 'x'.repeat(4096);
    const lineCount = Math.ceil((STREAM_THRESHOLD_BYTES * 1.2) / (padding.length + 150));
    const lines: string[] = [];
    for (let i = 0; i < lineCount; i += 1) {
      lines.push(
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-07-01T00:00:00.000Z',
          message: { id: `msg_${i}`, model: 'claude-opus-4-8', usage: { input_tokens: 1 } },
          padding,
        }),
      );
    }
    const content = lines.join('\n');
    expect(content.length).toBeGreaterThan(STREAM_THRESHOLD_BYTES); // asserts this exercises the streaming path
    await seedProject(join('big', 'huge.jsonl'), content);

    const result = await collectLocalUsage({ claudeHome, now: NOW });
    const all = result.windows.find((w) => w.id === 'week_all');
    const fable = result.windows.find((w) => w.id === 'week_fable');
    expect(all!.used).toBe(lineCount);
    expect(fable!.used).toBe(lineCount); // every line uses an opus model id
  });
});

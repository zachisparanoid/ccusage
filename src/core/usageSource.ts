import { NotAuthenticatedError, TokenExpiredError } from '../errors.js';
import { WINDOW_IDS } from '../types.js';
import type { CliOptions, RawUsageData, ResolvedCredentials, UsageReport } from '../types.js';
import { fetchApiUsage } from './apiSource.js';
import {
  isTokenExpired,
  loadAccountEnrichment,
  loadCredentials,
  planLabel,
} from './credentials.js';
import { collectLocalUsage } from './localSource.js';
import { normalize } from './normalize.js';

export interface GetUsageReportOptions {
  source: CliOptions['source'];
  claudeHome?: string;
  now?: number;
}

const REQUIRED_IDS: readonly string[] = [WINDOW_IDS.weekAll, WINDOW_IDS.weekFable];

const EXPIRED_TOKEN_NOTE =
  'Your Claude Code session token appears expired — showing a local estimate instead.';
const MISSING_WINDOWS_NOTE =
  'Live usage response was missing the weekly windows — falling back to local session logs.';

/**
 * The single entry point every command goes through. Owns the auto ->
 * (api, then local fallback) policy described in the spec; api.ts/local.ts
 * stay dumb about *when* they get used.
 */
export async function getUsageReport(opts: GetUsageReportOptions): Promise<UsageReport> {
  const now = opts.now ?? Date.now();
  const fetchedAt = new Date(now).toISOString();

  if (opts.source === 'api') {
    const creds = await requireCredentials(opts.claudeHome);
    if (isTokenExpired(creds, now)) throw new TokenExpiredError();
    const raw = await fetchApiUsage(creds);
    // Forced api mode never falls back — emit whatever was found, per spec.
    return normalize(raw, fetchedAt);
  }

  if (opts.source === 'local') {
    // Forcing the local data source only affects where the *numbers* come
    // from — a credentials file, if one happens to exist, is still fair
    // game for enriching the header with an email/plan.
    const creds = await loadCredentials(opts.claudeHome);
    const raw = await withAccountEnrichment(
      await collectLocalUsage({ claudeHome: opts.claudeHome, now }),
      creds,
    );
    return finalizeOrThrowNoData(raw, fetchedAt);
  }

  return autoResolve(opts, now, fetchedAt);
}

async function autoResolve(
  opts: GetUsageReportOptions,
  now: number,
  fetchedAt: string,
): Promise<UsageReport> {
  const creds = await loadCredentials(opts.claudeHome);

  if (!creds) {
    return fallBackToLocal(opts, now, fetchedAt, null, []);
  }

  if (isTokenExpired(creds, now)) {
    return fallBackToLocal(opts, now, fetchedAt, creds, [EXPIRED_TOKEN_NOTE]);
  }

  try {
    const raw = await fetchApiUsage(creds);
    if (!hasRequiredWindows(raw)) {
      return fallBackToLocal(opts, now, fetchedAt, creds, [...raw.warnings, MISSING_WINDOWS_NOTE]);
    }
    return normalize(raw, fetchedAt);
  } catch (err) {
    const note =
      err instanceof TokenExpiredError
        ? EXPIRED_TOKEN_NOTE
        : `Live usage unavailable (${describeError(err)}) — falling back to local session logs.`;
    return fallBackToLocal(opts, now, fetchedAt, creds, [note]);
  }
}

async function fallBackToLocal(
  opts: GetUsageReportOptions,
  now: number,
  fetchedAt: string,
  creds: ResolvedCredentials | null,
  extraWarnings: string[],
): Promise<UsageReport> {
  const raw = await withAccountEnrichment(
    await collectLocalUsage({ claudeHome: opts.claudeHome, now }),
    creds,
  );
  return finalizeOrThrowNoData(
    { ...raw, warnings: dedupe([...extraWarnings, ...raw.warnings]) },
    fetchedAt,
  );
}

function finalizeOrThrowNoData(raw: RawUsageData, fetchedAt: string): UsageReport {
  if (raw.windows.length === 0) {
    throw new NotAuthenticatedError();
  }
  return normalize(raw, fetchedAt);
}

async function requireCredentials(claudeHome?: string): Promise<ResolvedCredentials> {
  const creds = await loadCredentials(claudeHome);
  if (!creds) throw new NotAuthenticatedError();
  return creds;
}

/**
 * Fills in email/plan for a raw payload that doesn't have its own (the
 * local source never does). Prefers an already-resolved credentials object
 * — cheap, and preserves the plan we already know — and only falls back to
 * re-reading the global account cache when we have no credentials at all.
 */
async function withAccountEnrichment(
  raw: RawUsageData,
  creds: ResolvedCredentials | null,
): Promise<RawUsageData> {
  const email = raw.account.email ?? creds?.email ?? (await loadAccountEnrichment()).email;
  const plan = raw.account.plan ?? planLabel(creds?.subscriptionType ?? null);
  return { ...raw, account: { email, plan } };
}

function hasRequiredWindows(raw: RawUsageData): boolean {
  const ids = new Set(raw.windows.map((w) => w.id));
  return REQUIRED_IDS.every((id) => ids.has(id));
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : 'unknown error';
}

function dedupe(items: string[]): string[] {
  return [...new Set(items)];
}

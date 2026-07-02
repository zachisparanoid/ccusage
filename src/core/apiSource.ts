import { NetworkError, NetworkTimeoutError, TokenExpiredError } from '../errors.js';
import { WINDOW_IDS } from '../types.js';
import type {
  RawUsageData,
  RawWindow,
  ResolvedCredentials,
  UsageAccount,
  WindowId,
} from '../types.js';
import { planLabel } from './credentials.js';
import { VERSION } from './version.js';

const USAGE_ENDPOINT = 'https://api.anthropic.com/api/oauth/usage';
const DEFAULT_TIMEOUT_MS = 10_000;
const OAUTH_BETA_HEADER = 'oauth-2025-04-20';

interface KnownWindowSpec {
  key: string;
  id: WindowId;
  label: string;
}

// Ordered: the two required weekly windows first, then bonus windows the
// live endpoint happens to expose. Confirmed against a real
// `/api/oauth/usage` response (not just published docs, which don't cover
// this endpoint): `five_hour` and `seven_day` are populated flat keys with
// `{ utilization, resets_at }`, but `seven_day_opus` / `seven_day_sonnet`
// came back `null` — the actual premium-tier weekly bucket only showed up
// as a `limits[]` entry with a server-supplied `scope.model.display_name`
// (e.g. "Fable"). Both shapes coexist in the same response, so this file
// treats every field name here as a hint to try, never a guarantee.
const KNOWN_WINDOWS: KnownWindowSpec[] = [
  { key: 'seven_day', id: WINDOW_IDS.weekAll, label: 'Current week (all models)' },
  { key: 'seven_day_opus', id: WINDOW_IDS.weekFable, label: 'Current week (Fable)' },
  { key: 'seven_day_sonnet', id: WINDOW_IDS.weekSonnet, label: 'Current week (Sonnet)' },
  { key: 'five_hour', id: WINDOW_IDS.session, label: 'Current session (5h)' },
];

export interface FetchApiUsageOptions {
  timeoutMs?: number;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export async function fetchApiUsage(
  creds: ResolvedCredentials,
  opts: FetchApiUsageOptions = {},
): Promise<RawUsageData> {
  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  let response: Response;
  try {
    response = await doFetch(USAGE_ENDPOINT, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        'anthropic-beta': OAUTH_BETA_HEADER,
        'Content-Type': 'application/json',
        'User-Agent': `ccusage/${VERSION}`,
      },
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) throw new NetworkTimeoutError();
    throw new NetworkError(err instanceof Error ? err.message : 'The usage request failed.');
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401) {
    throw new TokenExpiredError();
  }
  if (!response.ok) {
    throw new NetworkError(`The usage service responded with HTTP ${response.status}.`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new NetworkError('The usage service returned a response that was not valid JSON.');
  }

  return buildRawUsageData(payload, creds);
}

function buildRawUsageData(payload: unknown, creds: ResolvedCredentials): RawUsageData {
  const account: UsageAccount = {
    email: creds.email,
    plan: planLabel(creds.subscriptionType),
  };
  const warnings: string[] = [];
  const windows = extractWindows(payload, warnings);

  if (windows.length === 0) {
    warnings.push('The usage service returned an unrecognized response shape.');
  }

  return { source: 'api', account, windows, warnings };
}

/**
 * Merges rather than short-circuits between tiers: a real captured response
 * had `seven_day` (all-models) populated as a flat key but `seven_day_opus`
 * literally `null`, with the Fable-scoped weekly limit only present as a
 * `limits[]` entry (`kind: "weekly_scoped"`, `scope.model.display_name:
 * "Fable"`). Stopping at the first non-empty tier — the original design —
 * silently dropped the Fable window whenever a response mixed both shapes,
 * which is exactly what production traffic did.
 */
function extractWindows(payload: unknown, warnings: string[]): RawWindow[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as Record<string, unknown>;

  const merged = new Map<WindowId, RawWindow>();
  for (const w of extractFromFlatKeys(root)) merged.set(w.id, w);
  for (const w of extractFromLimitsArray(root.limits, warnings)) merged.set(w.id, w);
  if (merged.size > 0) return [...merged.values()];

  return extractByScanningKeys(root);
}

function extractFromFlatKeys(root: Record<string, unknown>): RawWindow[] {
  const windows: RawWindow[] = [];
  for (const spec of KNOWN_WINDOWS) {
    const shape = readWindowShape(root[spec.key]);
    if (shape) windows.push(toRawWindow(spec, shape));
  }
  return windows;
}

function extractFromLimitsArray(value: unknown, warnings: string[]): RawWindow[] {
  if (!Array.isArray(value)) return [];
  const windows: RawWindow[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const shape = readWindowShape(record);
    if (!shape) continue;

    const spec = identifyLimitEntry(record);
    if (spec) {
      windows.push(toRawWindow(spec, shape));
    } else {
      const kind = String(record.kind ?? record.type ?? record.id ?? record.key ?? 'unknown');
      warnings.push(`Unrecognized usage window "${kind}" from the live API.`);
    }
  }
  return windows;
}

/**
 * A real `limits[]` entry: `{ kind: "weekly_scoped", group: "weekly",
 * percent, resets_at, scope: { model: { display_name: "Fable" } } }`.
 * `kind`/`group` classify session vs. weekly-all vs. weekly-scoped; for a
 * model-scoped weekly entry, the server-supplied `scope.model.display_name`
 * (e.g. "Fable") says *which* bucket it is. Matching on that label instead
 * of a hardcoded model id is what keeps this correct if the premium tier
 * gets renamed or a new one is added later.
 */
function identifyLimitEntry(record: Record<string, unknown>): KnownWindowSpec | null {
  const kind = String(record.kind ?? record.type ?? record.id ?? record.key ?? '');
  const group = String(record.group ?? '');
  const modelLabel = extractModelLabel(record.scope);

  if (modelLabel) {
    if (/fable|opus|premium/i.test(modelLabel)) {
      return { key: kind, id: WINDOW_IDS.weekFable, label: 'Current week (Fable)' };
    }
    if (/sonnet/i.test(modelLabel)) {
      return { key: kind, id: WINDOW_IDS.weekSonnet, label: 'Current week (Sonnet)' };
    }
  }
  if (kind === 'weekly_all' || (group === 'weekly' && !modelLabel)) {
    return { key: kind, id: WINDOW_IDS.weekAll, label: 'Current week (all models)' };
  }
  if (kind === 'session' || group === 'session') {
    return { key: kind, id: WINDOW_IDS.session, label: 'Current session (5h)' };
  }
  return matchByPattern(kind) ?? matchByPattern(group);
}

function extractModelLabel(scope: unknown): string | null {
  if (!scope || typeof scope !== 'object') return null;
  const model = (scope as Record<string, unknown>).model;
  if (!model || typeof model !== 'object') return null;
  const label = (model as Record<string, unknown>).display_name;
  return typeof label === 'string' && label.length > 0 ? label : null;
}

function extractByScanningKeys(root: Record<string, unknown>): RawWindow[] {
  const windows: RawWindow[] = [];
  for (const [key, value] of Object.entries(root)) {
    const spec = matchByPattern(key);
    if (!spec) continue;
    const shape = readWindowShape(value);
    if (shape) windows.push(toRawWindow(spec, shape));
  }
  return windows;
}

function matchByPattern(key: string): KnownWindowSpec | null {
  if (/five.?hour/i.test(key)) {
    return { key, id: WINDOW_IDS.session, label: 'Current session (5h)' };
  }
  if (
    /seven.?day.*(opus|fable|premium)/i.test(key) ||
    /(opus|fable|premium).*seven.?day/i.test(key)
  ) {
    return { key, id: WINDOW_IDS.weekFable, label: 'Current week (Fable)' };
  }
  if (/seven.?day.*sonnet/i.test(key)) {
    return { key, id: WINDOW_IDS.weekSonnet, label: 'Current week (Sonnet)' };
  }
  if (/seven.?day/i.test(key)) {
    return { key, id: WINDOW_IDS.weekAll, label: 'Current week (all models)' };
  }
  return null;
}

interface WindowShape {
  percent: number | null;
  resetsAt: string | null;
}

function readWindowShape(value: unknown): WindowShape | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const percentRaw = v.utilization ?? v.percent ?? v.percentage ?? v.used_percent;
  const resetsRaw = v.resets_at ?? v.resetsAt ?? v.reset_at ?? v.resetAt;
  const percent = typeof percentRaw === 'number' && Number.isFinite(percentRaw) ? percentRaw : null;
  const resetsAt = typeof resetsRaw === 'string' ? resetsRaw : null;
  if (percent === null && resetsAt === null) return null;
  return { percent, resetsAt };
}

function toRawWindow(spec: KnownWindowSpec, shape: WindowShape): RawWindow {
  return {
    id: spec.id,
    label: spec.label,
    used: shape.percent ?? 0,
    limit: null,
    unit: 'ratio',
    percentUsed: shape.percent ?? 0,
    resetsAt: shape.resetsAt,
    estimated: false,
  };
}

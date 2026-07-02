/**
 * Canonical shapes shared by every data source, the normalizer, and the
 * renderer. `apiSource.ts` and `localSource.ts` both produce raw,
 * source-specific data; `normalize.ts` is the only place allowed to turn
 * that raw data into a `UsageReport`. Nothing downstream of normalize.ts
 * should need to know whether a number came from the network or a log file.
 */

/** Stable identifiers for the windows ccusage always tries to surface. */
export const WINDOW_IDS = {
  weekAll: 'week_all',
  weekFable: 'week_fable',
  session: 'session_5h',
  weekSonnet: 'week_sonnet',
} as const;

export type WindowId = (typeof WINDOW_IDS)[keyof typeof WINDOW_IDS] | (string & {});

export type UsageUnit = 'tokens' | 'messages' | 'requests' | 'ratio';

export type DataSourceKind = 'api' | 'local';

/** A single usage limit window (e.g. "weekly, all models"). */
export interface UsageWindow {
  /** Stable key: "week_all" | "week_fable" | others. */
  id: WindowId;
  /** Human label, e.g. "Current week (all models)". */
  label: string;
  /** Consumed units in this window (see `unit`). */
  used: number;
  /** Cap for this window; null = unknown/unmetered. */
  limit: number | null;
  unit: UsageUnit;
  /** 0..100, clamped; computed if limit known, else derived/0. */
  percentUsed: number;
  /** ISO 8601 timestamp when this window resets; null if unknown. */
  resetsAt: string | null;
  /** Where these numbers came from. */
  source: DataSourceKind;
  /** True when derived from local logs (not authoritative). */
  estimated: boolean;
}

export interface UsageAccount {
  /** Best-effort from creds; null if unavailable. */
  email: string | null;
  /** "Pro" | "Max" | "Team" | "Enterprise" | null. */
  plan: string | null;
}

export interface UsageReport {
  account: UsageAccount;
  /** MUST contain week_all and week_fable when available. */
  windows: UsageWindow[];
  /** ISO timestamp of this run. */
  fetchedAt: string;
  source: DataSourceKind | 'mixed';
  /** Non-fatal notes surfaced to the user (dimmed). */
  warnings: string[];
}

export type SourceMode = 'auto' | 'api' | 'local';

export interface CliOptions {
  /** Machine-readable output. */
  json: boolean;
  /** Repaint on interval. */
  watch: boolean;
  /** Default 60, min 5. */
  intervalSec: number;
  /** Force plain output. */
  noColor: boolean;
  /** One-line-per-window, no big header. */
  compact: boolean;
  /** Force a source; default auto. */
  source: SourceMode;
}

/** OAuth credentials resolved from local Claude Code state. */
export interface ResolvedCredentials {
  accessToken: string;
  expiresAt: number | null;
  subscriptionType: string | null;
  email: string | null;
  displayName: string | null;
  filePath: string;
}

/** Raw window data a source produces before normalize.ts touches it. */
export interface RawWindow {
  id: WindowId;
  label: string;
  used: number;
  limit: number | null;
  unit: UsageUnit;
  /** Pre-computed 0..100 percent, when the source already knows it (ratio unit). */
  percentUsed?: number;
  resetsAt: string | null;
  estimated: boolean;
}

/** Raw payload either data source hands to normalize.ts. */
export interface RawUsageData {
  source: DataSourceKind;
  account: UsageAccount;
  windows: RawWindow[];
  warnings: string[];
}

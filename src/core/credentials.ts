import { readFile } from 'node:fs/promises';
import { getCredentialsCandidates, getGlobalAccountConfigPath } from './paths.js';
import type { ResolvedCredentials } from '../types.js';

/**
 * Shape of `<claudeHome>/.credentials.json`, reverse-engineered from a real
 * local install rather than guessed: `claudeAiOauth.{accessToken,
 * expiresAt, subscriptionType}` is what Claude Code itself writes there.
 */
interface CredentialsFileShape {
  claudeAiOauth?: {
    accessToken?: string;
    expiresAt?: number;
    subscriptionType?: string;
  };
}

/**
 * Shape of `~/.claude.json` (Claude Code's separate top-level account
 * cache). Only used to enrich the header with an email/display name — the
 * access token itself always comes from the credentials file.
 */
interface GlobalAccountConfigShape {
  oauthAccount?: {
    emailAddress?: string;
    displayName?: string;
  };
}

const PLAN_LABELS: Record<string, string> = {
  pro: 'Pro',
  max: 'Max',
  team: 'Team',
  enterprise: 'Enterprise',
};

/** "max" -> "Max"; unrecognized values are title-cased rather than dropped. */
export function planLabel(subscriptionType: string | null): string | null {
  if (!subscriptionType) return null;
  const known = PLAN_LABELS[subscriptionType.toLowerCase()];
  if (known) return known;
  return subscriptionType.charAt(0).toUpperCase() + subscriptionType.slice(1);
}

/**
 * Reads the first parseable credentials file candidate that contains an
 * access token. Returns null (never throws) when nothing usable is found,
 * so callers can decide what "not authenticated" means for them.
 */
export async function loadCredentials(claudeHome?: string): Promise<ResolvedCredentials | null> {
  for (const filePath of getCredentialsCandidates(claudeHome)) {
    const parsed = await tryReadJson<CredentialsFileShape>(filePath);
    const oauth = parsed?.claudeAiOauth;
    if (!oauth?.accessToken) continue;

    const enrichment = await loadAccountEnrichment();
    return {
      accessToken: oauth.accessToken,
      expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null,
      subscriptionType: oauth.subscriptionType ?? null,
      email: enrichment.email,
      displayName: enrichment.displayName,
      filePath,
    };
  }
  return null;
}

/**
 * Best-effort account email/display name from Claude Code's top-level
 * account cache, independent of whether a usable access token was found.
 * Lets the header show an email even when we've fallen back to the local
 * log source because the credentials file is missing or its token expired.
 */
export async function loadAccountEnrichment(): Promise<{
  email: string | null;
  displayName: string | null;
}> {
  const parsed = await tryReadJson<GlobalAccountConfigShape>(getGlobalAccountConfigPath());
  return {
    email: parsed?.oauthAccount?.emailAddress ?? null,
    displayName: parsed?.oauthAccount?.displayName ?? null,
  };
}

export function isTokenExpired(creds: ResolvedCredentials, now: number = Date.now()): boolean {
  return creds.expiresAt !== null && creds.expiresAt <= now;
}

async function tryReadJson<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

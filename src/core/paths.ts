import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Resolves the Claude Code home directory. Honors CLAUDE_CONFIG_DIR when
 * set (matching Claude Code itself), otherwise defaults to `~/.claude` via
 * os.homedir() so this is correct on Windows (%USERPROFILE%\.claude), Linux,
 * and macOS without ever hardcoding a path separator.
 */
export function getClaudeHome(): string {
  const override = process.env.CLAUDE_CONFIG_DIR?.trim();
  if (override) {
    return override;
  }
  return join(homedir(), '.claude');
}

/** Credentials file candidates, in the order they should be tried. */
export function getCredentialsCandidates(claudeHome: string = getClaudeHome()): string[] {
  return [join(claudeHome, '.credentials.json'), join(claudeHome, 'credentials.json')];
}

/**
 * Claude Code's top-level account cache (`~/.claude.json`), a sibling of
 * `<claudeHome>` rather than a child of it. Not redirected by
 * CLAUDE_CONFIG_DIR in Claude Code itself. Purely a best-effort enrichment
 * source for the account email/display name shown in the header — never
 * required, and every caller must tolerate it being missing.
 */
export function getGlobalAccountConfigPath(): string {
  return join(homedir(), '.claude.json');
}

/** Directory containing per-project session transcript folders. */
export function getProjectsDir(claudeHome: string = getClaudeHome()): string {
  return join(claudeHome, 'projects');
}

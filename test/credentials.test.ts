import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isTokenExpired, loadCredentials, planLabel } from '../src/core/credentials.js';
import type { ResolvedCredentials } from '../src/types.js';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'creds.sample.json');

let claudeHome: string;
let fakeRealHome: string;
let originalHome: string | undefined;

beforeEach(async () => {
  claudeHome = await mkdtemp(join(tmpdir(), 'ccusage-claudehome-'));
  fakeRealHome = await mkdtemp(join(tmpdir(), 'ccusage-realhome-'));
  originalHome = process.env.HOME;
  // getGlobalAccountConfigPath() resolves via os.homedir(), which reads
  // $HOME on POSIX — overriding it isolates these tests from whatever
  // ~/.claude.json actually exists on the machine running the suite.
  process.env.HOME = fakeRealHome;
});

afterEach(async () => {
  process.env.HOME = originalHome;
  await rm(claudeHome, { recursive: true, force: true });
  await rm(fakeRealHome, { recursive: true, force: true });
});

describe('loadCredentials', () => {
  it('returns null when no credentials file exists', async () => {
    expect(await loadCredentials(claudeHome)).toBeNull();
  });

  it('returns null when the file exists but has no access token', async () => {
    await writeFile(
      join(claudeHome, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: {} }),
      'utf8',
    );
    expect(await loadCredentials(claudeHome)).toBeNull();
  });

  it('reads the access token, expiry, and plan from the real credentials fixture', async () => {
    await writeFile(join(claudeHome, '.credentials.json'), await readFile(FIXTURE, 'utf8'), 'utf8');

    const creds = await loadCredentials(claudeHome);
    expect(creds).not.toBeNull();
    expect(creds!.accessToken).toBe('sk-ant-oat01-fixture-not-a-real-token');
    expect(creds!.expiresAt).toBe(4102444800000);
    expect(creds!.subscriptionType).toBe('max');
  });

  it('enriches email/displayName from the global account config when present', async () => {
    await writeFile(
      join(claudeHome, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-fixture' } }),
      'utf8',
    );
    await writeFile(
      join(fakeRealHome, '.claude.json'),
      JSON.stringify({
        oauthAccount: { emailAddress: 'someone@example.com', displayName: 'Someone' },
      }),
      'utf8',
    );

    const creds = await loadCredentials(claudeHome);
    expect(creds!.email).toBe('someone@example.com');
    expect(creds!.displayName).toBe('Someone');
  });

  it('leaves email/displayName null when the global account config is missing', async () => {
    await writeFile(
      join(claudeHome, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-fixture' } }),
      'utf8',
    );
    const creds = await loadCredentials(claudeHome);
    expect(creds!.email).toBeNull();
    expect(creds!.displayName).toBeNull();
  });

  it('falls back to the second candidate filename (credentials.json, no leading dot)', async () => {
    await writeFile(
      join(claudeHome, 'credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-fixture-2' } }),
      'utf8',
    );
    const creds = await loadCredentials(claudeHome);
    expect(creds!.accessToken).toBe('sk-ant-fixture-2');
  });
});

describe('planLabel', () => {
  it('maps known plan codes to display labels', () => {
    expect(planLabel('pro')).toBe('Pro');
    expect(planLabel('max')).toBe('Max');
    expect(planLabel('team')).toBe('Team');
    expect(planLabel('enterprise')).toBe('Enterprise');
  });

  it('is case-insensitive on the input code', () => {
    expect(planLabel('MAX')).toBe('Max');
  });

  it('title-cases unknown plan codes instead of dropping them', () => {
    expect(planLabel('startup')).toBe('Startup');
  });

  it('returns null for a null subscription type', () => {
    expect(planLabel(null)).toBeNull();
  });
});

describe('isTokenExpired', () => {
  const base: ResolvedCredentials = {
    accessToken: 'x',
    expiresAt: null,
    subscriptionType: null,
    email: null,
    displayName: null,
    filePath: '/x',
  };

  it('is false when expiresAt is unknown', () => {
    expect(isTokenExpired({ ...base, expiresAt: null }, 1000)).toBe(false);
  });

  it('is false strictly before expiry and true at/after it', () => {
    expect(isTokenExpired({ ...base, expiresAt: 5000 }, 4999)).toBe(false);
    expect(isTokenExpired({ ...base, expiresAt: 5000 }, 5000)).toBe(true);
    expect(isTokenExpired({ ...base, expiresAt: 5000 }, 5001)).toBe(true);
  });
});

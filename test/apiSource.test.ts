import { describe, expect, it } from 'vitest';
import { fetchApiUsage } from '../src/core/apiSource.js';
import { NetworkError, NetworkTimeoutError, TokenExpiredError } from '../src/errors.js';
import type { ResolvedCredentials } from '../src/types.js';

const creds: ResolvedCredentials = {
  accessToken: 'fixture-access-token',
  expiresAt: null,
  subscriptionType: 'max',
  email: 'you@example.com',
  displayName: 'Example User',
  filePath: '/fixture/.credentials.json',
};

function jsonResponse(body: unknown, status = 200): typeof fetch {
  return async () => new Response(JSON.stringify(body), { status });
}

describe('fetchApiUsage', () => {
  it('merges the Fable window from limits[] with all-models/session from flat keys', async () => {
    // A real captured /api/oauth/usage response: seven_day_opus/seven_day_sonnet
    // are populated `null`, and the premium-tier weekly window only exists
    // as a limits[] entry with a server-supplied scope.model.display_name.
    const realShapeResponse = {
      five_hour: { utilization: 38.0, resets_at: '2026-07-02T07:10:00.879488+00:00' },
      seven_day: { utilization: 26.0, resets_at: '2026-07-05T11:00:00.879509+00:00' },
      seven_day_opus: null,
      seven_day_sonnet: null,
      seven_day_oauth_apps: null,
      limits: [
        {
          kind: 'session',
          group: 'session',
          percent: 38,
          resets_at: '2026-07-02T07:10:00.879488+00:00',
          scope: null,
          is_active: false,
        },
        {
          kind: 'weekly_all',
          group: 'weekly',
          percent: 26,
          resets_at: '2026-07-05T11:00:00.879509+00:00',
          scope: null,
          is_active: false,
        },
        {
          kind: 'weekly_scoped',
          group: 'weekly',
          percent: 46,
          resets_at: '2026-07-05T11:00:00.879758+00:00',
          scope: { model: { id: null, display_name: 'Fable' }, surface: null },
          is_active: true,
        },
      ],
    };

    const result = await fetchApiUsage(creds, { fetchImpl: jsonResponse(realShapeResponse) });

    const byId = Object.fromEntries(result.windows.map((w) => [w.id, w]));
    expect(byId.week_all).toBeDefined();
    expect(byId.week_fable).toBeDefined();
    expect(byId.session_5h).toBeDefined();

    expect(byId.week_all!.percentUsed).toBe(26);
    expect(byId.week_fable!.percentUsed).toBe(46); // from limits[], not the null flat key
    expect(byId.session_5h!.percentUsed).toBe(38);
    expect(byId.week_all!.unit).toBe('ratio');
    expect(byId.week_all!.limit).toBeNull();
    expect(byId.week_all!.estimated).toBe(false);
    expect(result.account).toEqual({ email: 'you@example.com', plan: 'Max' });
    expect(result.warnings).toEqual([]);
  });

  it('still works when seven_day_opus is populated as a flat key (older/alternate shape)', async () => {
    const flatShapeResponse = {
      seven_day: { utilization: 10, resets_at: '2026-07-05T11:00:00Z' },
      seven_day_opus: { utilization: 20, resets_at: '2026-07-05T11:00:00Z' },
    };
    const result = await fetchApiUsage(creds, { fetchImpl: jsonResponse(flatShapeResponse) });
    const byId = Object.fromEntries(result.windows.map((w) => [w.id, w]));
    expect(byId.week_all!.percentUsed).toBe(10);
    expect(byId.week_fable!.percentUsed).toBe(20);
  });

  it('falls back to scanning keys by pattern for a totally unfamiliar flat shape', async () => {
    const weirdResponse = {
      my_seven_day_bucket: { percent: 15, reset_at: '2026-07-05T11:00:00Z' },
    };
    const result = await fetchApiUsage(creds, { fetchImpl: jsonResponse(weirdResponse) });
    expect(result.windows).toHaveLength(1);
    expect(result.windows[0]!.id).toBe('week_all');
    expect(result.windows[0]!.percentUsed).toBe(15);
  });

  it('returns no windows plus a warning for a completely unrecognized response', async () => {
    const result = await fetchApiUsage(creds, { fetchImpl: jsonResponse({ nothing: 'useful' }) });
    expect(result.windows).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('throws TokenExpiredError on 401', async () => {
    await expect(fetchApiUsage(creds, { fetchImpl: jsonResponse({}, 401) })).rejects.toBeInstanceOf(
      TokenExpiredError,
    );
  });

  it('throws NetworkError on a non-2xx, non-401 status', async () => {
    await expect(fetchApiUsage(creds, { fetchImpl: jsonResponse({}, 500) })).rejects.toBeInstanceOf(
      NetworkError,
    );
  });

  it('throws NetworkError on an unparseable body', async () => {
    const badBody: typeof fetch = async () => new Response('not json', { status: 200 });
    await expect(fetchApiUsage(creds, { fetchImpl: badBody })).rejects.toBeInstanceOf(NetworkError);
  });

  it('throws NetworkTimeoutError when the request does not settle before the timeout', async () => {
    const hangingFetch: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    await expect(
      fetchApiUsage(creds, { fetchImpl: hangingFetch, timeoutMs: 20 }),
    ).rejects.toBeInstanceOf(NetworkTimeoutError);
  });
});

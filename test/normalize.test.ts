import { describe, expect, it } from 'vitest';
import { normalize } from '../src/core/normalize.js';
import { WINDOW_IDS } from '../src/types.js';
import type { RawUsageData, RawWindow } from '../src/types.js';

const FETCHED_AT = '2026-07-02T12:00:00.000Z';

function raw(windows: RawWindow[], overrides: Partial<RawUsageData> = {}): RawUsageData {
  return {
    source: 'local',
    account: { email: null, plan: null },
    windows,
    warnings: [],
    ...overrides,
  };
}

describe('normalize', () => {
  it('computes percentUsed from used/limit, rounded and clamped', () => {
    const report = normalize(
      raw([
        {
          id: WINDOW_IDS.weekAll,
          label: 'x',
          used: 130,
          limit: 200,
          unit: 'tokens',
          resetsAt: null,
          estimated: false,
        },
      ]),
      FETCHED_AT,
    );
    expect(report.windows[0]!.percentUsed).toBe(65);
  });

  it('clamps percentUsed to 100 when used exceeds limit, but keeps the true numbers', () => {
    const report = normalize(
      raw([
        {
          id: WINDOW_IDS.weekAll,
          label: 'x',
          used: 999,
          limit: 100,
          unit: 'tokens',
          resetsAt: null,
          estimated: false,
        },
      ]),
      FETCHED_AT,
    );
    expect(report.windows[0]!.percentUsed).toBe(100);
    expect(report.windows[0]!.used).toBe(999);
    expect(report.windows[0]!.limit).toBe(100);
  });

  it('never divides by zero: a zero limit normalizes to null and 0%', () => {
    const report = normalize(
      raw([
        {
          id: WINDOW_IDS.weekAll,
          label: 'x',
          used: 500,
          limit: 0,
          unit: 'tokens',
          resetsAt: null,
          estimated: false,
        },
      ]),
      FETCHED_AT,
    );
    expect(report.windows[0]!.limit).toBeNull();
    expect(report.windows[0]!.percentUsed).toBe(0);
  });

  it('uses a pre-computed percentUsed for ratio-unit windows with no limit', () => {
    const report = normalize(
      raw([
        {
          id: WINDOW_IDS.weekFable,
          label: 'x',
          used: 0,
          limit: null,
          unit: 'ratio',
          percentUsed: 46.7,
          resetsAt: null,
          estimated: false,
        },
      ]),
      FETCHED_AT,
    );
    expect(report.windows[0]!.percentUsed).toBe(47); // rounded
    // Ratio windows have no independent "used" quantity — it mirrors percentUsed.
    expect(report.windows[0]!.used).toBe(47);
  });

  it('defaults percentUsed to 0 when neither limit nor percentUsed is known', () => {
    const report = normalize(
      raw([
        {
          id: WINDOW_IDS.weekAll,
          label: 'x',
          used: 12345,
          limit: null,
          unit: 'tokens',
          resetsAt: null,
          estimated: true,
        },
      ]),
      FETCHED_AT,
    );
    expect(report.windows[0]!.percentUsed).toBe(0);
    expect(report.windows[0]!.used).toBe(12345); // non-ratio: used is preserved as-is
  });

  it('orders week_all first and week_fable second regardless of input order', () => {
    const report = normalize(
      raw([
        {
          id: WINDOW_IDS.session,
          label: 'session',
          used: 1,
          limit: null,
          unit: 'ratio',
          percentUsed: 1,
          resetsAt: null,
          estimated: false,
        },
        {
          id: WINDOW_IDS.weekFable,
          label: 'fable',
          used: 2,
          limit: null,
          unit: 'ratio',
          percentUsed: 2,
          resetsAt: null,
          estimated: false,
        },
        {
          id: WINDOW_IDS.weekSonnet,
          label: 'sonnet',
          used: 3,
          limit: null,
          unit: 'ratio',
          percentUsed: 3,
          resetsAt: null,
          estimated: false,
        },
        {
          id: WINDOW_IDS.weekAll,
          label: 'all',
          used: 4,
          limit: null,
          unit: 'ratio',
          percentUsed: 4,
          resetsAt: null,
          estimated: false,
        },
      ]),
      FETCHED_AT,
    );
    expect(report.windows.map((w) => w.id)).toEqual([
      WINDOW_IDS.weekAll,
      WINDOW_IDS.weekFable,
      WINDOW_IDS.session,
      WINDOW_IDS.weekSonnet,
    ]);
  });

  it('passes account, fetchedAt, source, and warnings through unchanged', () => {
    const report = normalize(
      raw([], {
        source: 'api',
        account: { email: 'a@example.com', plan: 'Max' },
        warnings: ['careful'],
      }),
      FETCHED_AT,
    );
    expect(report.account).toEqual({ email: 'a@example.com', plan: 'Max' });
    expect(report.source).toBe('api');
    expect(report.warnings).toEqual(['careful']);
    expect(report.fetchedAt).toBe(FETCHED_AT);
  });
});

/* eslint-disable no-control-regex -- matching real ANSI escape sequences is the point of this file */
import { describe, expect, it } from 'vitest';
import { renderCompactDashboard, renderDashboard } from '../src/render/dashboard.js';
import type { UsageReport, UsageWindow } from '../src/types.js';

const FETCHED_AT = '2026-07-02T14:03:00.000Z';
const ANSI_PATTERN = /\x1b\[/;

function window(overrides: Partial<UsageWindow>): UsageWindow {
  return {
    id: 'week_all',
    label: 'Current week (all models)',
    used: 1_240_000,
    limit: 2_400_000,
    unit: 'tokens',
    percentUsed: 52,
    resetsAt: '2026-07-05T18:03:00.000Z', // fetchedAt + 3d 4h
    source: 'api',
    estimated: false,
    ...overrides,
  };
}

function report(overrides: Partial<UsageReport> = {}): UsageReport {
  return {
    account: { email: 'you@example.com', plan: 'Max' },
    windows: [
      window({}),
      window({
        id: 'week_fable',
        label: 'Current week (Fable)',
        used: 430_000,
        limit: 512_000,
        percentUsed: 84,
      }),
    ],
    fetchedAt: FETCHED_AT,
    source: 'api',
    warnings: [],
    ...overrides,
  };
}

describe('renderDashboard (plain)', () => {
  const output = renderDashboard(report(), { colorEnabled: false, columns: 80 });

  it('matches the plain-text snapshot', () => {
    expect(output).toMatchSnapshot();
  });

  it('never emits ANSI escape codes', () => {
    expect(output).not.toMatch(ANSI_PATTERN);
  });

  it('shows the header with email, plan, and fetched time', () => {
    expect(output).toContain('Claude Code · usage');
    expect(output).toContain('you@example.com · Max');
    expect(output).toContain('fetched 2026-07-02 14:03');
  });

  it('shows both required weekly windows with abbreviated used/limit and reset time', () => {
    expect(output).toContain('Current week (all models)');
    expect(output).toContain('52%');
    expect(output).toContain('1.24M / 2.4M tokens');
    expect(output).toContain('Current week (Fable)');
    expect(output).toContain('84%');
    expect(output).toContain('430K / 512K tokens');
    expect(output).toContain('resets in 3d 4h');
  });

  it('orders week_all before week_fable', () => {
    expect(output.indexOf('Current week (all models)')).toBeLessThan(
      output.indexOf('Current week (Fable)'),
    );
  });
});

describe('renderDashboard (color)', () => {
  const output = renderDashboard(report(), { colorEnabled: true, columns: 80 });

  it('matches the colored snapshot', () => {
    expect(output).toMatchSnapshot();
  });

  it('emits ANSI escape codes', () => {
    expect(output).toMatch(ANSI_PATTERN);
  });

  it('still contains the same plain-text content once colors are stripped', () => {
    const stripped = output.replace(/\x1b\[[0-9;]*m/g, '');
    expect(stripped).toContain('52%');
    expect(stripped).toContain('Current week (Fable)');
  });
});

describe('renderDashboard edge cases', () => {
  it('degrades the header to the title alone when email is unknown', () => {
    const output = renderDashboard(report({ account: { email: null, plan: null } }), {
      colorEnabled: false,
      columns: 80,
    });
    expect(output).toContain('Claude Code · usage');
    expect(output).not.toContain('fetched');
  });

  it('shows a placeholder when there are no windows', () => {
    const output = renderDashboard(report({ windows: [] }), { colorEnabled: false, columns: 80 });
    expect(output).toContain('No usage windows available.');
  });

  it('renders warnings with a dim warning glyph', () => {
    const output = renderDashboard(
      report({ warnings: ['Live usage unavailable — showing estimate.'] }),
      {
        colorEnabled: false,
        columns: 80,
      },
    );
    expect(output).toContain('⚠ Live usage unavailable — showing estimate.');
  });

  it('omits the used/limit fraction for a null-limit ratio window and shows only the reset phrase', () => {
    const output = renderDashboard(
      report({
        windows: [
          window({
            id: 'week_fable',
            label: 'Current week (Fable)',
            limit: null,
            unit: 'ratio',
            used: 47,
            percentUsed: 47,
          }),
        ],
      }),
      { colorEnabled: false, columns: 80 },
    );
    expect(output).toContain('47%');
    expect(output).toContain('resets in 3d 4h');
    expect(output).not.toContain('/');
    expect(output).not.toContain('(estimated)');
  });

  it('shows a bare used count with "(estimated)" for a null-limit token window', () => {
    const output = renderDashboard(
      report({
        windows: [
          window({
            id: 'week_all',
            limit: null,
            unit: 'tokens',
            used: 1_240_000,
            percentUsed: 0,
            estimated: true,
          }),
        ],
      }),
      { colorEnabled: false, columns: 80 },
    );
    expect(output).toContain('1.24M tokens (estimated)');
    expect(output).not.toContain('1.24M /');
  });

  it('shows "resets: unknown" when resetsAt is null', () => {
    const output = renderDashboard(report({ windows: [window({ resetsAt: null })] }), {
      colorEnabled: false,
      columns: 80,
    });
    expect(output).toContain('resets: unknown');
  });

  it('shrinks the bar and drops the detail to its own indented line under 40 columns', () => {
    const output = renderDashboard(report({ windows: [window({})] }), {
      colorEnabled: false,
      columns: 32,
    });
    const lines = output.split('\n');
    const barLine = lines.find((l) => l.includes('░') || l.includes('█'));
    expect(barLine).toBeDefined();
    expect(barLine).not.toContain('1.24M'); // detail must not be on the bar line
    const detailLine = lines.find((l) => l.includes('1.24M'));
    expect(detailLine).toBeDefined();
    expect(detailLine!.startsWith('    ')).toBe(true); // indented under the bar
  });

  it('keeps the detail inline at a normal 80-column width', () => {
    const output = renderDashboard(report({ windows: [window({})] }), {
      colorEnabled: false,
      columns: 80,
    });
    const barLine = output.split('\n').find((l) => l.includes('░') || l.includes('█'));
    expect(barLine).toContain('1.24M');
  });
});

describe('renderCompactDashboard', () => {
  it('renders one line per window with no header', () => {
    const output = renderCompactDashboard(report(), { colorEnabled: false });
    const lines = output.split('\n');
    expect(lines).toHaveLength(2);
    expect(output).not.toContain('Claude Code · usage');
    expect(lines[0]).toContain('all-models');
    expect(lines[0]).toContain('52%');
    expect(lines[0]).toContain('resets in 3d 4h');
    expect(lines[1]).toContain('fable');
    expect(lines[1]).toContain('84%');
  });

  it('matches the compact snapshot', () => {
    expect(renderCompactDashboard(report(), { colorEnabled: false })).toMatchSnapshot();
  });
});

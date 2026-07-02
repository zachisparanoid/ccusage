<div align="center">

<img src="assets/banner.svg" alt="ccusage — a colorful CLI dashboard for your weekly Claude Code usage limits" width="100%" />

<p>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-D97757.svg"></a>
  <img alt="Node >= 18" src="https://img.shields.io/badge/node-%3E%3D18-4ADE80.svg">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6.svg?logo=typescript&logoColor=white">
  <img alt="Platforms: macOS, Linux, Windows" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-8A8A8A.svg">
  <img alt="Tests: 98 passing" src="https://img.shields.io/badge/tests-98%20passing-4ADE80.svg">
  <img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-FBBF24.svg">
</p>

</div>

# ccusage

A colorful, cross-platform command-line dashboard for your **Claude Code**
subscription usage. Run `ccusage` and instantly see how much of your weekly
Claude Code allowance is left, and when it resets.

```
  Claude Code · usage
  you@example.com · Max                        fetched 2026-07-02 14:03

  Current week (all models)
  ████████████████░░░░░░░░░░░░   52%      1.24M / 2.4M tokens · resets in 3d 4h

  Current week (Fable)
  ████████████████████████░░░░   84%      430K / 512K tokens · resets in 3d 4h
```

It reads the same local Claude Code state that powers the `/usage` slash
command — no separate login, no API key to configure.

## What it shows

Every run surfaces (at minimum) two named limit windows:

- **Current week (all models)** — the shared weekly usage bucket that counts
  activity across every model.
- **Current week (Fable)** — the separate weekly bucket for the
  premium/reasoning model tier.

When the live usage service returns extra windows (a 5-hour session window,
a Sonnet-specific weekly window, etc.) they're shown too, after the two
weekly windows above.

## Install

`ccusage` isn't published to a registry yet — clone the repo, build it, and
link it onto your `PATH`. This works the same way on Windows, macOS, and
Linux; there's no OS-specific install step because the whole tool is plain
Node.js.

```sh
git clone https://github.com/zachisparanoid/ccusage.git
cd ccusage
npm install
npm run build      # emits dist/cli.js
npm link           # puts `ccusage` on your PATH
```

`npm link` requires a shell with npm's global bin directory on `PATH`
(the default on most setups). Once linked, running `ccusage` from any
directory works. To remove it later, run `npm unlink -g ccusage`.

Requires **Node.js 18 or newer**.

## Usage

```
ccusage [options]
```

| Flag                   | What it does                                                                                      | Example                         |
| ---------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------- |
| _(none)_               | Show the colored usage dashboard                                                                  | `ccusage`                       |
| `--json`               | Print the usage report as JSON — no color, ever. The integration surface for scripts/status bars. | `ccusage --json`                |
| `--watch`              | Clear the screen and repaint on an interval until Ctrl-C                                          | `ccusage --watch`               |
| `--interval <seconds>` | Repaint interval for `--watch`, in seconds (default `60`, floor `5`)                              | `ccusage --watch --interval 15` |
| `--compact`            | One line per window, no header — good for embedding in a status line                              | `ccusage --compact`             |
| `--source <mode>`      | Force a data source: `auto` (default), `api`, or `local`                                          | `ccusage --source local`        |
| `--no-color`           | Disable ANSI colors                                                                               | `ccusage --no-color`            |
| `-V, --version`        | Print the installed version                                                                       | `ccusage --version`             |
| `-h, --help`           | Show usage help with examples                                                                     | `ccusage --help`                |

Color is also auto-disabled when stdout isn't a TTY (e.g. piped to a file)
or when the `NO_COLOR` environment variable is set to anything, and can be
force-enabled with `FORCE_COLOR=1` even when piped.

### `--json` output

```jsonc
{
  "account": { "email": "you@example.com", "plan": "Max" },
  "windows": [
    {
      "id": "week_all",
      "label": "Current week (all models)",
      "used": 1240000,
      "limit": 2400000,
      "unit": "tokens",
      "percentUsed": 52,
      "resetsAt": "2026-07-05T18:03:00.000Z",
      "source": "api",
      "estimated": false,
    },
    // ...week_fable, and any bonus windows the live service returned
  ],
  "fetchedAt": "2026-07-02T14:03:00.000Z",
  "source": "api",
  "warnings": [],
}
```

On failure, `--json` always writes one JSON document to stdout — never a
bare stderr line — so scripts never need to parse stderr to know what
happened: `{"error": "no_data", "message": "..."}`, with the matching exit
code (see below).

## Data sources and trust level

`ccusage` tries two sources, in this order under the default `--source auto`:

1. **Live API** (`source: "api"` in the report) — the same account usage
   endpoint Claude Code's `/usage` command calls, authenticated with your
   existing Claude Code login. This is authoritative: real percentages
   against your actual plan limits, real reset times.
2. **Local session logs** (`source: "local"`, every window marked
   `"estimated": true`) — a fallback used when the live service is
   unavailable (offline, signed out, an expired token). `ccusage` streams
   your session transcripts under `~/.claude/projects/**/*.jsonl` and sums
   token counts from the trailing 7 days. This is a **best-effort
   estimate**: the real plan cap isn't known locally, so `limit` is always
   `null` and the progress bar reflects `0%` rather than a guessed
   percentage — only the raw token count and an estimated reset time are
   shown. A warning is always attached when this path is used.

Force one or the other with `--source api` / `--source local` if you want
to skip the fallback behavior entirely.

## Troubleshooting

**"Not signed in to Claude Code and no local session data found."**
Neither a valid Claude Code login nor any local session history could be
found. Run Claude Code and sign in (or use it for a session so there's
local history to estimate from), then try again. Exit code `2`.

**"Your Claude Code session token appears expired."**
Your local credentials file exists but the access token has expired. Under
the default `--source auto` this is silent — `ccusage` just falls back to
the local estimate with a warning. Under `--source api` it's a hard error.
Re-authenticate in Claude Code to fix it. Exit code `2`.

**"Could not reach the usage service (timed out)."**
The live API didn't respond within 10 seconds. Under `auto` this falls
back to the local estimate automatically; under `--source api` it's a hard
error (exit code `3`). Check your network connection, or just run with
`--source local`.

**Numbers look like an estimate / a bar is stuck at 0%.**
That's the local-log fallback (see above) — it's activated automatically
whenever the live service isn't reachable, and always says so via a
warning line. It's an honest floor (real token counts, no fabricated
percentage), not a bug.

**Every error prints one line to stderr and exits non-zero** — `2` for
"not authenticated / no data", `3` for network failures, `1` for anything
unexpected. `--json` mode never uses stderr; failures come back as JSON on
stdout instead, with the same exit codes.

## Development

```sh
npm test          # vitest
npm run typecheck # tsc --noEmit
npm run lint       # eslint (does not block the build)
npm run format     # prettier --write
npm run dev        # tsup --watch
```

Source layout:

```
src/
  cli.ts                # entry: commander setup, routing, top-level error boundary
  commands/              # show (default), json, watch
  core/                  # paths, credentials, api/local data sources, normalize, reset math
  render/                # colors, number formatting, progress bar, dashboard layout
  types.ts               # UsageReport / UsageWindow / CliOptions contract
  errors.ts              # typed errors mapped to exit codes
test/                    # vitest unit + snapshot tests, with fixtures/
```

`core/apiSource.ts` and `core/localSource.ts` both produce a common
`RawUsageData` shape; `core/normalize.ts` is the only place percentages get
computed, so percent math (clamping, divide-by-zero safety) only has to be
correct in one place. All `render/*` functions are pure (`UsageReport` in,
`string` out) so they're snapshot-testable without a real terminal.

## Contributing

Issues and pull requests are welcome. Before opening a PR, please run the
full check suite:

```sh
npm run typecheck
npm run lint
npm test
```

## Disclaimer

`ccusage` is an unofficial, community-built tool. It is not affiliated with,
endorsed by, or supported by Anthropic. It reads only local Claude Code state
on your own machine and talks to the same account usage endpoint the official
`/usage` command uses. Response shapes from that endpoint are undocumented and
may change at any time; when they do, `ccusage` falls back to a local estimate
rather than breaking.

## License

[MIT](LICENSE) © zachisparanoid

/**
 * Every error that should produce a friendly, one-line stderr message and a
 * specific exit code extends CcusageError. Anything else that bubbles up to
 * the top-level boundary in cli.ts is treated as an unexpected internal
 * error (exit 1) — CcusageError subclasses are the only "expected" failures.
 */
export abstract class CcusageError extends Error {
  abstract readonly exitCode: number;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class NotAuthenticatedError extends CcusageError {
  readonly exitCode = 2;
  constructor(
    message = 'Not signed in to Claude Code and no local session data found. Run Claude Code and sign in, then try again.',
  ) {
    super(message);
  }
}

export class TokenExpiredError extends CcusageError {
  readonly exitCode = 2;
  constructor(
    message = 'Your Claude Code session token appears expired — re-authenticate in Claude Code.',
  ) {
    super(message);
  }
}

export class NetworkTimeoutError extends CcusageError {
  readonly exitCode = 3;
  constructor(message = 'Could not reach the usage service (timed out).') {
    super(message);
  }
}

export class NetworkError extends CcusageError {
  readonly exitCode = 3;
  constructor(message = 'Could not reach the usage service.') {
    super(message);
  }
}

/** EACCES/ENOENT and similar filesystem failures reading Claude Code's local state. */
export class DataAccessError extends CcusageError {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
  }
}

export function isCcusageError(error: unknown): error is CcusageError {
  return error instanceof CcusageError;
}

import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach } from 'vitest';
import { createRepo, type TestRepo } from './repo.js';
import { parseFramed } from '../../shared/protocol.js';
import type { CliResult, SessionPayload } from '../../shared/types.js';

export const run = promisify(execFile);

/** The real bundle, rebuilt from source once per run by `build-cli.ts`. */
export const CLI = resolve('dist/web-review.mjs');

/** The current test's repository. Reassigned before each one by `useCliRepo`. */
export let repo: TestRepo;

/** Give every test in the calling file its own repository, and stop whatever it left running. */
export function useCliRepo(): void {
  beforeEach(async () => {
    repo = await createRepo();
    await repo.write('src/auth.ts', 'export function sign() {\n  return 1;\n}\n');
    await repo.commit('initial');
  });

  afterEach(async () => {
    await cli(['--stop']).catch(() => undefined);
    await repo.cleanup();
  });
}

export async function cli(args: string[]): Promise<CliResult> {
  const { stdout } = await run(process.execPath, [CLI, ...args], { cwd: repo.dir })
    .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
  return parseFramed(stdout);
}

/** The session a `pending` result's URL serves. */
export async function sessionAt(reviewUrl: string): Promise<SessionPayload> {
  const url = new URL(reviewUrl);
  const response = await fetch(`${url.origin}/api/session`, {
    headers: { 'x-review-token': url.searchParams.get('t')! },
  });
  return (await response.json()) as SessionPayload;
}

export async function prepare(args: string[] = []): Promise<{ stdout: string; stderr: string }> {
  return run(process.execPath, [CLI, '--prepare', ...args], { cwd: repo.dir }).catch(
    (error: { stdout?: string; stderr?: string }) => ({
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    }),
  );
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Polls until the given pid has actually exited, rather than sleeping a
 * fixed guess-and-hope duration. Bounded so a hung process cannot hang the
 * test suite.
 */
export async function waitForExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid)) {
    if (Date.now() > deadline) {
      throw new Error(`pid ${pid} did not exit within ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

import { execFileSync } from 'node:child_process';

/** Vitest global setup: the e2e files run in parallel, so the bundle they share is built once, first. */
export default function buildCli(): void {
  execFileSync(process.execPath, ['scripts/build-server.mjs']);
}

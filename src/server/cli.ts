import { spawn, type ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frameResult } from '../shared/protocol.js';
import { gitDir as resolveGitDir, repoRoot } from './git/exec.js';
import { resolveRange, type DiffRange } from './git/range.js';
import { listChangedFiles, readSide, renameMap } from './git/files.js';
import { numberHunks, readFileDiff } from './git/diff.js';
import {
  isTooLarge,
  renderPrepare,
  wholeFileAsAdditions,
  type PreparedFile,
} from './review/prepare.js';
import { isENOENT, readRequest, REQUEST_FILE, writeRequest } from './review/request.js';
import { splitLines } from './review/anchor.js';
import {
  applySubmission,
  openRound,
  readState,
  stateDirFor,
  writeState,
  type LinesLookup,
} from './review/state.js';
import {
  abortedResult,
  errorResult,
  noChangesResult,
  pendingResult,
  submittedResult,
} from './review/result.js';
import { makeToken } from './http/security.js';
import {
  isServerAlive,
  readServerRecord,
  removeServerRecord,
  startServer,
  type ServerRecord,
} from './http/server.js';
import type { CliResult, FileEntry, SessionPayload } from '../shared/types.js';

export const RESULT_FILE = 'result.json';
export const SESSION_FILE = 'session.json';

export interface CliOptions {
  base: string;
  timeoutSeconds: number;
  port: number;
  open: boolean;
  stop: boolean;
  serveInternal: boolean;
  prepare: boolean;
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    base: 'auto',
    timeoutSeconds: 540,
    port: 0,
    open: true,
    stop: false,
    serveInternal: false,
    prepare: false,
  };

  const number = (raw: string | undefined, flag: string): number => {
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`web-review: ${flag} needs a number`);
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--base') options.base = argv[++i] ?? 'auto';
    else if (arg === '--staged') options.base = 'staged';
    else if (arg === '--timeout') options.timeoutSeconds = number(argv[++i], '--timeout');
    else if (arg === '--port') options.port = number(argv[++i], '--port');
    else if (arg === '--no-open') options.open = false;
    else if (arg === '--stop') options.stop = true;
    else if (arg === '--__serve') options.serveInternal = true;
    else if (arg === '--prepare') options.prepare = true;
    else if (arg.startsWith('-')) throw new Error(`web-review: unknown option: ${arg}`);
    else options.base = arg;
  }

  return options;
}

interface SessionFile {
  base: string;
  label: string;
  staged: boolean;
  summary: string;
  token: string;
  port: number;
}

/**
 * `Thread.file` (and `NewComment.file`) always store a file's NEW path, even
 * for an old-side comment — the browser has no other way to key a thread
 * that must keep rendering under the same file across rounds (see
 * `extendData.ts`'s `thread.file !== filePath` filter). An old-side lookup
 * therefore has to translate through `renames` before asking git for the
 * content: the file never existed at the new path in `range.base`.
 */
function linesLookup(range: DiffRange, cwd: string, files: FileEntry[] = []): LinesLookup {
  const renames = renameMap(files);
  return async (file, side) => {
    const path = side === 'old' ? (renames.get(file) ?? file) : file;
    const content = await readSide(path, side, range, { cwd });
    return content === null ? null : splitLines(content);
  };
}


/**
 * Write the framed result and exit only once it has actually been flushed.
 * Pipes are asynchronous on POSIX (unlike files and TTYs): calling
 * `process.exit()` right after `process.stdout.write()` can terminate the
 * process before the write reaches the reader, truncating the JSON an agent
 * is piping in — the exact way this tool's output is normally consumed.
 * The callback form waits for the flush before exiting.
 *
 * This does not return `never`: it merely schedules the exit, so every call
 * site must follow it with an explicit `return` to stop the rest of the
 * function from running in the meantime.
 */
function emit(result: CliResult, code = 0): void {
  process.stdout.write(`${frameResult(result)}\n`, () => process.exit(code));
}

/** `emit`'s plain-text twin, for `--prepare`, which produces no `CliResult` to frame. */
function emitText(text: string, code = 0, stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(text, () => process.exit(code));
}

/**
 * Deliberate failures already carry the `web-review:` prefix from where they
 * were raised (`resolveRange`, `RequestError`); a GitError or an unexpected
 * throw does not. Add it only where it is missing, so a bad ref does not come
 * back as "web-review: web-review: unknown base ref".
 */
function prefixed(error: unknown): string {
  const message = error instanceof Error ? error.message : 'unexpected error';
  return message.startsWith('web-review: ') ? message : `web-review: ${message}`;
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'cmd'
    : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];

  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    // spawn() reports a missing executable asynchronously, via an 'error'
    // event on the child — never as a synchronous throw. Without a listener,
    // that event has no handler and Node's default behaviour kills this
    // whole process before any result is ever printed. A missing browser
    // opener must never be more than a silent no-op.
    child.on('error', () => {});
    child.unref();
  } catch {
    // Defence in depth for any synchronous failure from spawn() itself.
  }
}

/**
 * This bundle's own path, and the directory holding it. `import.meta.filename`
 * and `import.meta.dirname` would be simpler but need Node 20.11+;
 * `fileURLToPath` on `import.meta.url` works down to Node 18, matching the
 * engine floor.
 *
 * Deriving both from `import.meta.url` rather than from `process.argv[1]`
 * matters: Node resolves a module URL through symlinks, so this stays the
 * real file even when the process was addressed through a linked skill
 * directory (`~/.claude/skills/web-review` -> `~/.agents/skills/web-review`).
 */
const modulePath = fileURLToPath(import.meta.url);
const moduleDir = dirname(modulePath);

/** The detached half: serve until a review is submitted, then write the result and exit. */
async function serveMain(cwd: string, stateDir: string): Promise<void> {
  const session = JSON.parse(await readFile(join(stateDir, SESSION_FILE), 'utf8')) as SessionFile;
  const range: DiffRange = { base: session.base, label: session.label, staged: session.staged };

  const handle = await startServer({
    staticRoot: join(moduleDir, '..', 'app', 'dist'),
    stateDir,
    port: session.port,
    token: session.token,
    getSession: async (): Promise<SessionPayload> => {
      const state = await readState(stateDir);
      return {
        round: state.round,
        base: range.base,
        baseLabel: range.label,
        summary: session.summary,
        files: await listChangedFiles(range, { cwd }),
        threads: state.threads,
      };
    },
    getFile: async (path, side) => readSide(path, side, range, { cwd }),
    onSubmit: async (payload, markPersisted) => {
      const files = await listChangedFiles(range, { cwd });
      const lookup = linesLookup(range, cwd, files);
      const state = await readState(stateDir);
      const { state: next, unanchored } = await applySubmission(state, payload, lookup);
      const result = submittedResult(next, payload.verdict, payload.general, unanchored);

      // Stage the result's content on disk before touching state.json at
      // all: writing content (not a rename) is the step that can actually
      // fail — a full disk, a killed process mid-write — so doing it first
      // means such a failure leaves nothing changed, and the browser's retry
      // can safely re-run the whole submission from scratch.
      const resultTemp = join(stateDir, `${RESULT_FILE}.tmp`);
      await writeFile(resultTemp, `${JSON.stringify(result, null, 2)}\n`, 'utf8');

      await writeState(stateDir, next);
      // The submission is now durable. From this point on a retry must never
      // be allowed to re-run it — even if the rename just below somehow
      // fails — because that would re-apply it on top of the state just
      // written and duplicate every new thread and reply.
      markPersisted();
      await rename(resultTemp, join(stateDir, RESULT_FILE));

      return { unanchored };
    },
  });

  await handle.waitForSubmission(24 * 60 * 60 * 1000);
  // server.json is already gone by now — startServer's submit handler
  // removes it the instant a submission is accepted, not here at close.
  // This delay exists only to give the HTTP response time to actually reach
  // the browser before the process exits; it is not a liveness window.
  setTimeout(() => void handle.close().then(() => process.exit(0)), 250).unref();
}

/**
 * Wait for a result to appear, either from this process's server or another's.
 *
 * The file is always read once before the deadline is consulted, so
 * `--timeout 0` means "look now and do not wait" rather than "do not look" —
 * which is what it used to mean, and what made it a way to miss a submission
 * that had already landed. A zero timeout is the only honest way to ask
 * "has the human submitted yet?" without blocking for the full wait, and an
 * answer of `pending` is only worth anything if the question was actually put.
 */
async function waitForResult(stateDir: string, timeoutSeconds: number): Promise<CliResult | null> {
  const deadline = Date.now() + timeoutSeconds * 1000;

  for (;;) {
    const raw = await readFile(join(stateDir, RESULT_FILE), 'utf8').catch(() => null);
    if (raw !== null) {
      // Parse before deleting: result.json is now written via temp-plus-rename,
      // so a torn read should not happen, but a reader must still never lose
      // the file to a parse failure it could otherwise recover from by retrying.
      const parsed = JSON.parse(raw) as CliResult;
      await rm(join(stateDir, RESULT_FILE), { force: true });
      return parsed;
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const LOCK_FILE = 'server.lock';
/**
 * How long a lock is trusted even though its owner looks alive (a pid can be
 * recycled). Generous, because opening a round diffs the whole repository; an
 * owner that died is noticed straight away, by its pid.
 */
const LOCK_STALE_MS = 60_000;

interface SpawnLock {
  pid: number;
  at: string;
}

function isEExist(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'EEXIST';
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
 * Reading server.json and deciding to open a round is not one atomic step, so
 * two near-simultaneous invocations can both decide to — both advance
 * state.json, and the loser's server has no server.json pointing at it and
 * leaks until the machine restarts. `wx` is an exclusive create: the
 * filesystem itself guarantees only one caller can create this file when
 * several race to do so, which is what makes the decision atomic.
 *
 * Returns true if this invocation won the race and should spawn the server;
 * false if another invocation already holds a fresh lock and is doing it.
 */
async function acquireSpawnLock(stateDir: string): Promise<boolean> {
  const lockPath = join(stateDir, LOCK_FILE);
  const mine: SpawnLock = { pid: process.pid, at: new Date().toISOString() };
  await mkdir(stateDir, { recursive: true });

  try {
    await writeFile(lockPath, JSON.stringify(mine), { flag: 'wx' });
    return true;
  } catch (error) {
    if (!isEExist(error)) throw error;
  }

  const raw = await readFile(lockPath, 'utf8').catch(() => null);
  if (raw === null) {
    // The holder released it between our failed create and this read.
    return acquireSpawnLock(stateDir);
  }

  let other: Partial<SpawnLock> | null;
  try {
    other = JSON.parse(raw) as Partial<SpawnLock>;
  } catch {
    other = null;
  }

  const fresh = typeof other?.at === 'string' && Date.now() - Date.parse(other.at) < LOCK_STALE_MS;
  const alive = typeof other?.pid === 'number' && isPidAlive(other.pid);
  if (fresh && alive) return false;

  // Stale or unreadable: the invocation that made it is gone or long past
  // any reasonable spawn time. Take over rather than wait on it forever.
  await rm(lockPath, { force: true });
  return acquireSpawnLock(stateDir);
}

/** Only ever called by the invocation that acquired the lock — never by a loser waiting on it. */
async function releaseSpawnLock(stateDir: string): Promise<void> {
  await rm(join(stateDir, LOCK_FILE), { force: true });
}

/**
 * Delete request.json, reporting whether there was one to delete. `rm` with
 * `force` cannot tell "removed" from "was never there", and the caller has to
 * say which happened.
 */
async function discardRequest(stateDir: string): Promise<boolean> {
  try {
    await unlink(join(stateDir, REQUEST_FILE));
    return true;
  } catch (error) {
    if (isENOENT(error)) return false;
    throw error;
  }
}

/**
 * `--prepare`: print the range and a line-numbered diff, and nothing else.
 *
 * Strictly read-only. It never reads or consumes request.json, never touches
 * state.json, never takes the spawn lock and never starts a server, so it is
 * safe to run at any point — including while a round is open.
 */
async function prepareMain(root: string, options: CliOptions): Promise<void> {
  const range = await resolveRange(options.base, { cwd: root });
  const files = await listChangedFiles(range, { cwd: root });
  if (files.length === 0) {
    emitText('no changes\n');
    return;
  }

  const prepared: PreparedFile[] = [];
  for (const entry of files) {
    if (entry.binary || isTooLarge(entry)) {
      prepared.push({ entry, lines: null });
      continue;
    }

    const lines = numberHunks(await readFileDiff(entry, range, { cwd: root }));

    // `git diff` never lists an untracked file, so an added file with no
    // hunks is one git has never seen. Read it off disk instead; an added
    // file that really is empty renders as nothing either way.
    if (lines.length === 0 && entry.status === 'added') {
      const content = await readSide(entry.path, 'new', range, { cwd: root });
      prepared.push({ entry, lines: wholeFileAsAdditions(content ?? '') });
      continue;
    }

    prepared.push({ entry, lines });
  }

  emitText(renderPrepare(range, prepared));
}

/**
 * Whether this invocation is asking for `--prepare`, decided from raw argv
 * rather than a parsed `CliOptions`. Two callers need this before an options
 * object can exist at all: `main()` itself, because `parseArgs` can throw
 * before producing one, and the signal handlers installed at module load
 * below them, which run even earlier — before `main()` has read anything.
 * Hoisted to module scope so both see the same answer.
 */
const wantsPrepare = process.argv.slice(2).includes('--prepare');

async function main(): Promise<void> {
  // `--prepare` promises plain text on every path, but parseArgs itself can
  // throw — an unknown flag, a non-numeric --timeout — before there is an
  // options object to consult. Look for the flag in the raw argv first, so a
  // bad invocation of this mode cannot fall through to the framed result the
  // top-level handler would otherwise print.
  const argv = process.argv.slice(2);

  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (!wantsPrepare) throw error;
    emitText(`${prefixed(error)}\n`, 1, process.stderr);
    return;
  }

  const cwd = process.cwd();

  const root = await repoRoot({ cwd }).catch(() => null);
  if (root === null) {
    if (options.prepare) {
      emitText('web-review: not a git repository\n', 1, process.stderr);
      return;
    }
    emit(errorResult('not a git repository'), 1);
    return;
  }

  if (options.prepare) {
    // Plain text end to end, including failures: this mode never emits a
    // framed CliResult, so an agent parsing it must not have to handle two
    // output shapes from one command.
    try {
      await prepareMain(root, options);
    } catch (error) {
      emitText(`${prefixed(error)}\n`, 1, process.stderr);
    }
    return;
  }

  const gitDir = await resolveGitDir({ cwd: root });
  const stateDir = stateDirFor(gitDir);

  if (options.serveInternal) {
    // Nobody reads this half's stdout. Its stderr is server.log, which is
    // where the invocation that spawned it looks for a reason.
    try {
      await serveMain(root, stateDir);
    } catch (error) {
      emitText(`${prefixed(error)}\n`, 1, process.stderr);
    }
    return;
  }

  if (options.stop) {
    const record = await readServerRecord(stateDir);
    // A record can outlive its process (a crash, a reboot, a recycled pid).
    // Reuse the same token-authenticated liveness check the re-attach path
    // uses below, rather than signalling a bare pid: an unchecked
    // `process.kill(record.pid)` could hit an unrelated process that
    // happens to have reused that pid since the record was written.
    const alive = record !== null && (await isServerAlive(record));

    if (alive) {
      try {
        process.kill(record.pid);
      } catch {
        // Already gone.
      }
      await removeServerRecord(stateDir);
      emit({ ...abortedResult(), message: 'server stopped' });
      return;
    }

    // Nothing alive to stop. Clear a stale record if one was left behind,
    // and say so truthfully instead of claiming a stop that did not happen.
    if (record) await removeServerRecord(stateDir);
    emit({ ...abortedResult(), message: 'no server was running' });
    return;
  }

  // Find the open round, or be the one invocation that opens it. Everything
  // that decides or changes what the next round is happens under the lock: two
  // near-simultaneous invocations would otherwise both fold request.json into
  // state.json, and trip over each other's files doing it.
  for (;;) {
    const server = await findServer(stateDir);
    if (server) {
      await reattach(stateDir, server, options);
      return;
    }
    if (await acquireSpawnLock(stateDir)) {
      // Another invocation may have finished opening a round in between.
      if (!(await findServer(stateDir))) break;
      await releaseSpawnLock(stateDir);
    } else if (!(await waitForOther(stateDir))) {
      emit(errorResult(START_FAILED), 1);
      return;
    }
  }

  // `emit` schedules the process's exit, so it must only ever be called once
  // the lock is gone — hence an outcome returned rather than emitted in there.
  let opened: Opened;
  try {
    opened = await openReview(root, stateDir, options);
  } finally {
    await releaseSpawnLock(stateDir);
  }
  if ('result' in opened) {
    emit(opened.result, opened.result.status === 'error' ? 1 : 0);
    return;
  }

  const { url } = opened;
  if (options.open) {
    openBrowser(url);
  } else {
    // README.md documents --no-open as printing the URL instead of opening a
    // browser. Without this, the URL would only ever appear once --timeout
    // elapses and this prints a `pending` result — stderr, not stdout, so it
    // never mixes with the framed JSON contract an agent parses from stdout.
    process.stderr.write(`${url}\n`);
  }

  const result = await waitForResult(stateDir, options.timeoutSeconds);
  emit(result ?? pendingResult(url));
}

const START_FAILED = 'the review server failed to start';

function urlOf(record: ServerRecord): string {
  return `http://127.0.0.1:${record.port}/?t=${record.token}`;
}

/** The server holding the open round, or null when there is none alive. */
async function findServer(stateDir: string): Promise<ServerRecord | null> {
  const record = await readServerRecord(stateDir);
  return record && (await isServerAlive(record)) ? record : null;
}

/** Wait for the submission of a round some earlier invocation opened. */
async function reattach(
  stateDir: string,
  server: ServerRecord,
  options: CliOptions,
): Promise<void> {
  // A round is already open, and its state already holds everything the
  // agent wrote for it. `pending` tells the agent to run the command
  // again, and rewriting request.json first is a natural way to do that —
  // so a request.json sitting here describes the round already under
  // review, not a new one. Leaving it on disk would bank it for the NEXT
  // round, where every annotation in it reappears a second time beside the
  // reviewer's fresh comments. Consume it here instead.
  //
  // The `unconsumed result` branch of `openReview` deliberately does the
  // opposite and keeps the file: no round is open there, so a request.json
  // really is input still waiting for its turn.
  const discarded = await discardRequest(stateDir);

  // A previous round's result.json, if any, was already removed by the
  // process that read it (or never existed). What we wait for here is
  // strictly a fresh write from the still-running server, so re-attachment
  // can never return a stale outcome.
  const result = await waitForResult(stateDir, options.timeoutSeconds);
  if (result) {
    emit(result);
    return;
  }

  // Say that the request was dropped rather than dropping it silently —
  // the same principle `unanchored` follows for a comment that could not
  // be placed.
  const pending = pendingResult(urlOf(server));
  emit(
    discarded ?
      {
        ...pending,
        message: `a review was already open, so ${REQUEST_FILE} described that round and was consumed rather than held for the next one. Re-run the command as-is; there is no need to write it again.`,
      }
    : pending,
  );
}

/** Either a round is open at `url`, or there is something to report instead. */
type Opened = { url: string } | { result: CliResult };

/** Open the next round and start its server. Only ever called with the spawn lock held. */
async function openReview(root: string, stateDir: string, options: CliOptions): Promise<Opened> {
  await removeServerRecord(stateDir);

  // The server that handled the previous round may have received a
  // submission, written result.json, and exited before this invocation ever
  // started — the CLI is re-entrant, so nothing was left waiting for it.
  // `waitForResult` deletes the file the moment it delivers it to an
  // invocation, so its mere presence here reliably means "submitted but
  // never yet delivered", never a stale leftover. Delivering it must happen
  // before `openRound` below touches state.json, or this round's own result
  // is lost and a fresh round gets opened (and the round counter advanced)
  // for a review that had already finished.
  const unconsumed = await waitForResult(stateDir, 0);
  if (unconsumed) return { result: unconsumed };

  // Read but do not yet delete request.json: everything between here and the
  // writeState call below can fail (a bad --base, resolveRange, an empty
  // diff) and end the invocation before the round is durable. Deleting only
  // after writeState succeeds means every one of those earlier failures
  // leaves the agent's summary and annotations in place to retry — a
  // malformed request.json is already left in place by readRequest itself
  // (it throws before returning), so this keeps both cases consistent.
  const request = await readRequest(stateDir);
  const range = await resolveRange(options.base === 'auto' ? request.base : options.base, { cwd: root });

  const files = await listChangedFiles(range, { cwd: root });
  if (files.length === 0) return { result: noChangesResult() };

  const previous = await readState(stateDir);
  const state = await openRound(previous, request, linesLookup(range, root, files));
  await writeState(stateDir, state);
  // request.json has now been durably folded into state.json: only past this
  // point is it safe to consume, so a crash or bad exit before here can never
  // lose it.
  const consumed = await discardRequest(stateDir);

  const session: SessionFile = {
    base: range.base,
    label: range.label,
    staged: range.staged,
    summary: request.summary,
    token: makeToken(),
    port: options.port,
  };
  await writeFile(join(stateDir, SESSION_FILE), JSON.stringify(session, null, 2), 'utf8');

  const started = await spawnServer(root, stateDir);
  if ('url' in started) return started;

  // No server, so no round: put everything back the way it was, or the retry
  // would open round N+1 with the agent's summary and annotations gone.
  await writeState(stateDir, previous);
  if (consumed) await writeRequest(stateDir, request);
  return { result: errorResult(`${START_FAILED}: ${started.reason}`) };
}

const LOG_FILE = 'server.log';

/** Start the detached half, and wait until it is listening or has failed to. */
async function spawnServer(
  root: string,
  stateDir: string,
): Promise<{ url: string } | { reason: string }> {
  const logPath = join(stateDir, LOG_FILE);
  const log = await open(logPath, 'w');
  let exited = false;
  let child: ChildProcess;
  try {
    // Spawn this module by its own resolved path, not by `process.argv[1]`:
    // the child re-runs the entry-point check below, and handing it the
    // path the parent happened to be addressed by makes that check depend
    // on how the caller spelled it.
    child = spawn(process.execPath, [modulePath, '--__serve'], {
      cwd: root,
      detached: true,
      stdio: ['ignore', 'ignore', log.fd],
    });
    child.on('error', () => (exited = true));
    child.on('exit', () => (exited = true));
    child.unref();
  } finally {
    await log.close();
  }

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!exited && Date.now() < deadline) {
    const record = await readServerRecord(stateDir);
    if (record) return { url: urlOf(record) };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  // Too slow to be waited for any longer: it must not come up after all and
  // announce a round the caller is about to undo.
  if (!exited) child.kill();

  const said = (await readFile(logPath, 'utf8').catch(() => '')).trim();
  return { reason: said.replace(/^web-review: /, '') || 'it gave no reason' };
}

/** How long a server gets to start listening. */
const START_TIMEOUT_MS = 5_000;

/**
 * Wait for the invocation holding the lock to be done with it, one way or the
 * other. False when it is still at it after as long as we are willing to wait.
 */
async function waitForOther(stateDir: string): Promise<boolean> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const lock = await readFile(join(stateDir, LOCK_FILE), 'utf8').catch(() => null);
    if (lock === null || (await findServer(stateDir))) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

/**
 * Only run when this module is the process entry point — i.e. it was invoked
 * as `node cli.js ...`, not imported by a test. A test importing this module
 * for `parseArgs` runs under a different entry point, so it never triggers
 * `main()` or installs the signal handlers below.
 *
 * Comparing `import.meta.url` against `pathToFileURL(process.argv[1])`
 * directly would be wrong: Node resolves a module URL through symlinks but
 * leaves `process.argv[1]` exactly as the caller spelled it. A skill
 * directory is routinely a symlink, and the two then never match — `main()`
 * never runs, and the process exits 0 having printed nothing at all, which
 * an agent reads as a silent success. Compare real paths instead, on both
 * sides, so the check also holds under `--preserve-symlinks-main` (which
 * leaves `import.meta.url` symlinked rather than the other way round).
 */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(modulePath);
  } catch {
    // `argv[1]` names nothing we can resolve on disk, so it is not this file.
    return false;
  }
}

if (isEntryPoint()) {
  /**
   * A cancelled review must never reach the agent as silence, which it could
   * mistake for approval. Print an explicit `aborted` and leave the detached
   * server running so re-running the command re-attaches.
   *
   * `--prepare` opens no round and has nothing to abort — it just shells out
   * to `git diff` per file, which on a large repository is a real window for
   * a harness timeout kill or a Ctrl-C to land in. That mode's whole contract
   * is plain text on every path; printing a framed `<<<WEB_REVIEW_RESULT>>>`
   * envelope here would breach it for the one signal-driven exit the rest of
   * this file doesn't already special-case. Exit bare instead, the same code
   * either way, so an agent piping this output never has to handle two shapes.
   */
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => (wantsPrepare ? process.exit(130) : emit(abortedResult(), 130)));
  }

  main().catch((error: unknown) => {
    emit(errorResult(error instanceof Error ? error.message : 'unexpected error'), 1);
  });
}

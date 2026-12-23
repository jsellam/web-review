import { createServer, type AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI, cli, repo, run, sessionAt, useCliRepo } from './test-helpers/cli.js';
import { parseFramed } from '../shared/protocol.js';

useCliRepo();

describe('the CLI, opening a review', () => {
  it('reports no_changes and never opens a browser on a clean tree', async () => {
    expect(await cli(['--no-open'])).toEqual({ status: 'no_changes' });
  });

  it('leaves request.json in place on a no_changes exit, so the agent can retry', async () => {
    const stateDir = join(repo.dir, '.git', 'web-review');
    await mkdir(stateDir, { recursive: true });
    await writeFile(
      join(stateDir, 'request.json'),
      JSON.stringify({ summary: 'a summary the agent must not lose' }),
      'utf8',
    );

    expect(await cli(['--no-open'])).toEqual({ status: 'no_changes' });

    const survived = JSON.parse(await readFile(join(stateDir, 'request.json'), 'utf8')) as {
      summary: string;
    };
    expect(survived.summary).toBe('a summary the agent must not lose');
  });

  it('leaves request.json in place when the base ref cannot be resolved', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    await mkdir(stateDir, { recursive: true });
    await writeFile(
      join(stateDir, 'request.json'),
      JSON.stringify({ summary: 'keep me', base: 'nosuchref' }),
      'utf8',
    );

    const result = await cli(['--no-open']);
    expect(result.status).toBe('error');

    const survived = JSON.parse(await readFile(join(stateDir, 'request.json'), 'utf8')) as {
      summary: string;
    };
    expect(survived.summary).toBe('keep me');
  });

  it('leaves request.json in place when an annotation points nowhere, and says which', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    const request = join(stateDir, 'request.json');
    await mkdir(stateDir, { recursive: true });
    await writeFile(
      request,
      JSON.stringify({ annotations: [{ file: 'src/auth.ts', line: 99, side: 'new', body: 'x' }] }),
      'utf8',
    );

    const result = await cli(['--no-open', '--timeout', '0']);

    expect(result.status).toBe('error');
    expect(result.message).toContain('annotations[0]: no line 99');
    expect(await readFile(request, 'utf8')).toContain('src/auth.ts');
    await expect(readFile(join(stateDir, 'state.json'), 'utf8')).rejects.toThrow();
  });

  it('errors outside a git repository', async () => {
    const { stdout } = await run(process.execPath, [CLI], { cwd: '/tmp' })
      .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));

    expect(parseFramed(stdout)).toEqual({ status: 'error', message: 'not a git repository' });
  });

  it('returns pending with a URL when the reviewer takes too long', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const result = await cli(['--no-open', '--timeout', '2']);

    expect(result.status).toBe('pending');
    expect(result.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]{32}$/);
  }, 20_000);

  it('prints the URL to stderr under --no-open, per README, instead of staying silent', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const { stdout, stderr } = await run(process.execPath, [CLI, '--no-open', '--timeout', '0'], {
      cwd: repo.dir,
    });

    const result = parseFramed(stdout);
    expect(result.status).toBe('pending');
    // Printed to stderr, never stdout, so it can never be mistaken for part
    // of the framed JSON contract an agent parses from stdout.
    expect(stderr.trim()).toBe(result.url);
  }, 20_000);

  it('does not spawn a second server when a fresh lock is already held', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    await mkdir(stateDir, { recursive: true });

    // Simulate another invocation that is mid-spawn: a lock naming a pid
    // that is genuinely alive (this test process itself) and a timestamp
    // from just now.
    await writeFile(
      join(stateDir, 'server.lock'),
      JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
      'utf8',
    );

    const result = await cli(['--no-open', '--timeout', '2']);

    // With no real server ever spawned by either "invocation", this one must
    // give up waiting for server.json rather than start its own — proving it
    // deferred to the lock instead of racing past it.
    expect(result).toEqual({ status: 'error', message: 'the review server failed to start' });
    await expect(readFile(join(stateDir, 'server.json'), 'utf8')).rejects.toThrow();
  }, 20_000);

  it('says why the server could not start, and leaves the round unopened', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'request.json'), JSON.stringify({ summary: 'keep me' }), 'utf8');

    const squatter = createServer();
    await new Promise<void>((done) => squatter.listen(0, '127.0.0.1', done));
    const { port } = squatter.address() as AddressInfo;
    try {
      const result = await cli(['--no-open', '--timeout', '0', '--port', String(port)]);
      expect(result.status).toBe('error');
      expect(result.message).toMatch(/^the review server failed to start: .*EADDRINUSE/);
    } finally {
      await new Promise((done) => squatter.close(done));
    }

    // The retry is still round 1, and still has what the agent wrote.
    const pending = await cli(['--no-open', '--timeout', '0']);
    const session = await sessionAt(pending.url!);
    expect(session).toMatchObject({ round: 1, summary: 'keep me' });
  }, 20_000);

  it('opens a single round when two invocations start at once', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    await mkdir(stateDir, { recursive: true });
    await writeFile(
      join(stateDir, 'request.json'),
      JSON.stringify({
        summary: 'once',
        annotations: [{ file: 'src/auth.ts', line: 2, side: 'new', body: 'why 2?' }],
      }),
      'utf8',
    );

    const [one, two] = await Promise.all([
      cli(['--no-open', '--timeout', '0']),
      cli(['--no-open', '--timeout', '0']),
    ]);

    expect([one.status, two.status]).toEqual(['pending', 'pending']);
    expect(one.url).toBe(two.url);
    const session = await sessionAt(one.url!);
    expect(session).toMatchObject({ round: 1, summary: 'once' });
    expect(session.threads).toHaveLength(1);
  }, 20_000);

  it('still delivers a result when the platform has no browser opener', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    // Force a PATH containing only `git` (as a symlink to the real binary),
    // so the browser-opener spawn (`open`/`xdg-open`) genuinely cannot find
    // its executable, without breaking anything else the CLI shells out to.
    const { stdout: gitPath } = await run('which', ['git']);
    const binDir = await mkdtemp(join(tmpdir(), 'web-review-bin-'));
    await symlink(gitPath.trim(), join(binDir, 'git'));

    try {
      // Deliberately omit --no-open: this exercises the real openBrowser()
      // path, which previously crashed the whole process before any result
      // was printed when the opener binary was missing.
      const { stdout } = await run(process.execPath, [CLI, '--timeout', '0'], {
        cwd: repo.dir,
        env: { ...process.env, PATH: binDir },
      }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));

      expect(parseFramed(stdout).status).toBe('pending');
    } finally {
      await rm(binDir, { recursive: true, force: true });
    }
  }, 20_000);

  it('runs when invoked through a symlinked path, as a linked skill directory is', async () => {
    // A skill directory is routinely a symlink (~/.claude/skills/web-review ->
    // ~/.agents/skills/web-review). Node resolves import.meta.url to the
    // realpath but leaves process.argv[1] symlinked, so an entry-point guard
    // comparing the two never fires and the process exits 0 having done
    // nothing at all: no server, no browser, no framed result. The detached
    // half is spawned with the same argv[1], so it must survive this too.
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const linkParent = await mkdtemp(join(tmpdir(), 'web-review-link-'));
    const link = join(linkParent, 'dist');
    await symlink(dirname(CLI), link);

    try {
      const { stdout } = await run(
        process.execPath,
        [join(link, 'web-review.mjs'), '--no-open', '--timeout', '0'],
        { cwd: repo.dir },
      ).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));

      expect(parseFramed(stdout).status).toBe('pending');
    } finally {
      await rm(linkParent, { recursive: true, force: true });
    }
  }, 20_000);

  it('reviews from inside a git worktree, where .git is a file, not a directory', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'web-review-wt-'));
    const worktree = join(parent, 'feature');
    await repo.run('worktree', 'add', '-b', 'feature', worktree);
    await writeFile(
      join(worktree, 'src/auth.ts'),
      'export function sign() {\n  return 2;\n}\n',
      'utf8',
    );

    try {
      const { stdout } = await run(process.execPath, [CLI, '--no-open', '--timeout', '0'], {
        cwd: worktree,
      }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));

      expect(parseFramed(stdout).status).toBe('pending');

      // State belongs to the worktree's own git dir — .git/worktrees/feature
      // in the main checkout — never to a `.git` directory under the
      // worktree root, which does not exist, and never to the main
      // checkout's own state, which belongs to a different set of changes.
      const { stdout: gitDir } = await run('git', ['rev-parse', '--absolute-git-dir'], {
        cwd: worktree,
      });
      const stateDir = join(gitDir.trim(), 'web-review');
      const state = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8')) as {
        round: number;
      };
      expect(state.round).toBe(1);
      await expect(readFile(join(repo.dir, '.git', 'web-review', 'state.json'), 'utf8')).rejects.toThrow();
    } finally {
      await run(process.execPath, [CLI, '--stop'], { cwd: worktree }).catch(() => undefined);
      await rm(parent, { recursive: true, force: true });
    }
  }, 20_000);

  it('does not bank a request.json written before a re-attach into the next round', async () => {
    // The agent is told to run the command again when it gets `pending`, and
    // it may well rewrite request.json before doing so. That re-run only
    // re-attaches to the round already open — which already contains those
    // annotations — so a request.json left on disk is not "unconsumed input"
    // waiting for its turn: it is a duplicate of the current round, and
    // folding it into the next one makes every agent annotation appear a
    // second time next to the reviewer's fresh comments.
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    const request = join(stateDir, 'request.json');
    const body = JSON.stringify({
      summary: 'Change the return value.',
      annotations: [{ file: 'src/auth.ts', line: 2, side: 'new', body: 'why 2?' }],
    });

    await mkdir(stateDir, { recursive: true });
    await writeFile(request, body, 'utf8');
    expect((await cli(['--no-open', '--timeout', '0'])).status).toBe('pending');

    // Round 1 is open and holds the annotation. The agent re-runs, rewriting
    // the same request.json as it goes.
    await writeFile(request, body, 'utf8');
    const reattached = await cli(['--no-open', '--timeout', '0']);
    expect(reattached.status).toBe('pending');
    await expect(readFile(request, 'utf8')).rejects.toThrow();

    // Open the next round with nothing new to say, and the annotation must
    // still be there exactly once.
    await cli(['--stop']);
    expect((await cli(['--no-open', '--timeout', '0'])).status).toBe('pending');

    const state = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8')) as {
      round: number;
      threads: { messages: { body: string }[] }[];
    };
    expect(state.round).toBe(2);
    const said = state.threads.flatMap((t) => t.messages).filter((m) => m.body === 'why 2?');
    expect(said).toHaveLength(1);
  }, 30_000);
});

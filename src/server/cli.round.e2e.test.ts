import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, repo, useCliRepo, waitForExit } from './test-helpers/cli.js';
import { readServerRecord } from './http/server.js';
import type { SessionPayload } from '../shared/types.js';

useCliRepo();

describe('the CLI, through a round', () => {
  it('carries the agent summary and annotations into the session', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    await mkdir(stateDir, { recursive: true });
    await writeFile(
      join(stateDir, 'request.json'),
      JSON.stringify({
        summary: 'Change the return value.',
        annotations: [{ file: 'src/auth.ts', line: 2, side: 'new', body: 'why 2?' }],
      }),
      'utf8',
    );

    const pending = await cli(['--no-open', '--timeout', '0']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    const session = await fetch(`${url.origin}/api/session`, {
      headers: { 'x-review-token': token },
    }).then((r) => r.json() as Promise<SessionPayload>);

    expect(session.summary).toBe('Change the return value.');
    expect(session.round).toBe(1);
    expect(session.files.map((f: { path: string }) => f.path)).toEqual(['src/auth.ts']);
    expect(session.threads[0]!.messages[0]).toMatchObject({ author: 'agent', body: 'why 2?' });

    // The request file is consumed, so it cannot leak into a later round.
    await expect(readFile(join(stateDir, 'request.json'), 'utf8')).rejects.toThrow();
  }, 20_000);

  it('completes a full round: pending, submit, then re-attach returns the review', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const pending = await cli(['--no-open', '--timeout', '0']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    const posted = await fetch(`${url.origin}/api/review`, {
      method: 'POST',
      headers: { 'x-review-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({
        verdict: 'request_changes',
        general: 'One thing.',
        newComments: [{ file: 'src/auth.ts', side: 'new', line: 2, body: 'return a token' }],
      }),
    });
    expect(posted.status).toBe(200);

    const submitted = await cli(['--no-open', '--timeout', '10']);

    expect(submitted.status).toBe('submitted');
    expect(submitted.verdict).toBe('request_changes');
    expect(submitted.general).toBe('One thing.');
    expect(submitted.threads).toHaveLength(1);
    expect(submitted.threads![0]).toMatchObject({
      file: 'src/auth.ts',
      side: 'new',
      status: 'open',
      anchor: { line: 2, content: '  return 2;' },
    });
    expect(submitted.threads![0]!.messages[0]).toMatchObject({
      author: 'user',
      body: 'return a token',
    });
  }, 30_000);

  it('--timeout 0 returns a submission that already landed, instead of pending', async () => {
    // `--timeout 0` is how an agent asks "has the human submitted yet?"
    // without blocking for the full wait — step 2 of the skill opens the
    // round with it, and an agent interrupted mid-review polls with it. It
    // used to consult the deadline before ever reading result.json, so a
    // review submitted seconds earlier came back as `pending` and sat there
    // unread. The file is now always read once, deadline or no deadline.
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const pending = await cli(['--no-open', '--timeout', '0']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    const posted = await fetch(`${url.origin}/api/review`, {
      method: 'POST',
      headers: { 'x-review-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: 'approve', general: '' }),
    });
    expect(posted.status).toBe(200);

    const probed = await cli(['--no-open', '--timeout', '0']);

    expect(probed.status).toBe('submitted');
    expect(probed.verdict).toBe('approve');
  }, 30_000);

  it('--timeout 0 still says pending while the human is still reading', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    await cli(['--no-open', '--timeout', '0']);
    const probed = await cli(['--no-open', '--timeout', '0']);

    expect(probed.status).toBe('pending');
    expect(probed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?t=/);
  }, 30_000);

  it('keeps an old-side comment on a renamed file instead of dropping it', async () => {
    // The old-side content lives at the pre-rename path in the base commit —
    // `src/auth.ts` never existed at `src/renamed-auth.ts` there. A comment
    // on the old side must still resolve through the rename, not vanish.
    await repo.run('mv', 'src/auth.ts', 'src/renamed-auth.ts');
    await repo.commit('rename auth.ts');
    await repo.write('src/renamed-auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const pending = await cli(['--no-open', '--timeout', '0', '--base', 'HEAD~1']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    const posted = await fetch(`${url.origin}/api/review`, {
      method: 'POST',
      headers: { 'x-review-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({
        verdict: 'comment',
        general: '',
        newComments: [
          { file: 'src/renamed-auth.ts', side: 'old', line: 1, body: 'why did this return 1?' },
        ],
      }),
    });
    expect(posted.status).toBe(200);
    expect(((await posted.json()) as { unanchored: unknown[] }).unanchored).toEqual([]);

    const submitted = await cli(['--no-open', '--timeout', '10']);

    expect(submitted.status).toBe('submitted');
    expect(submitted.threads).toHaveLength(1);
    expect(submitted.threads![0]).toMatchObject({
      file: 'src/renamed-auth.ts',
      side: 'old',
      status: 'open',
      anchor: { line: 1, content: 'export function sign() {' },
    });
    expect(submitted.threads![0]!.messages[0]).toMatchObject({
      author: 'user',
      body: 'why did this return 1?',
    });
  }, 30_000);

  it('reports a new comment that cannot be anchored instead of dropping it silently', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const pending = await cli(['--no-open', '--timeout', '0']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    const posted = await fetch(`${url.origin}/api/review`, {
      method: 'POST',
      headers: { 'x-review-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({
        verdict: 'comment',
        general: '',
        // Line 99 does not exist on either side: this can never be anchored.
        newComments: [{ file: 'src/auth.ts', side: 'new', line: 99, body: 'orphaned comment' }],
      }),
    });
    expect(posted.status).toBe(200);
    const body = (await posted.json()) as { unanchored: { file: string; body: string }[] };
    expect(body.unanchored).toEqual([
      { file: 'src/auth.ts', side: 'new', line: 99, body: 'orphaned comment' },
    ]);

    const submitted = await cli(['--no-open', '--timeout', '10']);

    expect(submitted.status).toBe('submitted');
    expect(submitted.threads).toEqual([]);
    expect(submitted.unanchored).toEqual([
      { file: 'src/auth.ts', side: 'new', line: 99, body: 'orphaned comment' },
    ]);
  }, 30_000);

  it('delivers a review submitted after the CLI already returned pending and exited', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');

    const pending = await cli(['--no-open', '--timeout', '0']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    const record = await readServerRecord(stateDir);
    expect(record).not.toBeNull();

    const posted = await fetch(`${url.origin}/api/review`, {
      method: 'POST',
      headers: { 'x-review-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ verdict: 'approve', general: '', newComments: [] }),
    });
    expect(posted.status).toBe(200);

    // The server writes result.json and then exits about 250ms later, with
    // no process left waiting on the submission by the time it does. Wait
    // for the actual exit rather than a fixed sleep, so this reproduces the
    // real race instead of hoping to land inside or outside the window.
    await waitForExit(record!.pid, 10_000);

    // The agent, following SKILL.md, re-runs the CLI exactly as instructed
    // after a `pending` result. The submitted review must not be discarded.
    const result = await cli(['--no-open', '--timeout', '0']);

    expect(result.status).toBe('submitted');
    expect(result.verdict).toBe('approve');
  }, 30_000);

  it('carries a thread into round 2 and follows the line when it moves', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const pending = await cli(['--no-open', '--timeout', '0']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    await fetch(`${url.origin}/api/review`, {
      method: 'POST',
      headers: { 'x-review-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({
        verdict: 'request_changes',
        newComments: [{ file: 'src/auth.ts', side: 'new', line: 2, body: 'return a token' }],
      }),
    });
    await cli(['--no-open', '--timeout', '10']);

    // The agent "fixes" the file by inserting a line above the commented one.
    await repo.write('src/auth.ts', 'export function sign() {\n  // fixed\n  return 2;\n}\n');
    const stateDir = join(repo.dir, '.git', 'web-review');
    await writeFile(
      join(stateDir, 'request.json'),
      JSON.stringify({ replies: [{ threadId: 't1', body: 'Added a note.' }] }),
      'utf8',
    );

    const round2 = await cli(['--no-open', '--timeout', '0']);
    const url2 = new URL(round2.url!);
    const session = await fetch(`${url2.origin}/api/session`, {
      headers: { 'x-review-token': url2.searchParams.get('t')! },
    }).then((r) => r.json() as Promise<SessionPayload>);

    expect(session.round).toBe(2);
    expect(session.threads[0]!.anchor.line).toBe(3);
    expect(session.threads[0]!.status).toBe('open');
    expect(session.threads[0]!.messages).toHaveLength(2);
    expect(session.threads[0]!.messages[1]).toMatchObject({
      author: 'agent',
      round: 2,
      body: 'Added a note.',
    });
  }, 30_000);

  it('delivers a large result through a pipe without truncation', async () => {
    await repo.write('src/auth.ts', 'export function sign() {\n  return 2;\n}\n');

    const pending = await cli(['--no-open', '--timeout', '0']);
    const url = new URL(pending.url!);
    const token = url.searchParams.get('t')!;

    // Comfortably past a pipe's kernel buffer (64-128KiB on common
    // platforms) so a truncated write would be observable, with a marker at
    // the very end so a partial delivery is caught rather than merely a
    // shortened-but-still-valid-looking body.
    const marker = 'END-OF-LARGE-BODY-MARKER';
    const bigBody = 'x'.repeat(300_000) + marker;

    const posted = await fetch(`${url.origin}/api/review`, {
      method: 'POST',
      headers: { 'x-review-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({
        verdict: 'comment',
        general: '',
        newComments: [{ file: 'src/auth.ts', side: 'new', line: 2, body: bigBody }],
      }),
    });
    expect(posted.status).toBe(200);

    const submitted = await cli(['--no-open', '--timeout', '10']);

    expect(submitted.status).toBe('submitted');
    expect(submitted.threads).toHaveLength(1);
    const body = submitted.threads![0]!.messages[0]!.body;
    expect(body).toHaveLength(bigBody.length);
    expect(body.endsWith(marker)).toBe(true);
  }, 30_000);
});

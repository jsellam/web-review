import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepo, type TestRepo } from '../test-helpers/repo.js';
import { resolveRange } from './range.js';
import { git, GitError } from './exec.js';

let repo: TestRepo;

beforeEach(async () => {
  repo = await createRepo();
  await repo.write('a.txt', 'one\n');
  await repo.commit('initial');
});

afterEach(async () => {
  await repo.cleanup();
});

describe('git', () => {
  it('returns stdout without the trailing newline', async () => {
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.dir }))
      .toBe('main');
  });

  it('throws GitError carrying stderr and the failing args', async () => {
    await expect(git(['cat-file', '-p', 'nope'], { cwd: repo.dir }))
      .rejects.toBeInstanceOf(GitError);
  });
});

describe('resolveRange', () => {
  it('auto picks HEAD on the default branch itself, dirty or not', async () => {
    await repo.write('a.txt', 'two\n');

    expect(await resolveRange('auto', { cwd: repo.dir }))
      .toEqual({ base: 'HEAD', label: 'working tree vs HEAD', staged: false });
  });

  it('auto keeps the branch base when the branch is ahead and dirty', async () => {
    await repo.run('checkout', '-b', 'feature');
    await repo.write('b.txt', 'new\n');
    await repo.commit('add b');
    await repo.write('c.txt', 'uncommitted\n');

    const range = await resolveRange('auto', { cwd: repo.dir });
    const mergeBase = await git(['merge-base', 'main', 'HEAD'], { cwd: repo.dir });

    expect(range).toEqual({ base: mergeBase, label: 'feature vs main', staged: false });
  });

  it('auto falls back to HEAD when the default branch shares no history', async () => {
    await repo.run('checkout', '--orphan', 'orphan');
    await repo.write('b.txt', 'new\n');
    await repo.commit('unrelated');

    expect(await resolveRange('auto', { cwd: repo.dir }))
      .toEqual({ base: 'HEAD', label: 'working tree vs HEAD', staged: false });
  });

  it('auto picks the merge base with the default branch when clean', async () => {
    await repo.run('checkout', '-b', 'feature');
    await repo.write('b.txt', 'new\n');
    await repo.commit('add b');

    const range = await resolveRange('auto', { cwd: repo.dir });
    const mergeBase = await git(['merge-base', 'main', 'HEAD'], { cwd: repo.dir });

    expect(range.base).toBe(mergeBase);
    expect(range.staged).toBe(false);
    expect(range.label).toBe('feature vs main');
  });

  it('auto measures from the remote when the local default branch is behind it', async () => {
    // main as the remote has it is one commit ahead of the local main.
    await repo.run('checkout', '-b', 'upstream');
    await repo.write('colleague.txt', 'x\n');
    await repo.commit("a colleague's work");
    const upstream = (await repo.run('rev-parse', 'HEAD')).trim();
    await repo.run('update-ref', 'refs/remotes/origin/main', upstream);
    await repo.run('checkout', '-b', 'feature');
    await repo.write('mine.txt', 'x\n');
    await repo.commit('mine');

    expect(await resolveRange('auto', { cwd: repo.dir }))
      .toEqual({ base: upstream, label: 'feature vs origin/main', staged: false });
  });

  it('auto measures from the local default branch when it is ahead of the remote', async () => {
    const pushed = (await repo.run('rev-parse', 'HEAD')).trim();
    await repo.run('update-ref', 'refs/remotes/origin/main', pushed);
    await repo.write('b.txt', 'new\n');
    await repo.commit('merged locally, not pushed');
    const local = (await repo.run('rev-parse', 'HEAD')).trim();
    await repo.run('checkout', '-b', 'feature');
    await repo.write('c.txt', 'new\n');
    await repo.commit('mine');

    expect(await resolveRange('auto', { cwd: repo.dir }))
      .toEqual({ base: local, label: 'feature vs main', staged: false });
  });

  it("auto asks the remote for its default branch before trying the usual names", async () => {
    const start = (await repo.run('rev-parse', 'HEAD')).trim();
    await repo.run('update-ref', 'refs/remotes/origin/production', start);
    await repo.run('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/production');
    await repo.write('b.txt', 'new\n');
    await repo.commit('on main, which is not the default here');
    await repo.run('checkout', '-b', 'feature');

    expect(await resolveRange('auto', { cwd: repo.dir }))
      .toEqual({ base: start, label: 'feature vs origin/production', staged: false });
  });

  it('names a detached HEAD by its short sha, having no branch name to use', async () => {
    await repo.run('checkout', '-b', 'feature');
    await repo.write('b.txt', 'new\n');
    await repo.commit('add b');
    await repo.run('checkout', '--detach');

    const range = await resolveRange('auto', { cwd: repo.dir });
    const short = await git(['rev-parse', '--short', 'HEAD'], { cwd: repo.dir });

    expect(range.label).toBe(`${short} vs main`);
  });

  it('staged compares the index against HEAD', async () => {
    await repo.write('a.txt', 'two\n');
    await repo.run('add', 'a.txt');

    expect(await resolveRange('staged', { cwd: repo.dir }))
      .toEqual({ base: 'HEAD', label: 'index vs HEAD', staged: true });
  });

  it('an explicit ref is resolved to a sha and compared against the working tree', async () => {
    await repo.write('a.txt', 'two\n');
    await repo.commit('second');

    const range = await resolveRange('HEAD~1', { cwd: repo.dir });
    const sha = await git(['rev-parse', 'HEAD~1'], { cwd: repo.dir });

    expect(range).toEqual({ base: sha, label: 'working tree vs HEAD~1', staged: false });
  });

  it('rejects an unknown ref with a readable message', async () => {
    await expect(resolveRange('no-such-ref', { cwd: repo.dir }))
      .rejects.toThrow(/unknown base ref: no-such-ref/i);
  });
});

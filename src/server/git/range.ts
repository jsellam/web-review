import { git, gitOk, type GitOptions } from './exec.js';

/**
 * What to diff. `staged: false` means "compare `base` against the working tree,
 * and include untracked files"; `staged: true` means "compare the index against `base`".
 */
export interface DiffRange {
  base: string;
  label: string;
  staged: boolean;
}

const DEFAULT_BRANCH_CANDIDATES = ['main', 'master', 'develop', 'trunk'];

const exists = (ref: string, opts: GitOptions) =>
  gitOk(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], opts);

/**
 * The branch a feature branch was most likely cut from, as the refs that can
 * stand for it: the local branch and the remote's copy, whichever exist. What
 * the remote calls its default wins over guessing from a list of usual names.
 */
export async function defaultBranchRefs(opts: GitOptions): Promise<string[]> {
  const remoteHead = await git(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], opts)
    .catch(() => null);
  const names = [
    ...(remoteHead ? [remoteHead.replace(/^origin\//, '')] : []),
    ...DEFAULT_BRANCH_CANDIDATES,
  ];

  for (const name of names) {
    const refs: string[] = [];
    if (await exists(`refs/heads/${name}`, opts)) refs.push(name);
    if (await exists(`refs/remotes/origin/${name}`, opts)) refs.push(`origin/${name}`);
    if (refs.length > 0) return refs;
  }
  return [];
}

export async function resolveRange(spec: string, opts: GitOptions): Promise<DiffRange> {
  if (spec === 'staged') {
    return { base: 'HEAD', label: 'index vs HEAD', staged: true };
  }

  if (spec === 'HEAD') {
    return { base: 'HEAD', label: 'working tree vs HEAD', staged: false };
  }

  if (spec === 'auto') {
    const base = await branchBase(opts);
    return base ?? { base: 'HEAD', label: 'working tree vs HEAD', staged: false };
  }

  if (!(await gitOk(['rev-parse', '--verify', '--quiet', `${spec}^{commit}`], opts))) {
    throw new Error(`web-review: unknown base ref: ${spec}`);
  }
  const base = await git(['rev-parse', spec], opts);
  return { base, label: `working tree vs ${spec}`, staged: false };
}

/**
 * What to call HEAD in a label. The branch name when there is one, and the
 * short sha when HEAD is detached — which is what a person would call it too,
 * and is still more use than the bare word "branch".
 */
async function headLabel(opts: GitOptions): Promise<string> {
  // `symbolic-ref -q` exits non-zero on a detached HEAD rather than printing
  // the useless "HEAD" that `rev-parse --abbrev-ref` would give us there.
  const branch = await git(['symbolic-ref', '--short', '-q', 'HEAD'], opts).catch(() => null);
  if (branch) return branch;

  return (await git(['rev-parse', '--short', 'HEAD'], opts).catch(() => null)) ?? 'HEAD';
}

/**
 * The whole branch: every commit since it left the default branch, plus
 * whatever is still uncommitted. Uncommitted work does *not* narrow the range
 * to HEAD — a feature branch is reviewed as a unit, the way a pull request is.
 *
 * Null when there is nothing wider than HEAD to show: no default branch, HEAD
 * already on it (or behind it), or histories with no common ancestor.
 */
async function branchBase(opts: GitOptions): Promise<DiffRange | null> {
  const head = await git(['rev-parse', 'HEAD'], opts).catch(() => null);

  // Either ref can lag behind the other: a local branch nobody pulled, or a
  // remote nobody pushed to. Measuring from the stale one would show other
  // people's commits as part of this branch, so keep the base nearest to HEAD.
  let nearest: { base: string; ref: string } | null = null;
  for (const ref of await defaultBranchRefs(opts)) {
    const base = await git(['merge-base', ref, 'HEAD'], opts).catch(() => null);
    if (base === null) continue;
    if (!nearest || (base !== nearest.base && (await isAncestor(nearest.base, base, opts)))) {
      nearest = { base, ref };
    }
  }
  if (!nearest || nearest.base === head) return null;

  return { base: nearest.base, label: `${await headLabel(opts)} vs ${nearest.ref}`, staged: false };
}

function isAncestor(older: string, newer: string, opts: GitOptions): Promise<boolean> {
  return gitOk(['merge-base', '--is-ancestor', older, newer], opts);
}

import { readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { git, gitRaw, gitOk, type GitOptions } from './exec.js';
import type { DiffRange } from './range.js';
import type { FileEntry, FileStatus, Side } from '../../shared/types.js';

const NUL = '\u0000';

function diffArgs(range: DiffRange, extra: string[]): string[] {
  return range.staged
    ? ['diff', '--cached', '-M', '-z', ...extra, range.base]
    : ['diff', '-M', '-z', ...extra, range.base];
}

interface Counts {
  additions: number;
  deletions: number;
  binary: boolean;
}

/** With `-z`, `--numstat` prints records with different formats:
 * - Normal: `<added>\t<deleted>\t<path>\0`
 * - Rename/copy: `<added>\t<deleted>\t\0<oldpath>\0<newpath>\0`
 * The path field may be empty for renames, with old and new paths as separate fields.
 */
function parseNumstat(output: string): Map<string, Counts> {
  const counts = new Map<string, Counts>();
  const fields = output.split(NUL);

  let i = 0;
  while (i < fields.length) {
    const field = fields[i]!;

    // Find first two tabs to extract added, deleted, and path remainder
    const tabIdx1 = field.indexOf('\t');
    if (tabIdx1 === -1) {
      i++;
      continue;
    }

    const tabIdx2 = field.indexOf('\t', tabIdx1 + 1);
    if (tabIdx2 === -1) {
      i++;
      continue;
    }

    const added = field.substring(0, tabIdx1);
    const deleted = field.substring(tabIdx1 + 1, tabIdx2);
    const path = field.substring(tabIdx2 + 1);

    if (path === '') {
      // Rename/copy format: next two fields are oldpath and newpath
      const newPath = fields[i + 2] ?? '';
      if (newPath) {
        counts.set(newPath, {
          additions: added === '-' ? 0 : Number(added),
          deletions: deleted === '-' ? 0 : Number(deleted),
          binary: added === '-' && deleted === '-',
        });
      }
      i += 3;
    } else {
      // Normal format: path is after the second tab
      counts.set(path, {
        additions: added === '-' ? 0 : Number(added),
        deletions: deleted === '-' ? 0 : Number(deleted),
        binary: added === '-' && deleted === '-',
      });
      i += 1;
    }
  }
  return counts;
}

const STATUS_MAP: Record<string, FileStatus> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  T: 'modified',
};

export async function listChangedFiles(
  range: DiffRange,
  opts: GitOptions,
): Promise<FileEntry[]> {
  const [numstat, nameStatus] = await Promise.all([
    git(diffArgs(range, ['--numstat']), opts),
    git(diffArgs(range, ['--name-status']), opts),
  ]);

  const counts = parseNumstat(numstat);
  const entries: FileEntry[] = [];

  // Parse NUL-delimited nameStatus records
  // Format with -z: status\0path\0 for normal, status\0oldpath\0newpath\0 for renames
  const records = nameStatus.split(NUL).filter((r) => r.length > 0);
  let i = 0;
  while (i < records.length) {
    const code = records[i]!.charAt(0);
    const status = STATUS_MAP[code] ?? 'modified';

    const isRename = code === 'R';
    if (isRename) {
      // Rename format: status\0oldpath\0newpath\0
      const oldPath = records[i + 1] ?? '';
      const path = records[i + 2] ?? oldPath;
      entries.push({
        path,
        oldPath,
        status,
        ...(counts.get(path) ?? { additions: 0, deletions: 0, binary: false }),
      });
      i += 3;
    } else {
      // Normal format: status\0path\0
      const path = records[i + 1] ?? '';
      entries.push({
        path,
        oldPath: status === 'added' ? null : path,
        status,
        ...(counts.get(path) ?? { additions: 0, deletions: 0, binary: false }),
      });
      i += 2;
    }
  }

  if (!range.staged) entries.push(...(await listUntracked(opts)));

  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

/** `git diff` never lists untracked files, so we add them as pure additions. */
async function listUntracked(opts: GitOptions): Promise<FileEntry[]> {
  const output = await git(['ls-files', '--others', '--exclude-standard', '-z'], opts);
  const paths = output.split(NUL).filter((p) => p.length > 0);

  return Promise.all(
    paths.map(async (path) => {
      const content = await readFile(join(opts.cwd, path), 'utf8').catch(() => null);
      const binary = content === null || content.includes(NUL);
      return {
        path,
        oldPath: null,
        status: 'added' as const,
        additions: binary || content === null ? 0 : countLines(content),
        deletions: 0,
        binary,
      };
    }),
  );
}

function countLines(content: string): number {
  if (content.length === 0) return 0;
  const lines = content.split('\n');
  return content.endsWith('\n') ? lines.length - 1 : lines.length;
}

/**
 * Maps a renamed file's current (new) path to its pre-rename (old) path.
 * `Thread.file` always stores the new path, on both sides (see
 * `applySubmission`/`openRound`), so an old-side lookup for a renamed file
 * must translate through this map before it can find the file at `base` —
 * the file never existed at the new path there.
 */
export function renameMap(files: FileEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of files) {
    if (file.status === 'renamed' && file.oldPath) map.set(file.path, file.oldPath);
  }
  return map;
}

/**
 * A blob as checking it out would write it. The working tree holds converted
 * files — CRLF under `core.autocrlf` or `eol=crlf`, anything a `filter` smudges
 * — so comparing it with the raw blob would show every line as changed.
 */
function readBlob(object: string, opts: GitOptions): Promise<string> {
  return gitRaw(['cat-file', '--filters', object], opts);
}

export async function readSide(
  path: string,
  side: Side,
  range: DiffRange,
  opts: GitOptions,
): Promise<string | null> {
  if (side === 'old') {
    // Verify the ref exists before checking the path; let bad refs throw
    const refExists = await gitOk(
      ['rev-parse', '--verify', '--quiet', `${range.base}^{commit}`],
      opts,
    );
    if (!refExists) {
      // Call without --quiet to get the error message
      await git(['rev-parse', '--verify', `${range.base}^{commit}`], opts);
      throw new Error('unreachable');
    }

    // Now check if the file exists on that ref
    const fileExists = await gitOk(['cat-file', '-e', `${range.base}:${path}`], opts);
    if (!fileExists) return null;
    return readBlob(`${range.base}:${path}`, opts);
  }

  if (range.staged) {
    const exists = await gitOk(['cat-file', '-e', `:${path}`], opts);
    if (!exists) return null;
    return readBlob(`:${path}`, opts);
  }

  // This is the one branch that reads the raw filesystem with a path that
  // ultimately comes from an HTTP query parameter (GET /api/file), so a
  // `path` containing `..` must never be allowed to escape the repository —
  // unlike the git-object branches above, which can only ever resolve to
  // paths git itself tracked.
  const root = resolve(opts.cwd);
  const full = resolve(root, path);
  if (full !== root && !full.startsWith(root + sep)) return null;

  const info = await stat(full).catch(() => null);
  if (!info?.isFile()) return null;

  // Defence in depth against a tracked-looking path that is actually a
  // symlink escaping the repository: the check above only catches `..`
  // segments in the requested path itself. Resolve the root through symlinks
  // too (not just `full`) — on macOS the temp directory itself is a symlink
  // (`/var` -> `/private/var`), so comparing an unresolved root against a
  // resolved path would reject every request.
  const [realRoot, real] = await Promise.all([
    realpath(root).catch(() => root),
    realpath(full).catch(() => null),
  ]);
  if (real === null || (real !== realRoot && !real.startsWith(realRoot + sep))) return null;

  return readFile(full, 'utf8');
}

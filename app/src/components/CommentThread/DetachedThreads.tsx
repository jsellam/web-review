import { CommentThread } from './CommentThread.js';
import type { FileEntry, Thread } from '../../../../src/shared/types.js';
import styles from './CommentThread.module.css';

interface Props {
  threads: Thread[];
  files: FileEntry[];
}

/**
 * Unresolved threads on files this diff does not contain — a change that was
 * reverted, or committed since. They have no line to sit under, but they still
 * count as points to confirm, so they need a place to be read and resolved.
 */
export function DetachedThreads({ threads, files }: Props) {
  const inDiff = new Set(files.map((file) => file.path));
  const detached = threads.filter((t) => t.status !== 'resolved' && !inDiff.has(t.file));
  if (detached.length === 0) return null;

  return (
    <section className={styles.detached}>
      <h2 className={styles.heading}>Comments on files outside this diff</h2>
      <div className={styles.stack}>
        {detached.map((thread) => (
          <div key={thread.id}>
            <code className={styles.where}>
              {thread.file}:{thread.anchor.line}
            </code>
            <CommentThread thread={thread} />
          </div>
        ))}
      </div>
    </section>
  );
}

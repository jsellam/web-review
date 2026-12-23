import { Card, Typography } from 'antd';
import { CommentThread } from './CommentThread.js';
import type { FileEntry, Thread } from '../../../../src/shared/types.js';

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
    <Card size="small" title="Comments on files outside this diff" style={{ marginBottom: 16 }}>
      {detached.map((thread) => (
        <div key={thread.id}>
          <Typography.Text code>
            {thread.file}:{thread.anchor.line}
          </Typography.Text>
          <CommentThread thread={thread} />
        </div>
      ))}
    </Card>
  );
}

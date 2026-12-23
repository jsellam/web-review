import { CommentThread } from './CommentThread.js';
import { Icon } from '../ui/Icon.js';
import type { Thread } from '../../../../src/shared/types.js';
import styles from './CommentThread.module.css';

interface Props {
  threads: Thread[];
}

export function OutdatedThreads({ threads }: Props) {
  if (threads.length === 0) return null;

  return (
    <details className={styles.outdated}>
      <summary>
        <Icon name="chevron" />
        {`${threads.length} outdated comment${threads.length === 1 ? '' : 's'}`}
      </summary>
      <div className={styles.stack}>
        {threads.map((thread) => (
          <CommentThread key={thread.id} thread={thread} />
        ))}
      </div>
    </details>
  );
}

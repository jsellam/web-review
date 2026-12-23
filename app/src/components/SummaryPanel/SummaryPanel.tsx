import Markdown from 'react-markdown';
import { Icon } from '../ui/Icon.js';
import styles from './SummaryPanel.module.css';

interface Props {
  summary: string;
  threadCount: number;
}

export function SummaryPanel({ summary, threadCount }: Props) {
  if (!summary && threadCount === 0) return null;

  return (
    <section className={styles.panel}>
      {summary ? (
        <div className={styles.prose}>
          <Markdown>{summary}</Markdown>
        </div>
      ) : null}

      {threadCount > 0 ? (
        <p className={styles.points}>
          <Icon name="warning" />
          <span>{`${threadCount} point${threadCount === 1 ? '' : 's'} to confirm`}</span>
        </p>
      ) : null}
    </section>
  );
}

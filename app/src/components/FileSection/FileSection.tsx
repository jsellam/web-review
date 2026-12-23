import { useState, type ReactNode } from 'react';
import { Icon } from '../ui/Icon.js';
import { Tag } from '../ui/Tag.js';
import type { FileEntry } from '../../../../src/shared/types.js';
import styles from './FileSection.module.css';

/** Above this many changed lines a file starts collapsed, per the spec. */
const LARGE_FILE_LINES = 1000;

interface Props {
  file: FileEntry;
  viewed: boolean;
  onViewedChange(value: boolean): void;
  children: ReactNode;
}

export function FileSection({ file, viewed, onViewedChange, children }: Props) {
  const isLarge = file.additions + file.deletions > LARGE_FILE_LINES;
  const [collapsed, setCollapsed] = useState(isLarge);
  const open = !viewed && !collapsed;

  return (
    <section className={`${styles.file} ${viewed ? styles.viewed : ''}`}>
      <header className={`${styles.header} ${open ? styles.open : ''}`}>
        {/* A viewed file is closed by its checkbox, so that is what reopens it. */}
        <button
          type="button"
          className={styles.toggle}
          aria-label={open ? 'Collapse file' : 'Expand file'}
          aria-expanded={open}
          disabled={viewed}
          onClick={() => setCollapsed((value) => !value)}
        >
          <Icon name="chevron" />
        </button>

        <span className={styles.path} title={file.path}>
          {file.path}
        </span>
        {file.status === 'renamed' && file.oldPath ? (
          <span className={styles.renamed} title={file.oldPath}>
            <Tag>renamed from {file.oldPath}</Tag>
          </span>
        ) : null}

        <span className={styles.end}>
          {file.binary ? null : (
            <span className={styles.stat}>
              <span className={styles.additions}>+{file.additions}</span>
              <span className={styles.deletions}>-{file.deletions}</span>
            </span>
          )}
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={viewed}
              onChange={(event) => onViewedChange(event.target.checked)}
            />
            Viewed
          </label>
        </span>
      </header>

      {open ? (
        file.binary ? (
          <p className={styles.binary}>Binary file not shown</p>
        ) : (
          children
        )
      ) : null}
    </section>
  );
}

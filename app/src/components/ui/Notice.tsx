import type { ReactNode } from 'react';
import { Icon } from './Icon.js';
import styles from './Notice.module.css';

interface Props {
  tone: 'warning' | 'error';
  children: ReactNode;
}

export function Notice({ tone, children }: Props) {
  return (
    <div role="alert" className={`${styles.notice} ${styles[tone]}`}>
      <Icon name="warning" className={styles.icon} />
      <div>{children}</div>
    </div>
  );
}

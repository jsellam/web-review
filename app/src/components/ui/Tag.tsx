import type { ReactNode } from 'react';
import styles from './Tag.module.css';

interface Props {
  tone?: 'neutral' | 'accent' | 'add' | 'mod' | 'del';
  children: ReactNode;
}

export function Tag({ tone = 'neutral', children }: Props) {
  return <span className={`${styles.tag} ${styles[tone]}`}>{children}</span>;
}

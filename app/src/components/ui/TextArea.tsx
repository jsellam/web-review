import type { ComponentProps } from 'react';
import styles from './TextArea.module.css';

export function TextArea(props: ComponentProps<'textarea'>) {
  return <textarea {...props} className={styles.textarea} />;
}

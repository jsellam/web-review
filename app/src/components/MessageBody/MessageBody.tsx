import styles from './MessageBody.module.css';

interface Props {
  children: string;
  className?: string;
}

/** The text of a comment, laid out the way it was typed. */
export function MessageBody({ children, className }: Props) {
  return <p className={`${styles.body} ${className ?? ''}`}>{children}</p>;
}

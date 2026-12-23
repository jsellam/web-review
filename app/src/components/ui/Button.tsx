import type { ButtonHTMLAttributes } from 'react';
import styles from './Button.module.css';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** One `primary` at most per surface; `quiet` for what should not compete with it. */
  variant?: 'primary' | 'secondary' | 'quiet';
  /** Destructive. Stays calm until it is pointed at: it is rarely what you came for. */
  danger?: boolean;
  /** Square, for a lone icon. Give it an `aria-label`. */
  square?: boolean;
}

export function Button({ variant = 'secondary', danger, square, className, ...rest }: Props) {
  const classes = [
    styles.button,
    styles[variant],
    danger ? styles.danger : '',
    square ? styles.square : '',
    className ?? '',
  ];
  return <button type="button" className={classes.filter(Boolean).join(' ')} {...rest} />;
}

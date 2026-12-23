import { useEffect, useId, useState } from 'react';
import { Button } from '../ui/Button.js';
import { TextArea } from '../ui/TextArea.js';
import { useDraftStore } from '../../state/draft.js';
import styles from './CommentComposer.module.css';

interface Props {
  initialValue?: string;
  placeholder?: string;
  submitLabel?: string;
  onSubmit(body: string): void;
  onCancel(): void;
}

export function CommentComposer({
  initialValue = '',
  placeholder = 'Leave a comment',
  submitLabel = 'Add comment',
  onSubmit,
  onCancel,
}: Props) {
  const [value, setValue] = useState(initialValue);
  const empty = value.trim().length === 0;

  // Said out loud so the page can warn before this text is left behind.
  const id = useId();
  const typing = !empty && value !== initialValue;
  const setTyping = useDraftStore((state) => state.setTyping);
  useEffect(() => {
    setTyping(id, typing);
    return () => setTyping(id, false);
  }, [id, typing, setTyping]);

  return (
    <div className={styles.composer}>
      <TextArea
        autoFocus
        rows={3}
        value={value}
        placeholder={placeholder}
        onChange={(event) => setValue(event.target.value)}
      />
      <div className={styles.actions}>
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" disabled={empty} onClick={() => onSubmit(value)}>
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}

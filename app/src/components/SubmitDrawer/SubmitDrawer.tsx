import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../ui/Button.js';
import { Icon } from '../ui/Icon.js';
import { Notice } from '../ui/Notice.js';
import { TextArea } from '../ui/TextArea.js';
import { buildSubmit, useDraftStore } from '../../state/draft.js';
import { ApiError, type ReviewApi } from '../../api/client.js';
import type { NewComment, Verdict } from '../../../../src/shared/types.js';
import styles from './SubmitDrawer.module.css';

const VERDICTS: { value: Verdict; label: string; hint: string }[] = [
  { value: 'approve', label: 'Approve', hint: 'Good as it is. The agent stops here.' },
  { value: 'request_changes', label: 'Request changes', hint: 'The agent works through your comments.' },
  { value: 'comment', label: 'Comment', hint: 'Feedback without a decision.' },
];

interface Props {
  api: ReviewApi;
  open: boolean;
  onClose(): void;
  /** `unanchored` lists any new comments the server could not place on a line. */
  onSubmitted(unanchored: NewComment[]): void;
}

function describeDrafts(
  comments: number,
  replies: number,
  toggles: number,
  deletions: number,
): string {
  const parts = [
    comments > 0 ? `${comments} comment${comments === 1 ? '' : 's'}` : null,
    replies > 0 ? `${replies} repl${replies === 1 ? 'y' : 'ies'}` : null,
    toggles > 0 ? `${toggles} thread update${toggles === 1 ? '' : 's'}` : null,
    deletions > 0 ? `${deletions} deletion${deletions === 1 ? '' : 's'}` : null,
  ].filter(Boolean);

  return parts.length === 0 ? 'No pending comments' : parts.join(', ');
}

export function SubmitDrawer({ api, open, onClose, onSubmitted }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const overall = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open && !dialog.current?.open) {
      dialog.current?.showModal();
      // Left alone the browser would focus the close button, which comes first.
      overall.current?.focus();
    } else if (!open && dialog.current?.open) {
      dialog.current.close();
    }
  }, [open]);

  const [verdict, setVerdict] = useState<Verdict>('comment');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const general = useDraftStore((state) => state.general);
  const setGeneral = useDraftStore((state) => state.setGeneral);
  const comments = useDraftStore((state) => state.comments);
  const replies = useDraftStore((state) => state.replies);
  const resolved = useDraftStore((state) => state.resolved);
  const deletions = useDraftStore((state) => state.deletions);

  const typing = useDraftStore((state) => state.typing.length > 0);

  const send = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const { unanchored } = await api.submit(buildSubmit(useDraftStore.getState(), verdict));
      onSubmitted(unanchored);
    } catch (cause) {
      // The server rejects a second submission with 409, because re-applying
      // drafts twice would duplicate the reviewer's threads. If we get here,
      // the review already landed once — that is a success from this page's
      // point of view, not a failure to report. A retry after 409 cannot
      // recover which comments (if any) were unanchored the first time, but
      // that response is long gone by now regardless.
      if (cause instanceof ApiError && cause.status === 409) {
        onSubmitted([]);
        return;
      }
      setError(cause instanceof Error ? cause.message : 'submission failed');
    } finally {
      setSending(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className={styles.drawer}
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.panel}>
        <header className={styles.header}>
          <div>
            <h2 id={`${id}-title`} className={styles.title}>
              Submit review
            </h2>
            <p className={styles.pending}>
              {describeDrafts(
                Object.keys(comments).length,
                Object.keys(replies).length,
                Object.keys(resolved).length,
                Object.keys(deletions).length,
              )}
            </p>
          </div>
          <Button variant="quiet" square aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </Button>
        </header>

        <div className={styles.body}>
          <TextArea
            ref={overall}
            rows={5}
            value={general}
            placeholder="Overall comment (optional)"
            onChange={(event) => setGeneral(event.target.value)}
          />

          <fieldset className={styles.verdicts}>
            <legend className={styles.legend}>Verdict</legend>
            {VERDICTS.map((option) => (
              <label key={option.value} className={styles.verdict}>
                <input
                  type="radio"
                  name="verdict"
                  value={option.value}
                  checked={verdict === option.value}
                  onChange={() => setVerdict(option.value)}
                  aria-labelledby={`${id}-${option.value}`}
                  aria-describedby={`${id}-${option.value}-hint`}
                />
                <span>
                  <span id={`${id}-${option.value}`} className={styles.choice}>
                    {option.label}
                  </span>
                  <span id={`${id}-${option.value}-hint`} className={styles.hint}>
                    {option.hint}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        </div>

        <footer className={styles.footer}>
          {typing ? (
            <Notice tone="warning">
              A comment is still being written. Add it first, or it will not be sent.
            </Notice>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          <Button
            variant="primary"
            className={styles.submit}
            disabled={sending}
            aria-busy={sending}
            onClick={() => void send()}
          >
            Submit review
          </Button>
        </footer>
      </div>
    </dialog>
  );
}

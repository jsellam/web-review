import { useState } from 'react';
import { CommentComposer } from '../CommentComposer/CommentComposer.js';
import { MessageBody } from '../MessageBody/MessageBody.js';
import { Button } from '../ui/Button.js';
import { Icon } from '../ui/Icon.js';
import { Tag } from '../ui/Tag.js';
import { deletionKey, useDraftStore } from '../../state/draft.js';
import type { Thread } from '../../../../src/shared/types.js';
import styles from './CommentThread.module.css';

interface Props {
  thread: Thread;
}

export function CommentThread({ thread }: Props) {
  const [replying, setReplying] = useState(false);
  const stagedReply = useDraftStore((state) => state.replies[thread.id]);
  const stagedResolve = useDraftStore((state) => state.resolved[thread.id]);
  const deletions = useDraftStore((state) => state.deletions);
  const setReply = useDraftStore((state) => state.setReply);
  const setResolved = useDraftStore((state) => state.setResolved);
  const setDeleted = useDraftStore((state) => state.setDeleted);
  const setThreadDeleted = useDraftStore((state) => state.setThreadDeleted);

  const resolved = stagedResolve ?? thread.status === 'resolved';
  const isDeleted = (index: number) => deletions[deletionKey(thread.id, index)] !== undefined;

  // Deleting every message deletes the thread: the server drops a thread it has
  // emptied, so say so up front rather than letting it vanish on submit.
  const wholeThread =
    thread.messages.length > 0 && thread.messages.every((_, index) => isDeleted(index));

  const tags = [
    thread.status === 'outdated' ? <Tag key="outdated" tone="mod">Outdated</Tag> : null,
    thread.status === 'resolved' ? <Tag key="resolved" tone="add">Resolved</Tag> : null,
    stagedResolve === true ? <Tag key="resolve" tone="accent">Will be resolved</Tag> : null,
    stagedResolve === false ? <Tag key="reopen" tone="accent">Will be reopened</Tag> : null,
    wholeThread ? <Tag key="delete" tone="del">Will be deleted</Tag> : null,
  ].filter(Boolean);

  return (
    <section className={styles.thread}>
      {tags.length > 0 ? <div className={styles.tags}>{tags}</div> : null}

      <ol className={styles.messages}>
        {thread.messages.map((message, index) => {
          const gone = isDeleted(index);
          const agent = message.author === 'agent';

          return (
            <li key={index} className={styles.message}>
              <span className={`${styles.avatar} ${agent ? styles.agent : ''}`}>
                <Icon name={agent ? 'agent' : 'user'} />
              </span>
              <div className={styles.said}>
                <span className={styles.author}>
                  {agent ? 'agent' : 'you'} · round {message.round}
                </span>
                <MessageBody className={gone ? styles.deleted : undefined}>
                  {message.body}
                </MessageBody>
              </div>
              <Button
                variant="quiet"
                square
                danger={!gone}
                className={styles.remove}
                aria-label={`${gone ? 'Restore' : 'Delete'} message ${index + 1}`}
                title={gone ? 'Keep this comment after all' : 'Delete this comment'}
                onClick={() => setDeleted(thread.id, index, !gone)}
              >
                <Icon name={gone ? 'undo' : 'trash'} />
              </Button>
            </li>
          );
        })}

        {stagedReply ? (
          <li className={styles.message}>
            <span className={styles.avatar}>
              <Icon name="user" />
            </span>
            <div className={styles.said}>
              <span className={styles.author}>Your reply (not sent yet)</span>
              <MessageBody>{stagedReply}</MessageBody>
            </div>
          </li>
        ) : null}
      </ol>

      {replying ? (
        <div className={styles.composer}>
          <CommentComposer
            initialValue={stagedReply ?? ''}
            submitLabel="Add reply"
            placeholder="Reply to this thread"
            onSubmit={(body) => {
              setReply(thread.id, body);
              setReplying(false);
            }}
            onCancel={() => setReplying(false)}
          />
        </div>
      ) : (
        <footer className={styles.actions}>
          {/*
            Replying to, or resolving, a thread that is on its way out would
            be sent to the server and then thrown away with the thread. Only
            the way back is offered while the whole thread is staged.
          */}
          {wholeThread ? null : (
            <>
              <Button onClick={() => setReplying(true)}>Reply</Button>
              <Button
                variant="quiet"
                onClick={() => setResolved(thread.id, !resolved, thread.status === 'resolved')}
              >
                {resolved ? 'Reopen' : 'Resolve'}
              </Button>
            </>
          )}
          <Button
            variant={wholeThread ? 'secondary' : 'quiet'}
            danger={!wholeThread}
            className={wholeThread ? undefined : styles.last}
            onClick={() => setThreadDeleted(thread.id, thread.messages.length, !wholeThread)}
          >
            {wholeThread ? 'Restore thread' : 'Delete thread'}
          </Button>
        </footer>
      )}
    </section>
  );
}

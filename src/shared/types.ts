export type Side = 'old' | 'new';
export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';
export type ThreadStatus = 'open' | 'resolved' | 'outdated';
export type Author = 'user' | 'agent';
export type Verdict = 'approve' | 'request_changes' | 'comment';
export type ResultStatus =
  | 'submitted' | 'pending' | 'no_changes' | 'aborted' | 'error';

/** One changed file. `path` is the new path, or the old path for deletions. */
export interface FileEntry {
  path: string;
  oldPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
}

/** Where a thread is pinned. `content` and `contextHash` let us find it again after edits. */
export interface Anchor {
  line: number;
  content: string;
  contextHash: string;
}

export interface Message {
  author: Author;
  round: number;
  body: string;
  at: string;
}

export interface Thread {
  id: string;
  file: string;
  side: Side;
  anchor: Anchor;
  status: ThreadStatus;
  messages: Message[];
}

export interface ReviewState {
  version: 1;
  round: number;
  threads: Thread[];
  /** Set once a round is approved: the review is over, and the next one starts afresh. */
  approved?: boolean;
}

/** An inline note the agent leaves before the review opens. */
export interface Annotation {
  file: string;
  line: number;
  side: Side;
  body: string;
}

export interface Reply {
  threadId: string;
  body: string;
}

/**
 * One message inside a thread, addressed by its position in `Thread.messages`.
 * Messages carry no id of their own, and adding one would rewrite every state
 * file on disk; an index is enough because a submission is always applied to
 * the very state that produced it, and replies only ever append.
 */
export interface MessageRef {
  threadId: string;
  index: number;
}

/** `.git/web-review/request.json`, written by the agent. All fields optional on disk. */
export interface ReviewRequest {
  summary: string;
  base: string;
  annotations: Annotation[];
  replies: Reply[];
}

export interface SessionPayload {
  round: number;
  base: string;
  baseLabel: string;
  summary: string;
  files: FileEntry[];
  threads: Thread[];
}

/** A line and its two neighbours, exactly as the reviewer had them on screen. */
export interface SeenLine {
  before: string;
  text: string;
  after: string;
}

export interface NewComment {
  file: string;
  side: Side;
  line: number;
  body: string;
  /**
   * What `line` said when it was commented on. The file can be edited while the
   * review is open, and the number alone would then point at another line.
   */
  seen?: SeenLine;
}

/**
 * What the browser POSTs. The client never computes anchors — it sends the line
 * it saw, and the server anchors it, because only the server knows what the
 * file says now.
 */
export interface SubmitPayload {
  verdict: Verdict;
  general: string;
  newComments: NewComment[];
  replies: Reply[];
  resolved: string[];
  reopened: string[];
  /**
   * Messages the reviewer deleted, agent-written ones included. A thread left
   * with no messages at all is dropped from the review entirely.
   */
  deletions: MessageRef[];
}

export interface CliResult {
  status: ResultStatus;
  verdict?: Verdict;
  round?: number;
  general?: string;
  threads?: Thread[];
  url?: string;
  message?: string;
  /** New comments that could not be anchored to a line and were dropped from `threads`. */
  unanchored?: NewComment[];
}

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { buildFileTree, visibleRows, type FileTreeNode } from './tree.js';
import { Icon } from '../ui/Icon.js';
import type { FileEntry, FileStatus } from '../../../../src/shared/types.js';
import styles from './FileTree.module.css';

/** The one-letter badge, VS Code's own letters — A, M, D, R. */
const LETTER: Record<FileStatus, string> = {
  added: 'a',
  modified: 'm',
  deleted: 'd',
  renamed: 'r',
};

interface Props {
  files: FileEntry[];
  commentCounts: Record<string, number>;
  onSelect(path: string): void;
}

export function FileTree({ files, commentCounts, onSelect }: Props) {
  const nodes = useMemo(() => buildFileTree(files, commentCounts), [files, commentCounts]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const rows = visibleRows(nodes, closed);
  // One stop in the tab order for the whole tree; the arrows move within it.
  const current = rows.some((row) => row.node.key === focused) ? focused : rows[0]?.node.key;

  const toggle = (key: string) =>
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(key)) after.add(key);
      return after;
    });

  const activate = (node: FileTreeNode) => {
    if (!node.isLeaf) return toggle(node.key);
    setSelected(node.key);
    onSelect(node.key);
  };

  const focusRow = (index: number) =>
    (list.current?.children[index] as HTMLElement | undefined)?.focus();

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const { node, level, parent } = rows[index]!;
    const open = !node.isLeaf && !closed.has(node.key);

    switch (event.key) {
      case 'ArrowDown': focusRow(index + 1); break;
      case 'ArrowUp': focusRow(index - 1); break;
      case 'Home': focusRow(0); break;
      case 'End': focusRow(rows.length - 1); break;
      case 'ArrowRight':
        if (open) focusRow(index + 1);
        else if (!node.isLeaf) toggle(node.key);
        break;
      case 'ArrowLeft':
        if (open) toggle(node.key);
        else if (level > 1) focusRow(rows.findIndex((row) => row.node.key === parent));
        break;
      case 'Enter':
      case ' ':
        activate(node);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div role="tree" aria-label="Changed files" className={styles.tree} ref={list}>
      {rows.map(({ node, level }, index) => {
        const tone = node.status ? styles[node.status] : '';
        return (
          <div
            key={node.key}
            role="treeitem"
            aria-level={level}
            aria-expanded={node.isLeaf ? undefined : !closed.has(node.key)}
            aria-selected={node.key === selected}
            tabIndex={node.key === current ? 0 : -1}
            className={styles.row}
            style={{ paddingLeft: 8 + (level - 1) * 12 }}
            onClick={() => activate(node)}
            onFocus={() => setFocused(node.key)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            <span className={styles.expander}>
              {node.isLeaf ? null : <Icon name="chevron" />}
            </span>

            <span
              className={`${styles.name} ${node.isLeaf ? tone : styles.folder}`}
              title={node.key}
            >
              {node.name}
            </span>

            {/*
              The count and the badge travel together, pinned to the right edge
              of the sidebar however far the names are scrolled. The badge is
              last, as VS Code has it — and on the right it costs nothing, where
              on the left it needed a column held empty on every directory.
            */}
            <span className={styles.pinned}>
              {node.count > 0 ? (
                <span
                  className={styles.count}
                  title={`${node.count} open comment${node.count === 1 ? '' : 's'}`}
                >
                  {node.count}
                </span>
              ) : null}

              {node.status ? (
                <span
                  className={`${styles.badge} ${tone}`}
                  title={node.status}
                  aria-label={node.status}
                  role="img"
                >
                  {LETTER[node.status]}
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

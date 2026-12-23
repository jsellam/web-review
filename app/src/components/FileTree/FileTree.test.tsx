import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FileTree } from './FileTree.js';
import type { FileEntry } from '../../../../src/shared/types.js';

const file = (path: string): FileEntry => ({
  path, oldPath: path, status: 'modified', additions: 1, deletions: 0, binary: false,
});

// Rows, top to bottom: src, src/deep, src/deep/b.ts, src/a.ts, top.ts
const files = [file('src/a.ts'), file('src/deep/b.ts'), file('top.ts')];

const setup = () => {
  const onSelect = vi.fn();
  render(<FileTree files={files} commentCounts={{}} onSelect={onSelect} />);
  return onSelect;
};
const row = (name: RegExp) => screen.getByRole('treeitem', { name });
const names = () => screen.getAllByRole('treeitem').map((item) => item.textContent);

describe('FileTree', () => {
  it('starts with every directory open', () => {
    setup();

    expect(names()).toEqual(['src', 'deep', 'b.tsm', 'a.tsm', 'top.tsm']);
    expect(row(/b\.ts/)).toHaveAttribute('aria-level', '3');
  });

  it('goes to a file on click, every time and not only the first', async () => {
    const onSelect = setup();

    await userEvent.click(row(/a\.ts/));
    await userEvent.click(row(/a\.ts/));

    expect(onSelect.mock.calls).toEqual([['src/a.ts'], ['src/a.ts']]);
    expect(row(/a\.ts/)).toHaveAttribute('aria-selected', 'true');
  });

  it('closes and reopens a directory on click, without going anywhere', async () => {
    const onSelect = setup();

    await userEvent.click(row(/^src$/));
    expect(names()).toEqual(['src', 'top.tsm']);
    expect(row(/^src$/)).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(row(/^src$/));
    expect(names()).toHaveLength(5);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is one tab stop, walked with the arrows', async () => {
    const onSelect = setup();

    await userEvent.tab();
    expect(row(/^src$/)).toHaveFocus();

    await userEvent.keyboard('{ArrowDown}{ArrowRight}');
    expect(row(/b\.ts/)).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('src/deep/b.ts');

    // Left goes up to the parent, then closes it.
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(row(/^deep$/)).toHaveFocus();
    expect(names()).toEqual(['src', 'deep', 'a.tsm', 'top.tsm']);

    await userEvent.keyboard('{End}');
    expect(row(/top\.ts/)).toHaveFocus();

    await userEvent.tab();
    expect(document.body).toHaveFocus();
  });
});

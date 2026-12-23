import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SubmitDrawer } from './SubmitDrawer.js';
import type { ReviewApi } from '../../api/client.js';

const api = {} as ReviewApi;

const setup = (open = true) => {
  const onClose = vi.fn();
  const drawer = (isOpen: boolean) => (
    <SubmitDrawer api={api} open={isOpen} onClose={onClose} onSubmitted={vi.fn()} />
  );
  const { rerender } = render(drawer(open));
  return { onClose, setOpen: (next: boolean) => rerender(drawer(next)) };
};

describe('SubmitDrawer as a dialog', () => {
  it('is out of reach until opened, then focuses the overall comment', () => {
    const { setOpen } = setup(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    setOpen(true);
    expect(screen.getByRole('dialog', { name: 'Submit review' })).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveFocus();

    setOpen(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes from its button and from the backdrop, but not from a press inside', async () => {
    const { onClose } = setup();

    fireEvent.mouseDown(screen.getByRole('heading', { name: 'Submit review' }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('tells the parent when the browser closes it, as Escape does', () => {
    const { onClose } = setup();

    fireEvent(screen.getByRole('dialog'), new Event('close'));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

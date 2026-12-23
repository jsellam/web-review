import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDraftStore } from './draft.js';
import { persistDrafts } from './persist.js';

let stop = () => {};

/** What a reload does: the page's memory goes, the storage stays. */
function reload(token: string): void {
  stop();
  useDraftStore.getState().reset();
  stop = persistDrafts(token);
}

beforeEach(() => {
  localStorage.clear();
  stop = persistDrafts('one');
});

afterEach(() => stop());

describe('persistDrafts', () => {
  it('brings the whole unsent review back after a reload', () => {
    const store = useDraftStore.getState();
    store.setComment('a.ts', 'new', 3, 'rename this');
    store.setReply('t1', 'agreed');
    store.setGeneral('Two things.');
    store.setViewed('b.ts', true);

    reload('one');

    expect(useDraftStore.getState()).toMatchObject({
      comments: { 'a.ts:new:3': { body: 'rename this' } },
      replies: { t1: 'agreed' },
      general: 'Two things.',
      viewed: { 'b.ts': true },
    });
  });

  it('leaves nothing behind once the review is submitted', () => {
    useDraftStore.getState().setGeneral('done');
    useDraftStore.getState().reset();

    expect(localStorage).toHaveLength(0);
  });

  it('never carries a draft into another review, and clears it out', () => {
    useDraftStore.getState().setGeneral('about round one');

    reload('two');

    expect(useDraftStore.getState().general).toBe('');
    expect(localStorage).toHaveLength(0);
  });

  it('starts empty rather than failing on an entry it cannot read', () => {
    localStorage.setItem('web-review:draft:one', '{"general":4,"comments":null');
    reload('one');
    expect(useDraftStore.getState().general).toBe('');

    localStorage.setItem('web-review:draft:one', '{"general":4,"comments":null}');
    reload('one');
    expect(useDraftStore.getState()).toMatchObject({ general: '', comments: {} });
  });

  it('still works, unsaved, when the browser refuses storage', () => {
    stop();
    const refused = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    try {
      stop = persistDrafts('one');
      useDraftStore.getState().setGeneral('typed anyway');
      expect(useDraftStore.getState().general).toBe('typed anyway');
    } finally {
      refused.mockRestore();
    }
  });
});

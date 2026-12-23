import { DRAFT_FIELDS, EMPTY, useDraftStore, type DraftFields } from './draft.js';

const PREFIX = 'web-review:draft:';

/**
 * Keep the unsent review in localStorage, so a reload or a closed tab does not
 * throw away everything the reviewer wrote. Keyed by the review's token: a
 * draft refers to one round's threads and lines and means nothing in another.
 *
 * Submitting resets the store, which removes the entry. Returns a function that
 * stops saving.
 */
export function persistDrafts(token: string): () => void {
  const key = PREFIX + token;

  try {
    const storage = window.localStorage;
    // Ports are reused, so an entry left by a review that was never submitted
    // can surface on this origin. Its server is gone, and its token with it.
    for (const other of Object.keys(storage)) {
      if (other.startsWith(PREFIX) && other !== key) storage.removeItem(other);
    }
    useDraftStore.setState(parse(storage.getItem(key)));
  } catch {
    // Storage can be refused altogether — merely reading `localStorage` then
    // throws. Drafts live as long as the page does, and the page still opens.
  }

  return useDraftStore.subscribe((state) => {
    try {
      const fields = Object.fromEntries(DRAFT_FIELDS.map((field) => [field, state[field]]));
      const saved = JSON.stringify(fields);
      if (saved === JSON.stringify(EMPTY)) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, saved);
    } catch {
      // Refused or full: see above.
    }
  });
}

/** Whatever was saved, limited to fields of the right shape. */
function parse(raw: string | null): Partial<DraftFields> {
  if (raw === null) return {};
  const saved = JSON.parse(raw) as Record<string, unknown> | null;
  return Object.fromEntries(
    DRAFT_FIELDS.filter(
      (field) => saved?.[field] !== null && typeof saved?.[field] === typeof EMPTY[field],
    ).map((field) => [field, saved![field]]),
  );
}

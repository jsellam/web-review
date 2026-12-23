import { describe, expect, it } from 'vitest';
import { seenLine } from './seenLine.js';

describe('seenLine', () => {
  it('returns the line and its neighbours', () => {
    expect(seenLine('a\nb\nc\n', 2)).toEqual({ before: 'a', text: 'b', after: 'c' });
  });

  it('uses an empty neighbour at either end of the file', () => {
    expect(seenLine('only\n', 1)).toEqual({ before: '', text: 'only', after: '' });
  });

  it('returns undefined for a line that is not there', () => {
    expect(seenLine('a', 9)).toBeUndefined();
  });
});

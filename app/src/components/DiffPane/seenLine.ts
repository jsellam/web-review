import type { SeenLine } from '../../../../src/shared/types.js';

/**
 * The text of a 1-based line and its two neighbours, as displayed. Sent along
 * with a comment so the server can find the line again if the file was edited
 * after this page loaded it.
 */
export function seenLine(content: string, line: number): SeenLine | undefined {
  const lines = content.split('\n');
  const text = lines[line - 1];
  if (text === undefined) return undefined;
  return { before: lines[line - 2] ?? '', text, after: lines[line] ?? '' };
}

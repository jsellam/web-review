import { createHash } from 'node:crypto';
import type { Anchor } from '../../shared/types.js';

/** How far from the recorded line we still call a match a simple shift. */
export const SEARCH_WINDOW = 25;

export type RelocationStatus = 'unchanged' | 'moved' | 'outdated';

export interface Relocation {
  line: number | null;
  status: RelocationStatus;
}

export function splitLines(content: string): string[] {
  if (content.length === 0) return [];
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * A fingerprint of the anchored line plus its two neighbours, indentation
 * ignored. Used to tell duplicate lines apart, never to match on its own.
 */
export function contextHash(lines: string[], index: number): string {
  const window = [lines[index - 1] ?? '', lines[index] ?? '', lines[index + 1] ?? ''];
  const normalised = window.map((line) => line.trim()).join('\n');
  return createHash('sha1').update(normalised).digest('hex').slice(0, 12);
}

/** `line` is 1-based, matching every line number the UI and git speak. */
export function makeAnchor(lines: string[], line: number): Anchor {
  const content = lines[line - 1];
  if (content === undefined) {
    throw new Error(`web-review: line ${line} is out of range (${lines.length} lines)`);
  }
  return { line, content, contextHash: contextHash(lines, line - 1) };
}

/**
 * Find an anchored line again in the file's current contents.
 *
 * Lines whose neighbours match too are considered first, wherever they are: a
 * line like `return null;` is repeated all over a file, so the same text at the
 * same number (or a few lines away) is weak evidence next to the same text
 * between the same two neighbours. Only when no candidate keeps its
 * neighbours — the code around the line was edited — does position decide.
 */
export function relocate(anchor: Anchor, lines: string[]): Relocation {
  const matches: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] === anchor.content) matches.push(i + 1);
  }

  const byContext = matches.filter((line) => contextHash(lines, line - 1) === anchor.contextHash);
  const line = closest(byContext, anchor.line) ?? closest(matches, anchor.line);

  if (line === null) return { line: null, status: 'outdated' };
  return { line, status: line === anchor.line ? 'unchanged' : 'moved' };
}

/** The candidate within the search window, or failing that the only one there is. */
function closest(candidates: number[], target: number): number | null {
  return (
    nearest(candidates, target, SEARCH_WINDOW) ??
    (candidates.length === 1 ? candidates[0]! : null)
  );
}

/**
 * The candidate closest to `target`, if any lies within `window` lines of it.
 * On a tie, the later candidate wins (`<=`, not `<`) — arbitrarily. Distance
 * alone cannot tell two equidistant candidates apart, and no distance-only
 * rule is more "correct" than another; this just needs to pick one consistently.
 */
function nearest(candidates: number[], target: number, window: number): number | null {
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const distance = Math.abs(candidate - target);
    if (distance <= window && distance <= bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

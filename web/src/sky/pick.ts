import { angleOfPixels, type Camera } from './camera.ts';
import { FLAG_BRIGHT, type Papers, type Stars } from './data.ts';
import type { Vec3 } from './vec.ts';

const PICK_PIXELS = 16;
/** Matches the layout, which leaves larger papers out of the collaboration strength. */
const MOST_AUTHORS_FOR_STRENGTH = 50;

/** The nearest star to a screen position, or null when none is within reach. */
export function starAt(
  stars: Stars,
  camera: Camera,
  x: number,
  y: number,
  isVisible: (star: number, isBright: boolean) => boolean,
): number | null {
  const target = camera.directionAt(x, y);
  const reach = angleOfPixels(camera, target, PICK_PIXELS);
  const { position, flags, count } = stars;
  let best: number | null = null;
  // Squared straight-line distance: exact for small angles, and cheap to compare.
  let bestDistance = (2 * Math.sin(reach / 2)) ** 2;
  for (let i = 0; i < count; i++) {
    const dx = position[3 * i] - target[0];
    const dy = position[3 * i + 1] - target[1];
    const dz = position[3 * i + 2] - target[2];
    const distance = dx * dx + dy * dy + dz * dz;
    if (distance < bestDistance && isVisible(i, (flags[i] & FLAG_BRIGHT) !== 0)) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}

export interface Collaborator {
  star: number;
  /** Sum over shared papers of 1 / (authors - 1). */
  strength: number;
  papers: number;
}

/** The strongest collaborators of a star, among the papers whose edition is marked in `editionMatches`. */
export function strongestCollaborators(
  papers: Papers,
  editionMatches: Uint8Array,
  star: number,
  limit: number,
): Collaborator[] {
  const { start, authors, edition } = papers;
  const found = new Map<number, Collaborator>();
  for (let p = 0; p < papers.count; p++) {
    const from = start[p];
    const to = start[p + 1];
    const size = to - from;
    if (size < 2 || size > MOST_AUTHORS_FOR_STRENGTH || !editionMatches[edition[p]]) continue;
    // Authors are in ascending order.
    if (authors[from] > star || authors[to - 1] < star) continue;
    if (!authors.subarray(from, to).includes(star)) continue;
    for (let i = from; i < to; i++) {
      const other = authors[i];
      if (other === star) continue;
      const entry = found.get(other) ?? { star: other, strength: 0, papers: 0 };
      entry.strength += 1 / (size - 1);
      entry.papers++;
      found.set(other, entry);
    }
  }
  return [...found.values()]
    .sort((a, b) => b.strength - a.strength || a.star - b.star)
    .slice(0, limit);
}

/** The sky direction of a star. */
export function directionOf(stars: Stars, star: number): Vec3 {
  const { position } = stars;
  return [position[3 * star], position[3 * star + 1], position[3 * star + 2]];
}

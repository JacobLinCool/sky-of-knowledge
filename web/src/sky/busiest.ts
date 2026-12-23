import { directionOf } from './pick.ts';
import type { Stars } from './data.ts';
import { dot, normalise, type Vec3 } from './vec.ts';

/**
 * The middle of the place where most of the `chosen` stars are within `degrees`. The usual value is about
 * half the height of the usual view. A star that is listed twice counts twice. Long lists are thinned out
 * evenly to about `mostStars` stars, so the answer is close to the best place, not exact. The time grows with the
 * square of that number.
 */
export function busiestDirection(
  stars: Stars,
  chosen: ArrayLike<number>,
  degrees = 25,
  mostStars = 2000,
): Vec3 | null {
  const nearby = Math.cos((degrees * Math.PI) / 180);
  const every = Math.max(1, chosen.length / mostStars);
  const sample: Vec3[] = [];
  for (let i = 0; i < chosen.length; i += every) {
    sample.push(directionOf(stars, chosen[Math.floor(i)]));
  }
  let best: Vec3 | null = null;
  let most = 0;
  for (const centre of sample) {
    let near = 0;
    for (const other of sample) if (dot(centre, other) > nearby) near++;
    if (near > most) [best, most] = [centre, near];
  }
  if (!best) return null;
  // The best star can be at the edge of the crowd, so move on to the middle of its neighbours.
  const middle: [number, number, number] = [0, 0, 0];
  for (const star of sample) {
    if (dot(best, star) > nearby) star.forEach((value, axis) => (middle[axis] += value));
  }
  return normalise(middle);
}

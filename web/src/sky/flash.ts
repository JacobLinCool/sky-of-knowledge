import { upperBound } from './clock.ts';
import type { MatchingPapers } from './filter.ts';

export interface FlashTiming {
  /** Playback seconds from dark to the brightest moment, and from there back to dark. */
  rise: number;
  decay: number;
  /** Peak strength, 0 to 1. */
  strength: number;
}

export const USUAL_FLASH: FlashTiming = { rise: 0.1, decay: 0.8, strength: 1 };
/** Slower and fainter, for visitors who prefer less motion. */
export const CALM_FLASH: FlashTiming = { rise: 0.6, decay: 1.6, strength: 0.55 };

/** What is left of the strength while the sky rushes past. */
export const STRENGTH_IN_RUSH = 0.3;

/**
 * Makes the flashes fainter while the sky rushes past. Otherwise so many lit stars would pass a point of the
 * screen in a second that the point itself would flash, more often than is safe for everybody. The other stars
 * become a little fainter too, in core.vert.
 */
export function fadeInRush(timing: FlashTiming, rush: number): FlashTiming {
  return { ...timing, strength: timing.strength * (1 - (1 - STRENGTH_IN_RUSH) * rush) };
}

export interface EventSlice {
  first: number;
  count: number;
}

/**
 * The events that are lit now. `positions` are the playback positions of the matching papers, in
 * ascending order.
 */
export function activeSlice(
  matching: MatchingPapers,
  positions: Float64Array,
  now: number,
  secondsPerYear: number,
  timing: FlashTiming,
): EventSlice {
  const firstPaper = upperBound(positions, now - timing.decay / secondsPerYear);
  const endPaper = upperBound(positions, now + timing.rise / secondsPerYear);
  const first = matching.eventStart[firstPaper];
  return { first, count: matching.eventStart[endPaper] - first };
}

import type { Clock } from '../sky/clock.ts';
import { SOFTENING_DAYS } from '../sky/codec.ts';
import type { Editions, Venue } from '../sky/data.ts';

/** One conference in one year, with its Findings, industry and other volumes. */
export interface Conference {
  name: string;
  city: string;
  /** First and last day of the event, in days since 1960-01-01. */
  start: number;
  end: number;
  /** False when only the month or the year is known. `start` and `end` then cover all of it. */
  dated: boolean;
  papers: number;
  field: number;
  /** Indices into the edition list. */
  editions: number[];
}

/** A conference name on the screen, between two playback positions. */
export interface Caption {
  conference: Conference;
  /** The line it stays on, from 0. */
  lane: number;
  from: number;
  to: number;
}

export const MAX_LANES = 3;
const SHORTEST_SECONDS = 1.5;
/** A name can come this long before the first paper. */
const EARLY_SECONDS = 0.6;
/** Dark time between two captions on one line, so that a change is noticed. */
const GAP_SECONDS = 0.2;
/** A jump lands about one second outside the days of the conference. Its name is there from then on. */
const ARRIVAL_SECONDS = 1.5;
const READING_SECONDS = 2;

/** `EMNLP 2024 Findings` belongs to `EMNLP 2024`. */
const PART = / (Findings|Industry|Shared Task|Demos|Workshops|Companion|Student Papers)$/;

/** The conferences whose papers match the filter, by first day. `matches` has one value per edition. */
export function listConferences(editions: Editions, venues: Venue[], matches: ArrayLike<number>): Conference[] {
  const byName = new Map<string, Conference>();
  editions.name.forEach((fullName, e) => {
    if (!matches[e]) return;
    const name = fullName.replace(PART, '');
    const found = byName.get(name);
    if (found) {
      found.start = Math.min(found.start, editions.start[e]);
      found.end = Math.max(found.end, editions.end[e]);
      found.papers += editions.papers[e];
      found.editions.push(e);
    } else {
      byName.set(name, {
        name,
        city: editions.city[e],
        start: editions.start[e],
        end: editions.end[e],
        dated: editions.dated[e] === 1,
        papers: editions.papers[e],
        field: venues[editions.venues[e][0]].field,
        editions: [e],
      });
    }
  });
  return [...byName.values()].sort((a, b) => a.start - b.start || b.papers - a.papers);
}

/** All papers of a conference lie between these two playback positions. */
export function spanOf({ start, end }: Conference, clock: Clock): [first: number, last: number] {
  return [clock.positionOf(start - SOFTENING_DAYS), clock.positionOf(end + 1 + SOFTENING_DAYS)];
}

/**
 * When each conference name is on the screen, and on which line. A name stays while its papers flash, and
 * long enough to be read. Large conferences choose first. Where the room is short, a name can begin a little
 * before its papers, or miss some of them. If that is not enough, it is left out.
 */
export function scheduleCaptions(conferences: Conference[], clock: Clock, secondsPerYear: number): Caption[] {
  const [shortest, gap, early] = [SHORTEST_SECONDS, GAP_SECONDS, EARLY_SECONDS].map((s) => s / secondsPerYear);
  const captions: Caption[] = [];
  /** The free parts of each line, from one playback position to another. */
  const lanes = Array.from({ length: MAX_LANES }, (): [start: number, end: number][] => [[-Infinity, Infinity]]);
  const largestFirst = conferences.filter((c) => c.dated).sort((a, b) => b.papers - a.papers || a.start - b.start);
  for (const conference of largestFirst) {
    const [first, last] = spanOf(conference, clock);
    let best: (Caption & { part: number }) | null = null;
    let leastLoss = Infinity;
    for (const [lane, parts] of lanes.entries()) {
      for (const [part, [start, end]] of parts.entries()) {
        const from = Math.min(Math.max(first, start), end - shortest);
        if (from < start || from < first - early || from >= last) continue;
        const to = Math.min(Math.max(last, from + shortest), end);
        const loss = Math.abs(from - first) + Math.max(0, last - to);
        if (loss < leastLoss) [best, leastLoss] = [{ conference, lane, from, to, part }, loss];
      }
    }
    if (!best) continue;
    const { lane, from, to, part } = best;
    captions.push({ conference, lane, from, to });
    const [start, end] = lanes[lane][part];
    lanes[lane].splice(part, 1, [start, from - gap], [to + gap, end]);
  }
  return captions.sort((a, b) => a.from - b.from || a.lane - b.lane);
}

/**
 * The name of a conference that somebody went to. It is there from the arrival until the last paper, even if the
 * conference is small, not yet lit, or has only a part of that time in the usual `captions`.
 */
export function captionOfGoal(
  goal: Conference,
  captions: Caption[],
  clock: Clock,
  secondsPerYear: number,
  backwards: boolean,
): Caption {
  const planned = captions.find(({ conference }) => conference.name === goal.name);
  const [start, end] = spanOf(goal, clock);
  const first = Math.min(start, planned?.from ?? start);
  const last = Math.max(end, planned?.to ?? end);
  const [arrival, reading] = [ARRIVAL_SECONDS, READING_SECONDS].map((s) => s / secondsPerYear);
  return {
    conference: goal,
    // The last line usually holds the smallest conference, so that one gives way.
    lane: planned?.lane ?? MAX_LANES - 1,
    from: backwards ? Math.min(first, last - reading) : first - arrival,
    to: backwards ? last + arrival : Math.max(last, first + reading),
  };
}

import { busiestDirection } from '../sky/busiest.ts';
import { upperBound } from '../sky/clock.ts';
import { firstPapers, FLAG_BRIGHT, type SkyData } from '../sky/data.ts';
import { EVENT_STAR_MASK } from '../sky/filter.ts';
import { directionOf } from '../sky/pick.ts';
import type { Sky } from '../sky/sky.ts';
import type { Vec3 } from '../sky/vec.ts';
import type { Conference } from './conferences.ts';

/** The view is checked for about this many people of a conference. */
const PEOPLE_TO_CHECK = 100;
/** For an arrow, the place is looked for among about this many people, so that no frame has to wait for it. */
const PEOPLE_FOR_ARROW = 300;
/** The people count as outside the view below the first share, and as inside again above the second. */
const FEW_INSIDE = 0.1;
const ENOUGH_INSIDE = 0.15;
/** Ways are given in steps, so that the page does not have to turn an arrow in every frame. */
const WAY_STEP = 15;

interface Place {
  /** Null if the conference has no visible authors. */
  middle: Vec3 | null;
  /** Some of the visible authors. */
  people: Vec3[];
  isOutside: boolean;
}

/** Finds where in the sky most of the visible authors are. */
export class Places {
  private readonly firstPaper: number[];
  private readonly known = new WeakMap<Conference, Place>();

  constructor(
    private readonly sky: Sky,
    private readonly data: SkyData,
  ) {
    this.firstPaper = firstPapers(data.editions);
  }

  /** Looks closely, which can take as long as a frame. From then on, the arrow points to the same place. */
  of(conference: Conference): Vec3 | null {
    const place = this.find(conference);
    place.middle = busiestDirection(this.data.stars, this.authorsOf(conference));
    return place.middle;
  }

  /** The place for all papers between two playback positions. */
  between(from: number, to: number): Vec3 | null {
    const { clock, matching } = this.sky;
    const { moment, eventStart, events } = matching!;
    const eventAt = (position: number) => eventStart[upperBound(moment, clock!.dayAt(position))];
    const authors = Array.from(events.subarray(eventAt(from), eventAt(to)), (event) => event & EVENT_STAR_MASK);
    return busiestDirection(this.data.stars, authors.filter(this.isBright));
  }

  /**
   * Which way to turn the camera to see the people of a conference: degrees on the screen, clockwise from the
   * right. Null when enough of them are inside the view.
   */
  wayTo(conference: Conference): number | null {
    const { camera } = this.sky;
    const place = this.find(conference);
    if (!place.middle) return null;
    const inside = place.people.filter((person) => camera.shows(person)).length / place.people.length;
    // Between the two limits nothing changes, so that a name does not flicker while the camera moves.
    if (inside < FEW_INSIDE) place.isOutside = true;
    else if (inside > ENOUGH_INSIDE) place.isOutside = false;
    return place.isOutside ? WAY_STEP * Math.round(camera.angleTo(place.middle) / WAY_STEP) : null;
  }

  private find(conference: Conference): Place {
    const known = this.known.get(conference);
    if (known) return known;
    const { stars } = this.data;
    const authors = this.authorsOf(conference);
    const every = Math.ceil(authors.length / PEOPLE_TO_CHECK);
    const place = {
      middle: busiestDirection(stars, authors, undefined, PEOPLE_FOR_ARROW),
      people: authors.filter((_, i) => i % every === 0).map((star) => directionOf(stars, star)),
      isOutside: false,
    };
    this.known.set(conference, place);
    return place;
  }

  /** The visible authors, once for each of their papers. */
  private authorsOf({ editions }: Conference): number[] {
    const { papers } = this.data;
    return editions.flatMap((e) => {
      const first = papers.start[this.firstPaper[e]];
      const end = papers.start[this.firstPaper[e + 1]];
      return Array.from(papers.authors.subarray(first, end)).filter(this.isBright);
    });
  }

  private readonly isBright = (star: number): boolean => (this.data.stars.flags[star] & FLAG_BRIGHT) !== 0;
}

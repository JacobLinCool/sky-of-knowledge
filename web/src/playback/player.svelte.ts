import { dayFromDate, yearOfDay, type Clock } from '../sky/clock.ts';
import { SOFTENING_DAYS } from '../sky/codec.ts';
import { firstPapers, FLAG_BRIGHT, type SkyData } from '../sky/data.ts';
import { USUAL_FLASH } from '../sky/flash.ts';
import type { Sky } from '../sky/sky.ts';
import { listConferences, scheduleCaptions, spanOf, type Conference } from './conferences.ts';

/** Seconds of playback per calendar year. */
export const SPEEDS = [10, 20, 40, 80];
const USUAL_SPEED = 20;
/** Earlier years have few papers in the data, but can be reached by hand. */
export const FIRST_USUAL_YEAR = 2000;
/** Playback opens with the first conference that has this many papers, because little happens before it. */
const LARGE_CONFERENCE = 150;
/** Playing arrives this long before the first flash of a conference. */
const DARK_SECONDS = 0.3;
/** For this long after going to a conference, "previous" leaves it. Later it starts the conference again. */
const NEW_SECONDS = 1.5;
/** A conference that somebody went to stays the current one for this long after its last paper. */
const STAY_SECONDS = 2;
/** The brightest moment of a conference is looked for among about this many of its papers. */
const MOMENTS_TO_TRY = 150;

/** A conference that somebody went to, and the date where that put the sky. */
interface Visit {
  conference: Conference;
  day: number;
}

/** What the page shows and changes about playback. The sky does the work. */
export class Player {
  /** Days since 1960-01-01. */
  day = $state(0);
  playing = $state(false);
  backwards = $state(false);
  speed = $state(USUAL_SPEED);
  /** The camera turns by itself towards the next busy place. */
  following = $state(true);
  clock = $state.raw<Clock>(null!);
  conferences = $state.raw<Conference[]>([]);

  private held = $state(false);
  /** Playing, but the clock stands still until `release` is called. */
  readonly waiting = $derived(this.playing && this.held);
  readonly position = $derived(this.clock.positionOf(this.day));
  readonly captions = $derived(scheduleCaptions(this.conferences, this.clock, this.speed));

  /** `neighbour` leaves out the few conferences without a real date. */
  private readonly dated = $derived(this.conferences.filter((c) => c.dated));
  private visit = $state.raw<Visit | null>(null);
  /** The conference that somebody went to, until playback has left it or the date was moved elsewhere. */
  readonly goal = $derived(this.visit?.conference ?? null);
  /** Playback stops at these borders, unless it began at or beyond them. */
  private readonly usualStart: number;
  private readonly usualEnd: number;
  private stopDay = 0;
  /**
   * For a page that opens still, on a day that somebody has not chosen: playing forward then begins where it
   * usually begins, and calls this. Forgotten as soon as playing begins or the date moves.
   */
  onFirstPlay: (() => void) | null = null;
  private readonly firstPaper: number[];

  constructor(
    private readonly sky: Sky,
    private readonly data: SkyData,
  ) {
    this.firstPaper = firstPapers(data.editions);
    this.refresh();
    const { firstDay, endDay } = this.clock;
    this.usualStart = Math.max(firstDay, dayFromDate(FIRST_USUAL_YEAR));
    this.usualEnd = Math.min(endDay, ...data.manifest.partialYears.map((year) => dayFromDate(year)));
    this.seek(this.opening);
  }

  /** Call after the paper filter has changed. */
  refresh(): void {
    this.clock = this.sky.clock!;
    this.conferences = listConferences(this.data.editions, this.data.manifest.venues, this.sky.matching!.editionMatches);
    const { visit } = this;
    const conference = this.conferences.find(({ name }) => name === visit?.conference.name);
    this.visit = visit && conference ? { ...visit, conference } : null;
  }

  /** The largest conference of the last year that is complete. */
  get largestOfLastYear(): Conference | undefined {
    const year = yearOfDay(this.usualEnd - 1);
    const ofYear = this.dated.filter(({ start }) => yearOfDay(start) === year);
    return ofYear.sort((a, b) => b.papers - a.papers)[0];
  }

  /** At the very end of the data, playing begins again at the other end of the usual years. */
  play(backwards = false): void {
    this.backwards = backwards;
    const onFirstPlay = backwards ? null : this.onFirstPlay;
    this.onFirstPlay = null;
    if (onFirstPlay || this.day === (backwards ? this.clock.firstDay : this.clock.endDay)) {
      this.seek(backwards ? this.usualEnd : this.opening);
    }
    onFirstPlay?.();
    this.stopDay = this.stopFor(this.day);
    this.playing = true;
    this.apply();
  }

  /** Stops the date. The stars that are lit stay lit, so that they can be looked at. */
  pause(): void {
    this.playing = false;
    this.apply();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play(this.backwards);
  }

  /**
   * Stops the clock until `release`, also if playing begins in the meantime: while the camera turns to a
   * conference, or while somebody drags the date along the track. `seek` and `goTo` still move the date.
   */
  hold(): void {
    this.held = true;
    this.apply();
  }

  release(): void {
    this.held = false;
    this.apply();
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.apply();
  }

  seek(day: number): void {
    this.day = Math.min(Math.max(day, this.clock.firstDay), this.clock.endDay);
    this.stopDay = this.stopFor(this.day);
    this.visit = null;
    this.onFirstPlay = null;
    this.sky.speed = this.signedSpeed;
    this.sky.day = this.day;
  }

  /**
   * While playing, moves to just before the first flash of the conference, so do not pause first: use `hold`
   * afterwards. While paused, moves to its brightest moment, where its stars stay lit.
   */
  goTo(conference: Conference): void {
    this.seek(this.playing ? this.entranceOf(conference) : this.brightestDayOf(conference));
    this.visit = { conference, day: this.day };
    // The way into a conference in January can begin in the year before.
    this.stopDay = this.stopFor(this.backwards ? conference.end : conference.start);
  }

  /**
   * The next conference by date, or the one before with `step` -1. The step against the direction of play
   * gives the current one first, unless somebody has only just gone there.
   */
  neighbour(step: 1 | -1): Conference | undefined {
    const { dated, position, backwards } = this;
    const visit = this.visit?.conference.dated ? this.visit : null;
    let current: number;
    if (visit) current = dated.indexOf(visit.conference);
    else if (backwards) current = dated.findLastIndex((c) => this.lastOf(c) < position) + 1;
    else current = dated.findLastIndex((c) => this.firstOf(c) <= position);
    const isOnward = step === (backwards ? -1 : 1);
    return dated[isOnward || (visit && this.isNew(visit)) ? current + step : current];
  }

  /** Call after each frame that the sky has drawn. */
  onFrame(): void {
    this.day = this.sky.day;
    if (this.visit && this.hasLeft(this.visit)) this.visit = null;
    const isUnderWay = this.backwards ? this.day > this.stopDay : this.day < this.stopDay;
    if (!this.playing || this.waiting || isUnderWay) return;
    this.day = this.sky.day = this.stopDay;
    this.pause();
    this.sky.settle();
  }

  private get signedSpeed(): number {
    return this.backwards ? -this.speed : this.speed;
  }

  /** The first possible moment of the first large conference of the usual years. Names from before are gone. */
  private get opening(): number {
    const { dated, usualStart } = this;
    const first = dated.find(({ start, papers }) => start >= usualStart && papers >= LARGE_CONFERENCE);
    return first ? Math.max(usualStart, first.start - SOFTENING_DAYS) : usualStart;
  }

  private hasLeft({ conference, day }: Visit): boolean {
    if (this.day === day) return false;
    const stay = STAY_SECONDS / this.speed;
    return this.position < this.firstOf(conference) - stay || this.position > this.lastOf(conference) + stay;
  }

  private isNew({ day }: Visit): boolean {
    if (!this.playing) return this.day === day;
    return Math.abs(this.position - this.clock.positionOf(day)) * this.speed < NEW_SECONDS;
  }

  private firstOf(conference: Conference): number {
    return spanOf(conference, this.clock)[0];
  }

  private lastOf(conference: Conference): number {
    return spanOf(conference, this.clock)[1];
  }

  private entranceOf(conference: Conference): number {
    // Backwards, a flash begins with its slow part.
    const dark = (DARK_SECONDS + (this.backwards ? USUAL_FLASH.decay : USUAL_FLASH.rise)) / this.speed;
    return this.clock.dayAt(this.backwards ? this.lastOf(conference) + dark : this.firstOf(conference) - dark);
  }

  /** The day on which the authors of a conference give the most light. */
  private brightestDayOf({ start, editions }: Conference): number {
    const { papers, stars } = this.data;
    const days: number[] = [];
    const seconds: number[] = [];
    const weights: number[] = [];
    for (const e of editions) {
      for (let p = this.firstPaper[e]; p < this.firstPaper[e + 1]; p++) {
        // Faint authors can be seen from close by only.
        let weight = 0.01;
        for (let i = papers.start[p]; i < papers.start[p + 1]; i++) {
          if (stars.flags[papers.authors[i]] & FLAG_BRIGHT) weight++;
        }
        days.push(papers.moment[p]);
        seconds.push(this.clock.positionOf(papers.moment[p]) * this.speed);
        weights.push(weight);
      }
    }

    let brightest = start;
    let most = 0;
    const every = Math.max(1, days.length / MOMENTS_TO_TRY);
    for (let i = 0; i < days.length; i += every) {
      const now = seconds[Math.floor(i)];
      let light = 0;
      for (let k = 0; k < seconds.length; k++) {
        const age = now - seconds[k];
        const fall = 1 - (age < 0 ? -age / USUAL_FLASH.rise : age / USUAL_FLASH.decay);
        if (fall > 0) light += weights[k] * fall * fall;
      }
      if (light > most) [brightest, most] = [days[Math.floor(i)], light];
    }
    return brightest;
  }

  private stopFor(day: number): number {
    const { usualStart, usualEnd, clock } = this;
    if (this.backwards) return day > usualStart ? usualStart : clock.firstDay;
    return day < usualEnd ? usualEnd : clock.endDay;
  }

  private apply(): void {
    this.sky.playing = this.playing && !this.waiting;
    // While the date stands still, a new speed would only change which stars are lit.
    if (this.sky.playing) this.sky.changeSpeed(this.signedSpeed);
  }
}

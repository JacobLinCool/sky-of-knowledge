import { Camera, SLOW_SPEED } from './camera.ts';
import { attachControls, type ControlEvents } from './controls.ts';
import { Clock, dayFromDate, easeSpeed, upperBound, yearOfDay } from './clock.ts';
import type { Publications, StarData } from './data.ts';
import {
  DEFAULT_PAPER_FILTER,
  matchPeople,
  PaperIndex,
  RunningCounts,
  type MatchingPapers,
  type PaperFilter,
  type PeopleFilter,
} from './filter.ts';
import { activeSlice, CALM_FLASH, fadeInRush, USUAL_FLASH, type EventSlice, type FlashTiming } from './flash.ts';
import type { Rgb } from './palette.ts';
import { directionOf, starAt, strongestCollaborators, type Collaborator } from './pick.ts';
import { Renderer, type Frame, type OverlapReport } from './renderer.ts';
import type { Vec3 } from './vec.ts';

const LINKED_COLLABORATORS = 40;
/** Highlighted stars are brighter, so in a large group fewer of them may pass a point of the screen. */
const SLOW_SPEED_WITH_GROUP = 2;
/** A longer pause, such as a hidden tab, must not make playback jump ahead. */
const LONGEST_STEP_SECONDS = 0.1;

interface Playback {
  publications: Publications;
  index: PaperIndex;
  matching: MatchingPapers;
  clock: Clock;
  /** Playback position of each matching paper. */
  positions: Float64Array;
  counts: RunningCounts;
}

/** The flashes fade although the date stands still, so they are older than the date says. */
interface Settling {
  /** The date on which it began. */
  day: number;
  /** By how much the flashes are older. */
  seconds: number;
  goesOn: boolean;
}

export interface SkyEvents extends ControlEvents {
  /** Before the camera and the date move by `seconds`. */
  beforeFrame?(seconds: number): void;
  /** After each frame that was drawn. */
  onFrame?(): void;
}

/**
 * The whole sky behind one object. The picture depends only on the date, the filters, the speed and the
 * camera, never on how they were reached. There are two exceptions: everything is fainter while the camera
 * moves fast, and `settle` lets the flashes fade.
 */
export class Sky {
  readonly camera = new Camera();
  readonly renderer: Renderer;

  playing = false;
  /** Upper limit for device pixels per CSS pixel. Lower it on slow devices. */
  maxPixelRatio: number;

  private playback: Playback | null = null;
  private currentDay = 0;
  private currentSpeed = 20;
  private wantedSpeed = 20;
  private timing: FlashTiming = USUAL_FLASH;
  private paperFilter = DEFAULT_PAPER_FILTER;
  private needsDraw = true;
  private settling: Settling | null = null;
  private animation = 0;
  private lastFrameTime = 0;
  private readonly detachControls: () => void;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly data: StarData,
    private readonly events: SkyEvents = {},
  ) {
    this.maxPixelRatio = matchMedia('(pointer: coarse)').matches ? 2 : Infinity;
    this.renderer = new Renderer(canvas, data, () => (this.needsDraw = true));
    // Until the papers arrive, show every star as bright as all of its papers make it.
    this.renderer.setCounts(data.stars.papers, data.stars.papers);
    this.detachControls = attachControls(canvas, this.camera, events);
    this.fitToWindow();
  }

  /** Call once, when the papers have arrived. */
  setPublications(publications: Publications, day?: number): void {
    const index = new PaperIndex(publications, this.data.manifest.venues);
    const { start, end } = publications.editions;
    const firstYear = yearOfDay(Math.min(...start));
    const lastYear = yearOfDay(Math.max(...end));
    this.currentDay = day ?? dayFromDate(lastYear + 1);
    this.playback = this.createPlayback(publications, index, firstYear, lastYear);
  }

  /** The current date in days since 1960-01-01. Use dateFromDay to show it. */
  get day(): number {
    return this.currentDay;
  }

  set day(day: number) {
    this.settling = null;
    this.moveTo(day);
  }

  /** Seconds of playback per calendar year. Negative values play backwards. */
  get speed(): number {
    return this.currentSpeed;
  }

  set speed(speed: number) {
    this.currentSpeed = this.wantedSpeed = speed;
    this.needsDraw = true;
  }

  /**
   * Changes the speed while playing. Flashes are timed in seconds, so a sudden change would put out many of
   * them or light up old ones again. The direction changes at once, which does not have this effect.
   */
  changeSpeed(speed: number): void {
    this.currentSpeed = Math.sign(speed) * Math.abs(this.currentSpeed);
    this.wantedSpeed = speed;
  }

  get clock(): Clock | null {
    return this.playback?.clock ?? null;
  }

  /** The papers that pass the current filter, sorted by date. */
  get matching(): MatchingPapers | null {
    return this.playback?.matching ?? null;
  }

  set calm(calm: boolean) {
    this.timing = calm ? CALM_FLASH : USUAL_FLASH;
    this.needsDraw = true;
  }

  /** Changes which papers flash and count. The date stays the same; the clock is built again. */
  setPaperFilter(filter: PaperFilter): void {
    this.paperFilter = filter;
    if (!this.playback) return;
    const { publications, index, clock } = this.playback;
    this.playback = this.createPlayback(publications, index, clock.firstYear, clock.lastYear);
  }

  /** Changes who is highlighted and who is dimmed. */
  setPeopleFilter(filter: PeopleFilter): void {
    this.renderer.setStance(matchPeople(this.data.stars, filter));
    this.camera.slowSpeed = filter.groups.length > 0 ? SLOW_SPEED_WITH_GROUP : SLOW_SPEED;
    this.needsDraw = true;
  }

  /** Colours the resting stars by a palette index, for example by country. */
  setStarColours(index: Uint8Array, palette: readonly Rgb[], alsoFlashes: boolean): void {
    this.renderer.setStarColours(index, palette, alsoFlashes);
    this.needsDraw = true;
  }

  /** Selects a star and draws lines to its strongest collaborators, which are returned. */
  select(star: number | null): Collaborator[] {
    this.needsDraw = true;
    if (star === null) {
      this.renderer.setLinks(null);
      return [];
    }
    const collaborators = this.playback
      ? strongestCollaborators(
          this.playback.publications.papers,
          this.playback.matching.editionMatches,
          star,
          LINKED_COLLABORATORS,
        )
      : [];
    const strongest = collaborators[0]?.strength ?? 1;
    this.renderer.setLinks({
      selected: star,
      stars: Uint32Array.from(collaborators, (c) => c.star),
      strengths: Float32Array.from(collaborators, (c) => Math.sqrt(c.strength / strongest)),
    });
    return collaborators;
  }

  /** The nearest star that is visible within about 16 CSS pixels. */
  starAt(x: number, y: number): number | null {
    const faintIsVisible = this.renderer.faintVisibility(this.camera) > 0.25;
    return starAt(
      this.data.stars,
      this.camera,
      x,
      y,
      (star, isBright) => isBright || faintIsVisible || this.renderer.isAlwaysVisible(star),
    );
  }

  directionOf(star: number): Vec3 {
    return directionOf(this.data.stars, star);
  }

  /** Lets the lit flashes fade while the date stays. Without this, a sky that stops keeps them lit. */
  settle(): void {
    this.settling = { day: this.currentDay, seconds: this.settling?.seconds ?? 0, goesOn: true };
  }

  /** Runs the animation loop until stop is called. */
  start(): void {
    if (this.animation) return;
    this.lastFrameTime = performance.now();
    const step = (time: number) => {
      this.animation = requestAnimationFrame(step);
      const seconds = Math.min(LONGEST_STEP_SECONDS, Math.max(0, (time - this.lastFrameTime) / 1000));
      this.lastFrameTime = time;
      this.advance(seconds);
    };
    this.animation = requestAnimationFrame(step);
  }

  stop(): void {
    cancelAnimationFrame(this.animation);
    this.animation = 0;
  }

  /** Moves the camera and the date by `seconds`, and draws if anything changed. */
  advance(seconds: number): void {
    this.fitToWindow();
    this.events.beforeFrame?.(seconds);
    const cameraMoved = this.camera.update(seconds);
    if (this.playing && this.playback) {
      this.playOn(seconds, this.playback.clock);
    } else if (this.settling?.goesOn && this.settling.seconds < this.timing.decay) {
      this.settling.seconds += seconds;
      this.needsDraw = true;
    }
    if (cameraMoved || this.needsDraw) this.draw();
  }

  /** Draws now, whether or not anything changed. */
  draw(): void {
    this.needsDraw = false;
    this.renderer.render(this.frame());
    this.events.onFrame?.();
  }

  /** For tests: how many stars light each pixel of the current view. */
  measureOverlap(): OverlapReport {
    return this.renderer.measureOverlap(this.frame());
  }

  /** The flashes that are lit at the current date. */
  activeSlice(): EventSlice {
    if (!this.playback) return { first: 0, count: 0 };
    const { matching, positions } = this.playback;
    const { first, count } = activeSlice(matching, positions, this.now, Math.abs(this.speed), this.timing);
    if (!this.settling) return { first, count };
    // The papers that playback has not reached yet must not begin to flash.
    const reached = Math.max(this.settling.day, this.currentDay);
    const end = matching.eventStart[upperBound(matching.moment, reached)];
    return { first, count: Math.max(0, Math.min(first + count, end) - first) };
  }

  dispose(): void {
    this.stop();
    this.detachControls();
    this.renderer.dispose();
  }

  /** The playback position for the flashes. It goes on for a moment while they settle. */
  private get now(): number {
    const position = this.playback?.clock.positionOf(this.currentDay) ?? 0;
    return position + (this.settling?.seconds ?? 0) / Math.abs(this.speed);
  }

  private playOn(seconds: number, clock: Clock): void {
    this.currentSpeed = easeSpeed(this.currentSpeed, this.wantedSpeed, seconds);
    this.moveTo(clock.advance(this.currentDay, seconds * Math.sign(this.speed), Math.abs(this.speed)));
    if (!this.settling) return;
    // Flashes that have faded must not light up again at once, so let the date catch up with them.
    this.settling.goesOn = false;
    this.settling.seconds -= seconds;
    if (this.settling.seconds <= 0) this.settling = null;
  }

  private moveTo(day: number): void {
    this.currentDay = day;
    this.playback?.counts.moveTo(day, (star) => this.passCount(star));
    this.needsDraw = true;
  }

  private frame(): Frame {
    return {
      camera: this.camera,
      position: this.now,
      secondsPerYear: Math.abs(this.speed),
      slice: this.activeSlice(),
      timing: fadeInRush(this.timing, this.camera.rush),
    };
  }

  private createPlayback(
    publications: Publications,
    index: PaperIndex,
    firstYear: number,
    lastYear: number,
  ): Playback {
    const matching = index.match(this.paperFilter);
    const clock = new Clock(matching.moment, firstYear, lastYear);
    const positions = matching.moment.map((moment) => clock.positionOf(moment));
    const counts = new RunningCounts(this.data.stars.count, matching);
    counts.moveTo(this.currentDay);
    this.renderer.setEvents(matching.events, matching.eventStart, positions, firstYear);
    this.renderer.setCounts(counts.recent, counts.all);
    this.needsDraw = true;
    return { publications, index, matching, clock, positions, counts };
  }

  private passCount(star: number): void {
    const { recent, all } = this.playback!.counts;
    this.renderer.setCount(star, recent[star], all[star]);
  }

  private fitToWindow(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    const pixelRatio = Math.min(this.maxPixelRatio, window.devicePixelRatio);
    const current = this.camera.viewport;
    if (current.width === width && current.height === height && current.pixelRatio === pixelRatio) return;
    if (width === 0 || height === 0) return;
    this.renderer.resize(Math.round(width * pixelRatio), Math.round(height * pixelRatio));
    this.camera.setViewport({ width, height, pixelRatio }, this.data.manifest.radius.bright);
    this.needsDraw = true;
  }
}

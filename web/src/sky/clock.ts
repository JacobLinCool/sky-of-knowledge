/**
 * The playback clock. A playback position is a year plus the played share of that year, so 2024.5 is
 * half-way through the screen time of 2024. Every year takes the same time on screen. Inside a year,
 * days with many papers take longer than quiet days.
 */

const MILLISECONDS_PER_DAY = 86_400_000;
const EPOCH = Date.UTC(1960, 0, 1);
const EVEN_SHARE = 0.35;
/** A change of speed is two thirds done after this time. */
const SPEED_CHANGE_SECONDS = 0.2;

/** Days since 1960-01-01, the unit of every date in the data. */
export function dayFromDate(year: number, month = 1, day = 1): number {
  return (Date.UTC(year, month - 1, day) - EPOCH) / MILLISECONDS_PER_DAY;
}

export function dateFromDay(day: number): Date {
  return new Date(EPOCH + day * MILLISECONDS_PER_DAY);
}

export function yearOfDay(day: number): number {
  return dateFromDay(day).getUTCFullYear();
}

export class Clock {
  readonly firstDay: number;
  /** The end of the last year, not included in it. */
  readonly endDay: number;
  /** Playback position at the start of each day, plus one closing entry. Strictly increasing. */
  private readonly positions: Float64Array;

  /** `moments` are the days of the papers that pass the current filter, in any order. */
  constructor(
    moments: Float64Array,
    readonly firstYear: number,
    readonly lastYear: number,
  ) {
    this.firstDay = dayFromDate(firstYear);
    this.endDay = dayFromDate(lastYear + 1);
    const dayCount = this.endDay - this.firstDay;
    const papersOnDay = new Uint32Array(dayCount);
    for (const moment of moments) {
      const day = Math.floor(moment) - this.firstDay;
      if (day >= 0 && day < dayCount) papersOnDay[day]++;
    }

    this.positions = new Float64Array(dayCount + 1);
    for (let year = firstYear; year <= lastYear; year++) {
      this.fillYear(year, papersOnDay);
    }
    this.positions[dayCount] = lastYear + 1;
  }

  positionOf(day: number): number {
    const last = this.positions.length - 2;
    const offset = Math.min(Math.max(day - this.firstDay, 0), last + 1);
    const index = Math.min(Math.floor(offset), last);
    const start = this.positions[index];
    return start + (offset - index) * (this.positions[index + 1] - start);
  }

  dayAt(position: number): number {
    const last = this.positions.length - 1;
    if (position <= this.positions[0]) return this.firstDay;
    if (position >= this.positions[last]) return this.endDay;
    const index = upperBound(this.positions, position) - 1;
    const start = this.positions[index];
    return this.firstDay + index + (position - start) / (this.positions[index + 1] - start);
  }

  /** The date after playing for `seconds`. Negative seconds play backwards. */
  advance(day: number, seconds: number, secondsPerYear: number): number {
    return this.dayAt(this.positionOf(day) + seconds / secondsPerYear);
  }

  private fillYear(year: number, papersOnDay: Uint32Array): void {
    const first = dayFromDate(year) - this.firstDay;
    const end = dayFromDate(year + 1) - this.firstDay;
    const days = end - first;
    let total = 0;
    for (let d = first; d < end; d++) total += Math.sqrt(papersOnDay[d]);
    let position = year;
    for (let d = first; d < end; d++) {
      this.positions[d] = position;
      const busyShare = total > 0 ? Math.sqrt(papersOnDay[d]) / total : 1 / days;
      position += EVEN_SHARE / days + (1 - EVEN_SHARE) * busyShare;
    }
  }
}

/** The speed after `seconds` on the way to another one. Both must have the same sign. */
export function easeSpeed(from: number, to: number, seconds: number): number {
  const remaining = Math.log(from / to) * Math.exp(-seconds / SPEED_CHANGE_SECONDS);
  return Math.abs(remaining) < 0.005 ? to : to * Math.exp(remaining);
}

/** Index of the first value that is greater than `value` in an ascending array. */
export function upperBound(sorted: Float64Array, value: number, end = sorted.length): number {
  let low = 0;
  let high = end;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle] <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}

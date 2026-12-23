import type { Conference } from '../playback/conferences.ts';
import { dateFromDay, yearOfDay } from '../sky/clock.ts';

const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
const SHORT_DAY = format({ day: 'numeric', month: 'short', year: 'numeric' });
const LONG_DAY = format({ day: 'numeric', month: 'long', year: 'numeric' });
const SHORT_MONTH = format({ month: 'short', year: 'numeric' });
const LONG_MONTH = format({ month: 'long', year: 'numeric' });
const MONTH_NAME = format({ month: 'long' });

/** 14 Aug 2024 */
export const shortDay = (day: number): string => SHORT_DAY.format(dateFromDay(day));
/** Aug 2024 */
const shortMonth = (day: number): string => SHORT_MONTH.format(dateFromDay(day));
/** August 2024 */
export const longMonth = (day: number): string => LONG_MONTH.format(dateFromDay(day));
/** 14 August 2024, from 2024-08-14 */
export const longDate = (date: string): string => LONG_DAY.format(new Date(date));
/** August */
export const monthName = (day: number): string => MONTH_NAME.format(dateFromDay(day));
export const dayOfMonth = (day: number): number => dateFromDay(day).getUTCDate();

/** 11–16 Aug 2024. Only the month or the year if no more than that is known. */
export function eventDates({ start, end, dated }: Conference, words: 'short' | 'long' = 'short'): string {
  if (dated) {
    const range = (words === 'short' ? SHORT_DAY : LONG_DAY).formatRange(dateFromDay(start), dateFromDay(end));
    // Browsers differ in the spaces around the dash. There are none between two days of one month.
    return range.replace(/\s/g, ' ').replace(/^(\d+) ?– ?(\d+)/, '$1–$2');
  }
  if (end - start > 31) return String(yearOfDay(start));
  return words === 'short' ? shortMonth(start) : longMonth(start);
}

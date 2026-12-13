// A date range asked for over the wire, checked once.
//
// Two reports already wanted this — the vendor's analytics page and now their P&L — and a second
// copy of "not the future, not longer than a year" is a second place for the two to drift apart.
import { HttpStatus } from '@nestjs/common';
import { IsOptional, Matches } from 'class-validator';
import { AppError } from './errors';

export class RangeQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must look like 2026-11-13' }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must look like 2026-11-13' }) to?: string;
}

export const DEFAULT_RANGE_DAYS = 30;
/** A year and a day, so "this November against last November" fits and nothing larger does. */
export const MAX_RANGE_DAYS = 366;

export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** The window asked for, or the last 30 days; never the future, never longer than a year. */
export function istRange(query: RangeQuery, today: string, defaultDays = DEFAULT_RANGE_DAYS) {
  const to = query.to ?? today;
  const from = query.from ?? addDays(to, -(defaultDays - 1));
  if (from > to) throw new AppError('VALIDATION', 'The start of the range is after its end.', HttpStatus.BAD_REQUEST, { field: 'from' });
  if (to > today) throw new AppError('VALIDATION', 'There are no numbers for days that have not happened.', HttpStatus.BAD_REQUEST, { field: 'to' });
  const days = daysBetween(from, to);
  if (days > MAX_RANGE_DAYS) throw new AppError('VALIDATION', `A range can cover up to ${MAX_RANGE_DAYS} days.`, HttpStatus.BAD_REQUEST, { field: 'from' });
  return { from, to, days };
}

/**
 * The India days `from`…`to` inclusive, as the half-open instant range `[start, end)`.
 *
 * For the columns that are timestamps rather than dates — when a repair was finished, when a
 * promotion was paid for. Written this way, and not as `(col AT TIME ZONE 'Asia/Kolkata')::date
 * BETWEEN …`, because wrapping the column in a function means no index on it can be used and the
 * query falls back to reading every row the vendor has.
 */
export const istInstants = (from: string, to: string) => [`${from} 00:00:00`, `${addDays(to, 1)} 00:00:00`];

/** Every `YYYY-MM` the range touches, in order, so a month with nothing in it still has a row. */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); ) {
    months.push(m);
    const [y, mm] = m.split('-').map(Number);
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
  }
  return months;
}

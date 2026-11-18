// A vendor's own numbers: who looked, who asked, who booked, and what it came to.
//
// Everything here is read over one date range and keyed on *when it happened* — the day the
// profile was opened, the day the enquiry arrived, the day the booking was made. That is on
// purpose and it is why this is not the same report as `/v1/partner/earnings`, which keys off the
// event day because that is when a payout falls due. The two answer different questions and will
// disagree; `moneyBasis` below says which one this is, so nobody has to guess.
import { Controller, Get, HttpStatus, Query, UseGuards } from '@nestjs/common';
import { IsOptional, Matches } from 'class-validator';
import { AppError } from '../common/errors';
import { Db } from '../db/db.service';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { todayIst } from '../bookings/booking.rules';
import { PartnerAppGuard } from '../partner/partner.controller';

/** A timestamp column as the India day it fell on, the way every other date here is written. */
const istDay = (column: string) => `(${column} AT TIME ZONE 'Asia/Kolkata')::date`;

const DEFAULT_DAYS = 30;
/** A year and a day, so "this November against last November" fits and nothing larger does. */
const MAX_DAYS = 366;

class RangeQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must look like 2026-11-13' }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must look like 2026-11-13' }) to?: string;
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** Bookings that are money: the same two statuses the earnings page and the dashboard count. */
const EARNING = `b.status IN ('confirmed', 'completed')`;

/**
 * An enquiry is a conversation the *customer* opened, dated by their first message. A vendor
 * writing to a customer first is not an enquiry, and `conversations` keeps only `last_message_at`,
 * so the first message is where the date has to come from.
 */
const ENQUIRY_STARTS = `SELECT c.id, min(m.created_at) AS started
    FROM conversations c JOIN messages m ON m.conversation_id = c.id AND m.sender_id = c.customer_id
   WHERE c.vendor_id = $1 GROUP BY c.id`;

@UseGuards(AuthGuard, PartnerAppGuard)
@Controller('v1/partner/analytics')
export class PartnerAnalyticsController {
  constructor(private readonly db: Db) {}

  private async vendorId(userId: string) {
    const v = await this.db.one<{ id: string }>(this.db, 'SELECT id FROM vendors WHERE user_id = $1', [userId]);
    if (!v) throw new AppError('VENDOR_NOT_FOUND', 'Create your business profile first.', HttpStatus.NOT_FOUND);
    return v.id;
  }

  /** The window asked for, or the last 30 days; never the future, never longer than a year. */
  private range(query: RangeQuery, today = todayIst()) {
    const to = query.to ?? today;
    const from = query.from ?? addDays(to, -(DEFAULT_DAYS - 1));
    if (from > to) throw new AppError('VALIDATION', 'The start of the range is after its end.', HttpStatus.BAD_REQUEST, { field: 'from' });
    if (to > today) throw new AppError('VALIDATION', 'There are no numbers for days that have not happened.', HttpStatus.BAD_REQUEST, { field: 'to' });
    const days = daysBetween(from, to);
    if (days > MAX_DAYS) throw new AppError('VALIDATION', `A range can cover up to ${MAX_DAYS} days.`, HttpStatus.BAD_REQUEST, { field: 'from' });
    return { from, to, days };
  }

  @Get()
  async report(@Auth() auth: AuthContext, @Query() query: RangeQuery) {
    const vendorId = await this.vendorId(auth.userId);
    const { from, to, days } = this.range(query);
    const args = [vendorId, from, to];

    const views = await this.db.one<{ viewerDays: number; views: number }>(
      this.db,
      `SELECT count(*)::int AS "viewerDays", COALESCE(sum(hits), 0)::int AS views
         FROM vendor_views WHERE vendor_id = $1 AND viewed_on BETWEEN $2 AND $3`,
      args,
    );
    const enquiries = await this.db.one<{ n: number }>(
      this.db,
      `SELECT count(*)::int AS n FROM (${ENQUIRY_STARTS}) s WHERE ${istDay('s.started')} BETWEEN $2 AND $3`,
      args,
    );
    const byStatus = await this.db.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM bookings b
        WHERE b.vendor_id = $1 AND ${istDay('b.created_at')} BETWEEN $2 AND $3 GROUP BY status`,
      args,
    );
    const money = await this.db.one<{ gross: string; payout: string }>(
      this.db,
      `SELECT COALESCE(sum(b.amount_paise), 0)::bigint::text AS gross,
              COALESCE(sum(b.advance_paise - b.commission_paise), 0)::bigint::text AS payout
         FROM bookings b WHERE b.vendor_id = $1 AND ${EARNING} AND ${istDay('b.created_at')} BETWEEN $2 AND $3`,
      args,
    );
    const daily = await this.db.query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS day,
              COALESCE(v.viewers, 0)::int AS viewers, COALESCE(v.views, 0)::int AS views,
              (SELECT count(*)::int FROM (${ENQUIRY_STARTS}) s WHERE ${istDay('s.started')} = d) AS enquiries,
              (SELECT count(*)::int FROM bookings b WHERE b.vendor_id = $1 AND ${istDay('b.created_at')} = d) AS bookings
         FROM generate_series($2::date, $3::date, interval '1 day') d
         LEFT JOIN (SELECT viewed_on, count(*) AS viewers, sum(hits) AS views FROM vendor_views
                     WHERE vendor_id = $1 AND viewed_on BETWEEN $2 AND $3 GROUP BY viewed_on) v ON v.viewed_on = d
        ORDER BY d`,
      args,
    );
    const topServices = await this.db.query(
      `SELECT COALESCE(b.service_id, b.package_id) AS id, COALESCE(s.title, p.title) AS title,
              count(*)::int AS bookings, COALESCE(sum(b.advance_paise - b.commission_paise), 0)::bigint::text AS payout
         FROM bookings b LEFT JOIN services s ON s.id = b.service_id LEFT JOIN packages p ON p.id = b.package_id
        WHERE b.vendor_id = $1 AND ${EARNING} AND ${istDay('b.created_at')} BETWEEN $2 AND $3
          AND COALESCE(b.service_id, b.package_id) IS NOT NULL
        GROUP BY COALESCE(b.service_id, b.package_id), COALESCE(s.title, p.title)
        ORDER BY bookings DESC, payout DESC LIMIT 10`,
      args,
    );

    const counts = Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n]));
    const bookingsMade = byStatus.rows.reduce((sum, r) => sum + r.n, 0);
    const won = (counts.confirmed ?? 0) + (counts.completed ?? 0);

    return {
      from,
      to,
      days,
      /**
       * `viewerDays` counts a person once a day, so somebody who came back on Tuesday is two. They
       * cannot be joined up: the hash that stands in for a viewer is salted with the date exactly
       * so that one person's week cannot be reassembled. Counting unique people over a range would
       * mean keeping something that can.
       */
      views: { views: views!.views, viewerDays: views!.viewerDays },
      enquiries: enquiries!.n,
      bookings: {
        made: bookingsMade,
        requested: counts.requested ?? 0,
        accepted: counts.accepted ?? 0,
        confirmed: counts.confirmed ?? 0,
        completed: counts.completed ?? 0,
        cancelled: (counts.cancelled ?? 0) + (counts.expired ?? 0) + (counts.rejected ?? 0),
      },
      /** For the bookings *made* in this window — not the payouts due in it. See the file header. */
      moneyBasis: 'booked' as const,
      grossPaise: Number(money!.gross),
      payoutPaise: Number(money!.payout),
      /** Each step as a share of the one before it; null rather than 0 when there is nothing to divide by. */
      funnel: {
        viewerDays: views!.viewerDays,
        enquiries: enquiries!.n,
        bookings: won,
        enquiryPercent: percent(enquiries!.n, views!.viewerDays),
        bookingPercent: percent(won, enquiries!.n),
      },
      daily: daily.rows,
      topServices: topServices.rows.map((r) => ({ id: r.id, title: r.title, bookings: r.bookings, payoutPaise: Number(r.payout) })),
    };
  }
}

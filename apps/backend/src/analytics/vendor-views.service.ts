// Recording that somebody looked at a vendor's profile.
//
// It is the one thing a vendor's report needs that the database has never kept. Bookings, earnings
// and enquiries are all already rows somewhere; being *shown* and not chosen left no trace at all,
// so a vendor could see everything they sold and nothing about what it took to sell it.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { AppConfig, CONFIG } from '../config';
import { Db } from '../db/db.service';
import { todayIst } from '../bookings/booking.rules';

/** How long a view is kept. Over a year, so this November can be read against last November. */
export const VIEW_RETENTION_DAYS = 400;

/**
 * The most one viewer can add to a vendor's count in one day. A page that reloads itself, or
 * somebody leaning on F5, should not be able to run the counter up — and `hits` is a 32-bit
 * integer, so without a ceiling a determined loop could overflow the column rather than just
 * lie in it.
 */
const MAX_HITS_PER_VIEWER_PER_DAY = 10_000;

@Injectable()
export class VendorViewsService {
  private readonly logger = new Logger(VendorViewsService.name);

  constructor(
    private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Who was looking, as something that cannot be turned back into them.
   *
   * Keyed twice: once with the app's data key and the India date, giving a key that only exists for
   * that day, and then with the caller's address and browser. Two days of the same person are two
   * unrelated hashes, so this can count visitors and cannot be read backwards into where one person
   * has been. Sixteen bytes: collisions would merge two viewers into one, and at a vendor's daily
   * numbers that is far below the noise.
   */
  private viewerHash(day: string, identity: string): Buffer {
    const dayKey = createHmac('sha256', this.config.bankDetailsKey).update(`vendor-views:${day}`).digest();
    return createHmac('sha256', dayKey).update(identity).digest().subarray(0, 16);
  }

  /** One row per vendor, per India day, per viewer: the row is a person, `hits` is their visits. */
  async record(vendorId: string, identity: string, now = new Date()): Promise<void> {
    const day = todayIst(now);
    await this.db.query(
      `INSERT INTO vendor_views (vendor_id, viewed_on, viewer_hash) VALUES ($1, $2, $3)
       ON CONFLICT (vendor_id, viewed_on, viewer_hash)
       DO UPDATE SET hits = least(vendor_views.hits + 1, $4), last_at = now()`,
      [vendorId, day, this.viewerHash(day, identity), MAX_HITS_PER_VIEWER_PER_DAY],
    );
  }

  /**
   * Counting a view must never be the reason a customer cannot open a page. The profile has already
   * been read and is on its way out; if this write loses, the number is wrong by one and the log
   * says so, which is the right way round for a statistic.
   */
  recordQuietly(vendorId: string, identity: string): void {
    const write = this.record(vendorId, identity)
      .catch((err: unknown) => {
        this.logger.warn(`vendor view not recorded: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => this.pending.delete(write));
    this.pending.add(write);
  }

  /** Writes started but not finished. Held so that a test can wait for them; see `flush`. */
  private readonly pending = new Set<Promise<void>>();

  /**
   * Waits for the views counted so far to be written.
   *
   * Only tests need this, and they need it badly: the response goes out before the write lands, so
   * without it "open the page, then count the rows" is a race that passes most of the time. Nothing
   * in the running app waits — a view still in flight when the server stops is a view lost, which
   * is the trade this whole path is built on.
   */
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  /** Drops views past the retention window. One index probe when there is nothing to drop. */
  async prune(now = new Date()): Promise<number> {
    const cutoff = todayIst(new Date(now.getTime() - VIEW_RETENTION_DAYS * 86_400_000));
    const r = await this.db.query('DELETE FROM vendor_views WHERE viewed_on < $1', [cutoff]);
    return r.rowCount ?? 0;
  }
}

/**
 * What stands in for the person looking. The profile is public and cached, so there is no session
 * to read and no reason to make one: the address and the browser together are enough to tell one
 * visitor from another for a day, and are never stored — only the hash above is.
 */
export const viewerIdentity = (ip: string | undefined, userAgent: string | undefined): string => `${ip ?? 'unknown'}|${userAgent ?? 'unknown'}`;

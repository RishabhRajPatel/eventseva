// Which categories a city is open for — Phase H, Module 3, now actually read back.
//
// The table has existed since `20261127000001_admin_intelligence.sql`: an admin could say "Kanpur
// does for now, but not wedding cars", the rows were stored and the change was audited, and
// **nothing in the product ever looked at them**. The phase report named the risk exactly: a
// record of intent mistaken for a rule. An admin who had configured coverage would reasonably
// believe a vendor could no longer register for a closed category, and they could.
//
// Two rules, and both matter:
//
//   1. **No rows means every category.** A new city works the moment it is created, without
//      anybody configuring it first, and this is the same convention the coupon restrictions and
//      the broadcast targeting already use. It is also why enforcement could be added late without
//      changing how any existing city behaves.
//   2. **It gates what is offered, not what already exists.** A category closed today does not
//      hide the vendors already approved in it, cancel their bookings or strip them from search —
//      a coverage change is a decision about new business, and rewriting live bookings because of
//      one would be a far larger act than the admin pressing the button intended. What it does is
//      stop a new vendor registering there and stop the apps offering the category in that city.
import { HttpStatus } from '@nestjs/common';
import { AppError } from '../common/errors';
import type { Queryable } from '../db/db.service';

/**
 * True when this city is open for this category.
 *
 * One query, and it answers the "no rows means everything" case in SQL rather than in two round
 * trips — `NOT EXISTS (any row for the city)` is the unconfigured city, and it wins.
 */
export async function cityCovers(q: Queryable, cityId: number, categoryId: number): Promise<boolean> {
  const { rows } = await q.query<{ covered: boolean }>(
    `SELECT (
       NOT EXISTS (SELECT 1 FROM city_categories WHERE city_id = $1)
       OR EXISTS (SELECT 1 FROM city_categories WHERE city_id = $1 AND category_id = $2)
     ) AS covered`,
    [cityId, categoryId],
  );
  return rows[0]?.covered ?? true;
}

/**
 * Refuses a city/category pair the city is not open for.
 *
 * The message names the city rather than the rule, because a vendor reading it has no idea what
 * "coverage" is and does not need to: what they need to know is that EventSeva does not take this
 * kind of business here yet.
 */
export async function assertCityCovers(q: Queryable, cityId: number, categoryId: number): Promise<void> {
  if (await cityCovers(q, cityId, categoryId)) return;
  const { rows } = await q.query<{ city: string; category: string }>(
    `SELECT (SELECT name FROM cities WHERE id = $1) AS city, (SELECT name_en FROM categories WHERE id = $2) AS category`,
    [cityId, categoryId],
  );
  const { city, category } = rows[0] ?? { city: 'this city', category: 'this service' };
  throw new AppError(
    'CATEGORY_NOT_IN_CITY',
    `EventSeva does not take ${category ?? 'this service'} bookings in ${city ?? 'this city'} yet.`,
    HttpStatus.CONFLICT,
    { cityId, categoryId },
  );
}

/**
 * The `WHERE` fragment for listing a city's categories, with `$n` the city id.
 *
 * Written as one predicate rather than a join so an unconfigured city needs no special case at the
 * call site, and so `GET /v1/categories` without a city stays the query it always was.
 */
export const coveredCategorySql = (cityParam: string) =>
  `(${cityParam}::int IS NULL
    OR NOT EXISTS (SELECT 1 FROM city_categories WHERE city_id = ${cityParam})
    OR EXISTS (SELECT 1 FROM city_categories cc WHERE cc.city_id = ${cityParam} AND cc.category_id = categories.id))`;

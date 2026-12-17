// Renting items: shared with the website, in @eventseva/app-shared/rental-form.ts. Kept as a
// re-export so the screens' imports stay as they were.
export {
  RENTAL_TIMES,
  addDaysTo,
  cartLines,
  istIso,
  lineProblem,
  maxQty,
  newIdempotencyKey,
  rentalDays,
  stepQty,
} from '@eventseva/app-shared';
export type { RentalItem, RentalCart as Cart } from '@eventseva/app-shared';

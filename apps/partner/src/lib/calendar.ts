// The month grid and what each slot can do: shared with the vendor dashboard, in
// @eventseva/app-shared/vendor-calendar.ts. Kept as a re-export so the screens' imports stay as they were.
export { canBlock, daysInMonth, freeDay, isPastDay, monthGrid, monthOf, shiftMonth, slotAction, slotsByDay, summarizeDay } from '@eventseva/app-shared';
export type { DaySlots, DaySummary, SlotAction, SlotState } from '@eventseva/app-shared';

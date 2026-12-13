-- migrate:up
-- What a customer plans before anyone is booked.
--
-- A wedding is decided over weeks: a number in somebody's head, a list on the back of a card, and
-- the slow discovery that the tent costs more than the caterer. None of that lived anywhere, so the
-- app could only show what had already been spent through it — which is the last part of the story,
-- not the first.
--
-- Everything hangs off `events`, which already exists and already carries `budget_paise` as the
-- total the customer has in mind. No new idea of an event, and no second copy of a customer: the
-- owner of a budget line is whoever owns its event, and every query reaches ownership through that
-- one join.

-- The headings a customer splits their budget under: tent, decoration, catering, and whatever else
-- they add. Per event rather than global, because the same person plans a wedding and a birthday
-- with different shapes, and a shared list would force one onto the other.
CREATE TABLE event_budget_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  limit_paise bigint CHECK (limit_paise IS NULL OR limit_paise >= 0),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- Two categories called "Catering" under one event is a typo, not a plan.
  UNIQUE (event_id, name)
);

COMMENT ON TABLE event_budget_categories IS 'Budget headings a customer splits an event under (tent, catering, …). Per event, not global.';
COMMENT ON COLUMN event_budget_categories.limit_paise IS 'What the customer means to cap this heading at. NULL means no cap set yet.';

-- One line of spending. Estimated is the guess, actual is what it turned out to be, paid is what has
-- left the pocket — three different numbers that people really do hold at once, and collapsing them
-- would lose the only question that matters in the last week: what is still owed.
CREATE TABLE event_expenses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id     uuid REFERENCES event_budget_categories(id) ON DELETE SET NULL,
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  estimated_paise bigint NOT NULL DEFAULT 0 CHECK (estimated_paise >= 0),
  actual_paise    bigint NOT NULL DEFAULT 0 CHECK (actual_paise >= 0),
  paid_paise      bigint NOT NULL DEFAULT 0 CHECK (paid_paise >= 0),
  spent_on        date,
  vendor_id       uuid REFERENCES vendors(id) ON DELETE SET NULL,
  -- A line that mirrors a real booking. Set once and then kept in step by the server; the customer
  -- cannot edit the money on it, because the booking is the truth and this is its shadow.
  booking_id      uuid REFERENCES bookings(id) ON DELETE SET NULL,
  note            text CHECK (note IS NULL OR length(note) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- Paying more than the thing cost is a mistake worth refusing at the door.
  CONSTRAINT event_expenses_paid_within_actual CHECK (paid_paise <= greatest(actual_paise, estimated_paise))
);

-- The reason a booking can never be counted twice: the database refuses the second row rather than
-- trusting every call site to check first.
CREATE UNIQUE INDEX event_expenses_one_per_booking ON event_expenses (booking_id) WHERE booking_id IS NOT NULL;
CREATE INDEX event_expenses_by_event ON event_expenses (event_id, created_at DESC);
CREATE INDEX event_expenses_by_category ON event_expenses (category_id) WHERE category_id IS NOT NULL;

COMMENT ON TABLE event_expenses IS 'Planned and real spending against an event. A row with booking_id mirrors a real booking and is maintained by the server.';
COMMENT ON COLUMN event_expenses.estimated_paise IS 'The guess made while planning.';
COMMENT ON COLUMN event_expenses.actual_paise IS 'What it actually came to.';
COMMENT ON COLUMN event_expenses.paid_paise IS 'How much of it has been handed over so far.';

-- The list on the back of the card.
CREATE TABLE event_tasks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title      text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  category   text CHECK (category IS NULL OR length(category) <= 40),
  due_on     date,
  priority   text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  -- When it was ticked, not whether: "done" plus "when" in one column, and the ordering is free.
  done_at    timestamptz,
  note       text CHECK (note IS NULL OR length(note) <= 500),
  sort_order integer NOT NULL DEFAULT 0,
  -- Set when a reminder was last sent, so the same overdue task is not pushed every sweep.
  reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The checklist screen reads one event ordered by what is due; the reminder sweep reads across
-- events by due date and skips what it has already sent.
CREATE INDEX event_tasks_by_event ON event_tasks (event_id, due_on NULLS LAST, sort_order);
CREATE INDEX event_tasks_due ON event_tasks (due_on) WHERE done_at IS NULL;

COMMENT ON TABLE event_tasks IS 'Checklist for an event: book the tent, confirm the guest list. Owned through its event.';
COMMENT ON COLUMN event_tasks.done_at IS 'When it was ticked off. NULL means still pending.';
COMMENT ON COLUMN event_tasks.reminded_at IS 'When a reminder was last sent, so the sweep does not send the same one twice.';

-- migrate:down
DROP TABLE event_tasks;
DROP TABLE event_expenses;
DROP TABLE event_budget_categories;

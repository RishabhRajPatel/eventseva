-- migrate:up
-- A photo of the receipt, on the expense it is for.
--
-- Phase A gave the customer a budget book and nothing to pin to it. The one thing people actually
-- do with a wedding expense — photograph the slip the halwai gave them, so the number can be
-- checked against something later — had no field to go in, which `progress.txt` recorded as
-- "receipt attachment on an expense has no API field".
--
-- **One photo, not many.** A receipt is one piece of paper. A gallery per expense line would need
-- its own table, its own ordering and its own delete semantics, for a case nobody has asked for;
-- a second photo of the same slip is a correction, and replacing the first is what a correction
-- should do.
--
-- **The customer's own folder, checked by signature.** The id stored here is a Cloudinary public
-- id under `customers/<their id>/`, and the API verifies Cloudinary's signed upload reply before
-- it will write the column — the same check Phase E's evidence photos use, for the same reason:
-- without it a customer could point their expense at somebody else's file.
--
-- **Private, like a receipt should be.** Nothing public reads this column. The expense belongs to
-- the event, the event belongs to the customer, and that is the only path to it.
ALTER TABLE event_expenses ADD COLUMN receipt_photo_id text CHECK (receipt_photo_id IS NULL OR length(receipt_photo_id) <= 255);

COMMENT ON COLUMN event_expenses.receipt_photo_id IS
  'Cloudinary public id of the receipt photo, in the customer''s own private folder. NULL means none attached.';

-- migrate:down
ALTER TABLE event_expenses DROP COLUMN IF EXISTS receipt_photo_id;

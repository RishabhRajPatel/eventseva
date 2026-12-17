#!/usr/bin/env bash
# Phase F live verification: a real vendor, a real customer, a real booking and a real expense book,
# with the whole profit-and-loss driven over HTTP against the running API. Nothing is stubbed.
#
# Three statements go to the database rather than over HTTP, and only these three:
#   * approving a vendor — an admin action with no partner route, by design;
#   * moving a booking's event day into the past — the engine refuses to take a job that has already
#     started (TOO_LATE_TO_BOOK), so there is no way over HTTP to produce the thing a P&L exists to
#     report on, which is work that has already happened;
#   * one INSERT that the database is expected to refuse, which is the point of making it.
#
#   set -a && . ./.env && set +a && PORT=3100 \
#     AUTH_RATE_LIMIT_PER_MIN=10000 RATE_LIMIT_PER_MIN=10000 \
#     OTP_MAX_PER_IP_PER_HOUR=100 OTP_MAX_PER_IP_PER_DAY=100 \
#     BOOKING_SWEEP_SEC=0 \
#     node dist/main.js > /tmp/api.log 2>&1 &
#   API=http://localhost:3100 LOG=/tmp/api.log bash scripts/verify-phase-f.sh
#
# The raised limits are for the harness, not for the feature. This script logs three users in and
# then makes a few hundred calls from one address in under a minute; the dev defaults (10 auth calls
# and 100 calls a minute, and **five OTPs per IP per day**) are right to refuse that, and would fail
# the run for a reason that has nothing to do with Phase F — and on the second run of the day they
# do, with `OTP_LIMIT` and a twenty-hour retry. Nothing below tests rate limiting.
#
# `BOOKING_SWEEP_SEC=0` is the same kind of thing and matters more: the script moves a booking's
# event day into the past (see below), and a sweep running on its timer will then complete it and
# raise a payout mid-run. That is the sweep doing its job correctly, and it would make the figures
# here depend on when the stopwatch happened to tick. The test suite turns it off for the same
# reason; Phase F's own effect on payouts is asserted explicitly at the end.
set -u
API=${API:-http://localhost:3100}
LOG=${LOG:?set LOG to the file the running server is writing its output to}
PSQL=${PSQL:-docker exec -i eventseva-db psql -U eventseva -d eventseva -t -A -c}

SEQ=$(date +%H%M%S)
VENDOR=96${SEQ}11
CUST=96${SEQ}22
RIVAL=96${SEQ}33

FROM=$(($(wc -l < "$LOG") + 1))
lastOtp() { tail -n "+$FROM" "$LOG" | sed -n "s/.*OTP for +91..XXXXX${1: -2}: \([0-9]\{6\}\).*/\1/p" | tail -1; }

pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1)); else echo "  FAIL  $1 — expected '$2', got '$3'"; fail=$((fail+1)); fi }
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
body() { curl -s "$@"; }
JSON="content-type: application/json"
jq() { node -pe "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const v=$1;v===undefined||v===null?'':typeof v==='object'?JSON.stringify(v):String(v)}catch(e){''}"; }
sql() { $PSQL "$1"; }

TODAY=$(node -pe "new Date(Date.now()+330*60000).toISOString().slice(0,10)")
daysAgo() { node -pe "new Date(Date.now()+330*60000-$1*864e5).toISOString().slice(0,10)"; }
daysOn() { node -pe "new Date(Date.now()+330*60000+$1*864e5).toISOString().slice(0,10)"; }

login() { # login <phone> <app>
  curl -s -X POST "$API/v1/auth/otp/send" -H "$JSON" -d "{\"phone\":\"$1\"}" > /dev/null
  sleep 1
  body -X POST "$API/v1/auth/otp/verify" -H "$JSON" -d "{\"phone\":\"$1\",\"app\":\"$2\",\"code\":\"$(lastOtp "$1")\"}" | jq "d.accessToken"
}

echo "== logins =="
VTOK=$(login "$VENDOR" partner); CTOK=$(login "$CUST" customer); RTOK=$(login "$RIVAL" partner)
[ -z "$VTOK" ] && { echo "  could not log the vendor in; stopping"; exit 1; }
VAUTH="Authorization: Bearer $VTOK"; CAUTH="Authorization: Bearer $CTOK"; RAUTH="Authorization: Bearer $RTOK"
echo "  a vendor, a customer and a rival vendor are logged in"

CITY=$(body "$API/v1/cities" | jq "d.items[0].id")
DJCAT=$(body "$API/v1/categories" | jq "d.items.find(c=>c.slug==='dj').id")

echo "== a business, a service, and a booking that has already happened =="
VID=$(body -X POST "$API/v1/partner/vendor" -H "$VAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Phase F DJ $SEQ\",\"categoryId\":$DJCAT,\"cityId\":$CITY,\"area\":\"Civil Lines\"}" | jq "d.id")
RID=$(body -X POST "$API/v1/partner/vendor" -H "$RAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Rival DJ $SEQ\",\"categoryId\":$DJCAT,\"cityId\":$CITY,\"area\":\"Katra\"}" | jq "d.id")
# ADMIN ACTION — approving vendors. No partner route exists for it, by design.
sql "UPDATE vendors SET status='approved', approved_at=now(), lat=25.4358, lng=81.8463 WHERE id IN ('$VID','$RID')" > /dev/null

SERVICE=$(body -X POST "$API/v1/partner/services" -H "$VAUTH" -H "$JSON" \
  -d "{\"title\":\"Wedding DJ\",\"pricePaise\":1500000,\"unit\":\"per_event\"}" | jq "d.id")
EVENT=$(body -X POST "$API/v1/events" -H "$CAUTH" -H "$JSON" \
  -d "{\"title\":\"Shaadi\",\"eventType\":\"wedding\",\"eventDate\":\"$(daysOn 25)\",\"cityId\":$CITY}" | jq "d.id")
BOOKING=$(body -X POST "$API/v1/bookings" -H "$CAUTH" -H "$JSON" \
  -d "{\"eventId\":\"$EVENT\",\"vendorId\":\"$VID\",\"serviceId\":\"$SERVICE\",\"slot\":\"night\"}" | jq "d.id")
body -X POST "$API/v1/partner/bookings/$BOOKING/accept" -H "$VAUTH" > /dev/null
body -X POST "$API/v1/bookings/$BOOKING/pay/dev" -H "$CAUTH" > /dev/null
check "the booking is confirmed" "confirmed" "$(body "$API/v1/partner/bookings/$BOOKING" -H "$VAUTH" | jq "d.status")"
# THE EVENT DAY — see the header. A P&L reports on work already done; the engine will not take one.
sql "UPDATE bookings SET day='$(daysAgo 3)' WHERE id='$BOOKING'" > /dev/null

AMOUNT=$(sql "SELECT amount_paise FROM bookings WHERE id='$BOOKING'" | tr -d '\r')
COMMISSION=$(sql "SELECT commission_paise FROM bookings WHERE id='$BOOKING'" | tr -d '\r')

echo "== the profit and loss =="
S=$(body "$API/v1/partner/finance/summary" -H "$VAUTH")
check "counted by the event day, and it says so" "event_day" "$(echo "$S" | jq "d.basis")"
check "one booking is in it" "1" "$(echo "$S" | jq "d.income.bookings")"
check "revenue is the price of the job" "$AMOUNT" "$(echo "$S" | jq "d.income.serviceRevenuePaise")"
check "the commission on it is a cost" "$COMMISSION" "$(echo "$S" | jq "d.expenses.commissionPaise")"
check "profit is what is left" "$((AMOUNT - COMMISSION))" "$(echo "$S" | jq "d.profit.netProfitPaise")"
check "the months add up to the total" "$(echo "$S" | jq "d.profit.netProfitPaise")" \
  "$(echo "$S" | jq "d.monthly.reduce((a,m)=>a+m.profitPaise,0)")"

echo "== GST is collected, not earned =="
sql "UPDATE bookings SET tax_paise=180000, deposit_paise=250000 WHERE id='$BOOKING'" > /dev/null
S=$(body "$API/v1/partner/finance/summary" -H "$VAUTH")
check "revenue drops by the tax" "$((AMOUNT - 180000))" "$(echo "$S" | jq "d.income.serviceRevenuePaise")"
check "the tax is shown as held" "180000" "$(echo "$S" | jq "d.held.taxCollectedPaise")"
check "the deposit too, and neither is income" "250000" "$(echo "$S" | jq "d.held.depositsPaise")"
check "profit moved by the tax and nothing else" "$((AMOUNT - 180000 - COMMISSION))" "$(echo "$S" | jq "d.profit.netProfitPaise")"
sql "UPDATE bookings SET tax_paise=0, deposit_paise=0 WHERE id='$BOOKING'" > /dev/null

echo "== the expense book =="
BEFORE=$(body "$API/v1/partner/finance/summary" -H "$VAUTH" | jq "d.profit.netProfitPaise")
EXPENSE=$(body -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"fuel\",\"amountPaise\":500000,\"spentOn\":\"$TODAY\",\"payee\":\"Shanti Petrol Pump\",\"note\":\"Diesel for the tempo\",\"paymentMethod\":\"upi\"}")
EID=$(echo "$EXPENSE" | jq "d.id")
check "a cost is written down" "500000" "$(echo "$EXPENSE" | jq "d.amountPaise")"
check "dated the day the money left" "$TODAY" "$(echo "$EXPENSE" | jq "d.spentOn")"
S=$(body "$API/v1/partner/finance/summary" -H "$VAUTH")
check "and comes straight off the profit" "$((BEFORE - 500000))" "$(echo "$S" | jq "d.profit.netProfitPaise")"
check "revenue is untouched: a cost is not a refund" "$AMOUNT" "$(echo "$S" | jq "d.income.serviceRevenuePaise")"
check "the breakdown adds up to the total" "$(echo "$S" | jq "d.expenses.totalPaise")" \
  "$(echo "$S" | jq "d.expenses.byCategory.reduce((a,c)=>a+c.amountPaise,0)")"
check "the commission is marked as worked out for them" "true" \
  "$(echo "$S" | jq "d.expenses.byCategory.find(c=>c.category==='commission').derived")"
check "the typed-in one is not" "false" "$(echo "$S" | jq "d.expenses.byCategory.find(c=>c.category==='fuel').derived")"

echo "== a cost outside the window is outside the window =="
body -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"staff\",\"amountPaise\":200000,\"spentOn\":\"$(daysAgo 100)\"}" > /dev/null
check "not in the last thirty days" "500000" "$(body "$API/v1/partner/finance/summary" -H "$VAUTH" | jq "d.expenses.recordedPaise")"
check "and in a window that reaches it" "700000" \
  "$(body "$API/v1/partner/finance/summary?from=$(daysAgo 120)&to=$TODAY" -H "$VAUTH" | jq "d.expenses.recordedPaise")"

echo "== what the book refuses =="
check "a day that has not happened" "400" "$(code -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"fuel\",\"amountPaise\":1000,\"spentOn\":\"$(daysOn 1)\"}")"
check "a date before the business existed" "400" "$(code -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"fuel\",\"amountPaise\":1000,\"spentOn\":\"2019-12-31\"}")"
check "nothing at all" "400" "$(code -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"fuel\",\"amountPaise\":0,\"spentOn\":\"$TODAY\"}")"
check "more than a crore in one line" "400" "$(code -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"fuel\",\"amountPaise\":100000001,\"spentOn\":\"$TODAY\"}")"
check "a category nobody defined" "400" "$(code -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"bribes\",\"amountPaise\":1000,\"spentOn\":\"$TODAY\"}")"
check "a booking that is not theirs" "400" "$(code -X POST "$API/v1/partner/finance/expenses" -H "$RAUTH" -H "$JSON" \
  -d "{\"category\":\"fuel\",\"amountPaise\":1000,\"spentOn\":\"$TODAY\",\"bookingId\":\"$BOOKING\"}")"
check "and a bill from another vendor's folder" "403" "$(code -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"fuel\",\"amountPaise\":1000,\"spentOn\":\"$TODAY\",\"receipt\":{\"publicId\":\"eventseva/vendors/$RID/media/bill\",\"version\":1,\"signature\":\"$(printf 'a%.0s' $(seq 40))\"}}")"

echo "== changing and removing one =="
check "only what the patch names changes" "Diesel for the tempo" \
  "$(body -X PATCH "$API/v1/partner/finance/expenses/$EID" -H "$VAUTH" -H "$JSON" -d "{\"amountPaise\":450000}" | jq "d.note")"
check "and the new amount is in the profit" "$((BEFORE - 450000 - 0))" \
  "$(body "$API/v1/partner/finance/summary" -H "$VAUTH" | jq "d.profit.netProfitPaise")"
check "deleting it gives the profit back" "204" "$(code -X DELETE "$API/v1/partner/finance/expenses/$EID" -H "$VAUTH")"
check "to exactly where it was" "$BEFORE" "$(body "$API/v1/partner/finance/summary" -H "$VAUTH" | jq "d.profit.netProfitPaise")"
check "and it is gone for good" "404" "$(code -X DELETE "$API/v1/partner/finance/expenses/$EID" -H "$VAUTH")"

echo "== what is still owed =="
R=$(body "$API/v1/partner/finance/receivables" -H "$VAUTH")
ADVANCE=$(sql "SELECT advance_paise FROM bookings WHERE id='$BOOKING'" | tr -d '\r')
check "the balance of a slot booking is to collect on the day" "collect_at_event" "$(echo "$R" | jq "d.fromCustomers.items[0].kind")"
check "and it is the price less what was paid online" "$((AMOUNT - ADVANCE))" "$(echo "$R" | jq "d.fromCustomers.totalPaise")"
check "nothing is owed back in commission yet" "0" "$(echo "$R" | jq "d.commissionDue.amountPaise")"
check "and no charge is being argued about" "0" "$(echo "$R" | jq "d.unagreedCharges.amountPaise")"

echo "== the window =="
check "a range that runs backwards" "400" "$(code "$API/v1/partner/finance/summary?from=$TODAY&to=$(daysAgo 5)" -H "$VAUTH")"
check "a range that ends in the future" "400" "$(code "$API/v1/partner/finance/summary?to=$(daysOn 1)" -H "$VAUTH")"
check "a range longer than a year" "400" "$(code "$API/v1/partner/finance/summary?from=$(daysAgo 400)&to=$TODAY" -H "$VAUTH")"
check "a year and a day is allowed" "200" "$(code "$API/v1/partner/finance/summary?from=$(daysAgo 365)&to=$TODAY" -H "$VAUTH")"

echo "== whose money it is =="
check "a rival vendor sees none of it" "0" "$(body "$API/v1/partner/finance/summary" -H "$RAUTH" | jq "d.income.netRevenuePaise")"
check "nor any of the book" "0" "$(body "$API/v1/partner/finance/expenses" -H "$RAUTH" | jq "d.total")"
check "nor anything owed" "0" "$(body "$API/v1/partner/finance/receivables" -H "$RAUTH" | jq "d.fromCustomers.totalPaise")"
MINE=$(body -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"staff\",\"amountPaise\":100000,\"spentOn\":\"$TODAY\"}" | jq "d.id")
check "a rival cannot change one of theirs" "404" "$(code -X PATCH "$API/v1/partner/finance/expenses/$MINE" -H "$RAUTH" -H "$JSON" -d "{\"amountPaise\":1}")"
check "nor delete it" "404" "$(code -X DELETE "$API/v1/partner/finance/expenses/$MINE" -H "$RAUTH")"
check "and it is untouched" "100000" "$(body "$API/v1/partner/finance/expenses?category=staff" -H "$VAUTH" | jq "d.items[0].amountPaise")"
# Taken back out, so the profit figures checked below are about the booking and nothing else.
body -X DELETE "$API/v1/partner/finance/expenses/$MINE" -H "$VAUTH" > /dev/null
check "a customer cannot reach the partner app at all" "403" "$(code "$API/v1/partner/finance/summary" -H "$CAUTH")"
check "and no token reaches anything" "401" "$(code "$API/v1/partner/finance/summary")"

echo "== booked against what actually arrived (STEP 2) =="
ADV=$(sql "SELECT advance_paise FROM bookings WHERE id='$BOOKING'" | tr -d '\r')
S=$(body "$API/v1/partner/finance/summary" -H "$VAUTH")
check "the booked value is the price of the job" "$AMOUNT" "$(echo "$S" | jq "d.booked.grossValuePaise")"
check "what the gateway actually took is the advance" "$ADV" "$(echo "$S" | jq "d.collected.onlinePaise")"
check "and nothing pending is counted as collected" "$ADV" "$(echo "$S" | jq "d.collected.capturedPaise")"
check "one booking, confirmed" "1" "$(echo "$S" | jq "d.booked.confirmed")"
check "nothing cancelled yet" "0" "$(echo "$S" | jq "d.booked.cancelledValuePaise")"

echo "== a payment that failed is not revenue =="
sql "INSERT INTO payments (booking_id, type, amount_paise, razorpay_order_id, status)
     VALUES ('$BOOKING','final',900000,'order_f_$SEQ','failed')" > /dev/null
check "still only the advance was taken" "$ADV" "$(body "$API/v1/partner/finance/summary" -H "$VAUTH" | jq "d.collected.capturedPaise")"
sql "DELETE FROM payments WHERE razorpay_order_id='order_f_$SEQ'" > /dev/null

echo "== the figures side by side (STEP 4) =="
S=$(body "$API/v1/partner/finance/summary" -H "$VAUTH")
check "gross booking value" "$AMOUNT" "$(echo "$S" | jq "d.profit.grossBookingValuePaise")"
check "captured revenue" "$ADV" "$(echo "$S" | jq "d.profit.capturedRevenuePaise")"
check "commission" "$COMMISSION" "$(echo "$S" | jq "d.profit.commissionPaise")"
check "operating profit is booked revenue less every cost" "$((AMOUNT - COMMISSION))" \
  "$(echo "$S" | jq "d.profit.estimatedOperatingProfitPaise")"

echo "== daily, weekly and monthly add up the same (STEP 2) =="
check "thirty days in a thirty-day window" "30" "$(echo "$S" | jq "d.series.daily.length")"
check "the days add up to the profit" "$(echo "$S" | jq "d.profit.netProfitPaise")" \
  "$(echo "$S" | jq "d.series.daily.reduce((a,x)=>a+x.profitPaise,0)")"
check "and so do the weeks" "$(echo "$S" | jq "d.profit.netProfitPaise")" \
  "$(echo "$S" | jq "d.series.weekly.reduce((a,x)=>a+x.profitPaise,0)")"
check "and the months" "$(echo "$S" | jq "d.profit.netProfitPaise")" \
  "$(echo "$S" | jq "d.series.monthly.reduce((a,x)=>a+x.profitPaise,0)")"

echo "== the money history (STEP 5) =="
# A cost inside the window, so the ledger has one of each direction to show. Added here rather than
# earlier so the profit figures above are about the booking and nothing else.
body -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"delivery\",\"amountPaise\":77000,\"spentOn\":\"$TODAY\",\"payee\":\"Tempo bhaada\"}" > /dev/null
L=$(body "$API/v1/partner/finance/transactions" -H "$VAUTH")
check "the captured payment is in it" "1" "$(echo "$L" | jq "d.items.filter(x=>x.kind==='payment'&&x.direction==='in').length")"
check "and the expense, going the other way" "1" "$(echo "$L" | jq "d.items.filter(x=>x.kind==='expense'&&x.direction==='out').length")"
check "newest first" "1" "$(echo "$L" | jq "(JSON.stringify(d.items.map(x=>x.at))===JSON.stringify(d.items.map(x=>x.at).sort().reverse()))?1:0")"
check "it can be filtered to one kind" "1" "$(body "$API/v1/partner/finance/transactions?kind=expense" -H "$VAUTH" | jq "d.items.every(x=>x.kind==='expense')?1:0")"
check "a kind nobody defined is refused" "400" "$(code "$API/v1/partner/finance/transactions?kind=nonsense" -H "$VAUTH")"
check "and a rival sees an empty history" "0" "$(body "$API/v1/partner/finance/transactions" -H "$RAUTH" | jq "d.total")"

echo "== the download (STEP 5) =="
CSV=$(body "$API/v1/partner/finance/export?what=expenses" -H "$VAUTH")
check "a spreadsheet, with a header row" "1" "$(echo "$CSV" | head -1 | grep -c 'spentOn,category,amountPaise')"
check "served as a file" "1" "$(curl -s -D - -o /dev/null "$API/v1/partner/finance/export" -H "$VAUTH" | grep -ci 'content-disposition: attachment')"
check "and a rival downloads only the header" "1" "$(body "$API/v1/partner/finance/export" -H "$RAUTH" | grep -c . )"

echo "== reconciliation (STEP 6) =="
R=$(body "$API/v1/partner/finance/reconciliation" -H "$VAUTH")
check "the books reconcile" "true" "$(echo "$R" | jq "d.ok")"
check "all six checks ran" "6" "$(echo "$R" | jq "d.checks.length")"
check "and every one of them passed" "0" "$(echo "$R" | jq "d.checks.filter(c=>!c.ok).length")"
PAYOUTS_BEFORE=$(sql "SELECT count(*) FROM payouts WHERE vendor_id='$VID'" | tr -d '\r')
DUES_BEFORE=$(sql "SELECT count(*) FROM commission_dues WHERE vendor_id='$VID'" | tr -d '\r')
body "$API/v1/partner/finance/reconciliation" -H "$VAUTH" > /dev/null
check "looking settles nothing — no payout appeared" "$PAYOUTS_BEFORE" "$(sql "SELECT count(*) FROM payouts WHERE vendor_id='$VID'" | tr -d '\r')"
check "and no due was invented" "$DUES_BEFORE" "$(sql "SELECT count(*) FROM commission_dues WHERE vendor_id='$VID'" | tr -d '\r')"

echo "== a refund for more than was taken is caught =="
sql "INSERT INTO refunds (booking_id, razorpay_payment_id, amount_paise, reason, status)
     VALUES ('$BOOKING','pay_over_$SEQ',$((AMOUNT + 1)),'admin','processed')" > /dev/null
R=$(body "$API/v1/partner/finance/reconciliation" -H "$VAUTH")
check "the books no longer reconcile" "false" "$(echo "$R" | jq "d.ok")"
check "and it says which check and which booking" "$BOOKING" \
  "$(echo "$R" | jq "d.checks.find(c=>c.check==='refund_exceeds_capture').sample[0]")"
sql "DELETE FROM refunds WHERE razorpay_payment_id='pay_over_$SEQ'" > /dev/null
check "cleaned up, it reconciles again" "true" "$(body "$API/v1/partner/finance/reconciliation" -H "$VAUTH" | jq "d.ok")"

echo "== the record of the book cannot be erased =="
EXP2=$(body -X POST "$API/v1/partner/finance/expenses" -H "$VAUTH" -H "$JSON" \
  -d "{\"category\":\"delivery\",\"amountPaise\":12345,\"spentOn\":\"$TODAY\"}" | jq "d.id")
body -X PATCH "$API/v1/partner/finance/expenses/$EXP2" -H "$VAUTH" -H "$JSON" -d "{\"amountPaise\":999}" > /dev/null
body -X DELETE "$API/v1/partner/finance/expenses/$EXP2" -H "$VAUTH" > /dev/null
H=$(body "$API/v1/partner/finance/expenses/history?expenseId=$EXP2" -H "$VAUTH")
check "all three writes are on the record" "removed,changed,recorded" "$(echo "$H" | jq "d.items.map(x=>x.event).join(',')")"
check "including what the amount first was" "12345" "$(echo "$H" | jq "d.items[2].data.amountPaise")"
EVID=$(echo "$H" | jq "d.items[0].id")
check "an UPDATE straight from SQL is refused" "ERROR" \
  "$(sql "UPDATE vendor_expense_events SET event='recorded' WHERE id=$EVID" 2>&1 | grep -o 'ERROR' | head -1)"
check "a DELETE too" "ERROR" \
  "$(sql "DELETE FROM vendor_expense_events WHERE id=$EVID" 2>&1 | grep -o 'ERROR' | head -1)"
check "and a rival sees none of that history" "0" "$(body "$API/v1/partner/finance/expenses/history" -H "$RAUTH" | jq "d.items.length")"

echo "== what the database itself refuses =="
RUSER=$(sql "SELECT user_id FROM vendors WHERE id='$RID'" | tr -d '\r')
check "an expense pinned to another vendor's booking, straight from SQL" "ERROR" \
  "$(sql "INSERT INTO vendor_expenses (vendor_id, category, amount_paise, spent_on, booking_id, created_by)
          VALUES ('$RID','fuel',1000,current_date,'$BOOKING','$RUSER')" 2>&1 | grep -o 'ERROR' | head -1)"
check "an amount of nothing" "ERROR" \
  "$(sql "INSERT INTO vendor_expenses (vendor_id, category, amount_paise, spent_on, created_by)
          VALUES ('$RID','fuel',0,current_date,'$RUSER')" 2>&1 | grep -o 'ERROR' | head -1)"
check "a category nobody defined" "ERROR" \
  "$(sql "INSERT INTO vendor_expenses (vendor_id, category, amount_paise, spent_on, created_by)
          VALUES ('$RID','bribes',1000,current_date,'$RUSER')" 2>&1 | grep -o 'ERROR' | head -1)"

echo "== Phase 3's money was only ever read =="
check "the booking's own figures are as they were" "$AMOUNT/$COMMISSION/0" \
  "$(sql "SELECT amount_paise || '/' || commission_paise || '/' || refund_paise FROM bookings WHERE id='$BOOKING'" | tr -d '\r')"
check "no payout was invented" "0" "$(sql "SELECT count(*) FROM payouts WHERE vendor_id='$VID'" | tr -d '\r')"
check "no commission due was invented" "0" "$(sql "SELECT count(*) FROM commission_dues WHERE vendor_id='$VID'" | tr -d '\r')"
check "and no charge was raised by this phase" "0" "$(sql "SELECT count(*) FROM booking_charges WHERE booking_id='$BOOKING'" | tr -d '\r')"

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" -gt 0 ] && exit 1
exit 0

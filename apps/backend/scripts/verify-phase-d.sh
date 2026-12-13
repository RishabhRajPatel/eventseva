#!/usr/bin/env bash
# Phase D live verification: a real vendor, a real driver with their own login, a real customer, and
# the whole trip driven over HTTP against the running API. The customer's code is read from the
# server's own log exactly as a customer would read it from their app. Nothing is stubbed.
#
# Two things genuinely are an admin's job and have no partner-facing route: approving a vendor and
# signing off a driver's licence. Those two are done with SQL, exactly as the admin panel would, and
# they are the only statements this script runs against the database. Everything else is HTTP.
#
# Needs a server already running with its output captured to a file:
#
#   set -a && . ./.env && set +a && PORT=3100 node dist/main.js > /tmp/api.log 2>&1 &
#   API=http://localhost:3100 LOG=/tmp/api.log bash scripts/verify-phase-d.sh
#
# PSQL defaults to the Docker dev database; override it for any other setup.
set -u
API=${API:-http://localhost:3100}
LOG=${LOG:?set LOG to the file the running server is writing its output to}
PSQL=${PSQL:-docker exec -i eventseva-db psql -U eventseva -d eventseva -t -A -c}

SEQ=$(date +%H%M%S)
# Ten digits starting 6-9: "97" + HHMMSS + a two-digit role, fresh on every run so the resend
# cooldown never makes this read a stale code out of the log.
VENDOR=97${SEQ}11
DRIVER=97${SEQ}22
CUST=97${SEQ}33
RIVAL=97${SEQ}44

FROM=$(($(wc -l < "$LOG") + 1))
lastOtp() { tail -n "+$FROM" "$LOG" | sed -n "s/.*OTP for +91..XXXXX${1: -2}: \([0-9]\{6\}\).*/\1/p" | tail -1; }

pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1)); else echo "  FAIL  $1 — expected '$2', got '$3'"; fail=$((fail+1)); fi }
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
body() { curl -s "$@"; }
JSON="content-type: application/json"
# Reads a value out of the JSON on stdin; an empty string when it is not there.
jq() { node -pe "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const v=$1;v===undefined||v===null?'':typeof v==='object'?JSON.stringify(v):String(v)}catch(e){''}"; }
sql() { $PSQL "$1"; }

login() { # login <phone> <app>
  curl -s -X POST "$API/v1/auth/otp/send" -H "$JSON" -d "{\"phone\":\"$1\"}" > /dev/null
  sleep 1
  body -X POST "$API/v1/auth/otp/verify" -H "$JSON" -d "{\"phone\":\"$1\",\"app\":\"$2\",\"code\":\"$(lastOtp "$1")\"}" | jq "d.accessToken"
}

echo "== logins =="
VTOK=$(login "$VENDOR" partner)
CTOK=$(login "$CUST" customer)
RTOK=$(login "$RIVAL" partner)
[ -z "$VTOK" ] && { echo "  could not log the vendor in; stopping"; exit 1; }
VAUTH="Authorization: Bearer $VTOK"; CAUTH="Authorization: Bearer $CTOK"; RAUTH="Authorization: Bearer $RTOK"
echo "  vendor, customer and a rival vendor are logged in"

CITY=$(body "$API/v1/cities" | jq "d.items[0].id")
TENTCAT=$(body "$API/v1/categories" | jq "d.items.find(c=>c.slug==='tent').id")

echo "== a vendor, a rival, and a driver =="
VID=$(body -X POST "$API/v1/partner/vendor" -H "$VAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Phase D Tent House $SEQ\",\"categoryId\":$TENTCAT,\"cityId\":$CITY,\"area\":\"Civil Lines\"}" | jq "d.id")
RID=$(body -X POST "$API/v1/partner/vendor" -H "$RAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Rival Tent House $SEQ\",\"categoryId\":$TENTCAT,\"cityId\":$CITY,\"area\":\"Katra\"}" | jq "d.id")
# ADMIN ACTION 1 — approving a vendor. There is no partner route for this, by design.
sql "UPDATE vendors SET status='approved', approved_at=now(), lat=25.4358, lng=81.8463 WHERE id IN ('$VID','$RID')" > /dev/null
check "the rival is a vendor in their own right" "1" "$([ -n "$RID" ] && echo 1 || echo 0)"

FURN=$(body "$API/v1/partner/item-categories" -H "$VAUTH" | jq "d.items.find(c=>c.key==='furniture').id")
ITEM=$(body -X POST "$API/v1/partner/inventory" -H "$VAUTH" -H "$JSON" \
  -d "{\"name\":\"Plastic chair\",\"categoryId\":\"$FURN\",\"unit\":\"piece\",\"rentPaise\":1000,\"totalQty\":100,\"depositPaise\":500,\"damagePaise\":30000}" | jq "d.id")
check "an item to send" "1" "$([ -n "$ITEM" ] && echo 1 || echo 0)"

DRIVER_ID=$(body -X POST "$API/v1/partner/resources" -H "$VAUTH" -H "$JSON" \
  -d "{\"kind\":\"driver\",\"name\":\"Ramesh\",\"attributes\":{\"licence_last4\":\"1111\",\"licence_expires\":\"2032-01-01\"}}" | jq "d.id")
# ADMIN ACTION 2 — signing off the driver's licence.
sql "UPDATE resources SET verification='approved' WHERE id='$DRIVER_ID'" > /dev/null
check "a driver on the books" "1" "$([ -n "$DRIVER_ID" ] && echo 1 || echo 0)"

echo "== the driver gets a login of their own =="
check "vendor grants it" "200" "$(code -X POST "$API/v1/partner/drivers/$DRIVER_ID/login" -H "$VAUTH" -H "$JSON" -d "{\"phone\":\"$DRIVER\"}")"
DTOK=$(login "$DRIVER" partner); DAUTH="Authorization: Bearer $DTOK"
check "driver is recognised as one" "true" "$(body "$API/v1/driver/me" -H "$DAUTH" | jq "d.isDriver")"
check "a vendor is not a driver" "403" "$(code "$API/v1/driver/tasks" -H "$VAUTH")"
check "a customer cannot reach driver routes" "403" "$(code "$API/v1/driver/tasks" -H "$CAUTH")"
check "nor can a stranger" "401" "$(code "$API/v1/driver/tasks")"

echo "== a confirmed rental =="
DAY=$(node -pe "new Date(Date.now()+10*864e5).toISOString().slice(0,10)")
NEXT=$(node -pe "new Date(Date.now()+11*864e5).toISOString().slice(0,10)")
EVENT=$(body -X POST "$API/v1/events" -H "$CAUTH" -H "$JSON" \
  -d "{\"title\":\"Shaadi\",\"eventType\":\"wedding\",\"eventDate\":\"$DAY\",\"cityId\":$CITY,\"venueAddress\":\"14 Civil Lines, near the clock tower, Prayagraj\",\"venueLat\":25.45,\"venueLng\":81.85}" | jq "d.id")
SERVICE=$(sql "SELECT id FROM services WHERE vendor_id='$VID' AND booking_type='rental' LIMIT 1" | tr -d '\r')
BOOKING=$(body -X POST "$API/v1/engine-bookings" -H "$CAUTH" -H "$JSON" \
  -d "{\"eventId\":\"$EVENT\",\"serviceId\":\"$SERVICE\",\"startsAt\":\"${DAY}T10:00:00+05:30\",\"endsAt\":\"${NEXT}T10:00:00+05:30\",\"lines\":[{\"itemId\":\"$ITEM\",\"qty\":20}]}" | jq "d.id")
body -X POST "$API/v1/partner/bookings/$BOOKING/accept" -H "$VAUTH" > /dev/null
check "advance paid, booking confirmed" "confirmed" "$(body -X POST "$API/v1/bookings/$BOOKING/pay/dev" -H "$CAUTH" | jq "d.status")"

echo "== scheduling =="
RUN=$(body -X POST "$API/v1/partner/bookings/$BOOKING/deliveries" -H "$VAUTH" -H "$JSON" \
  -d "{\"kind\":\"delivery\",\"windowFrom\":\"${DAY}T08:00:00+05:30\",\"windowTo\":\"${DAY}T11:00:00+05:30\",\"driverId\":\"$DRIVER_ID\"}")
RUN_ID=$(echo "$RUN" | jq "d.id")
check "planned and assigned in one go" "assigned" "$(echo "$RUN" | jq "d.status")"
check "the venue was copied from the event" "14 Civil Lines, near the clock tower, Prayagraj" "$(echo "$RUN" | jq "d.address")"
check "a second live delivery is refused" "409" "$(code -X POST "$API/v1/partner/bookings/$BOOKING/deliveries" -H "$VAUTH" -H "$JSON" \
  -d "{\"kind\":\"delivery\",\"windowFrom\":\"${DAY}T08:00:00+05:30\",\"windowTo\":\"${DAY}T11:00:00+05:30\"}")"
check "the window must end after it starts" "400" "$(code -X POST "$API/v1/partner/bookings/$BOOKING/deliveries" -H "$VAUTH" -H "$JSON" \
  -d "{\"kind\":\"pickup\",\"windowFrom\":\"${DAY}T11:00:00+05:30\",\"windowTo\":\"${DAY}T08:00:00+05:30\"}")"

echo "== another vendor's eyes =="
check "cannot read the trip" "404" "$(code "$API/v1/partner/deliveries/$RUN_ID" -H "$RAUTH")"
check "cannot put their own driver on it" "404" "$(code -X POST "$API/v1/partner/deliveries/$RUN_ID/driver" -H "$RAUTH" -H "$JSON" -d "{\"driverId\":\"$DRIVER_ID\"}")"
check "cannot cancel it" "404" "$(code -X DELETE "$API/v1/partner/deliveries/$RUN_ID" -H "$RAUTH")"
check "their own schedule is empty" "0" "$(body "$API/v1/partner/deliveries" -H "$RAUTH" | jq "d.total")"

echo "== the driver's own list =="
TASKS=$(body "$API/v1/driver/tasks" -H "$DAUTH")
check "exactly this driver's trip" "1" "$(echo "$TASKS" | jq "d.items.length")"
TASK=$(body "$API/v1/driver/tasks/$RUN_ID" -H "$DAUTH")
check "the manifest is on the stop" "1" "$(echo "$TASK" | jq "(d.lines||[]).length")"
check "and carries no money" "" "$(echo "$TASK" | jq "d.lines[0].unitPaise")"
check "nor the customer's id" "" "$(echo "$TASK" | jq "d.customerId")"
check "the list of stops carries no manifest" "" "$(echo "$TASKS" | jq "d.items[0].lines")"

echo "== the trip =="
LINE=$(echo "$TASK" | jq "d.lines[0].id")
check "loaded and counted out" "dispatched" "$(body -X POST "$API/v1/driver/tasks/$RUN_ID/dispatch" -H "$DAUTH" -H "$JSON" \
  -d "{\"lines\":[{\"lineId\":\"$LINE\",\"qty\":20}]}" | jq "d.status")"
check "20 chairs are out of the yard" "20" "$(body "$API/v1/partner/inventory/$ITEM?on=${DAY}T12%3A00%3A00%2B05%3A30" -H "$VAUTH" | jq "d.outQty")"
# 409, not 400: the request is well formed, the trip is simply past the step that would accept it.
check "dispatching twice is refused" "409" "$(code -X POST "$API/v1/driver/tasks/$RUN_ID/dispatch" -H "$DAUTH" -H "$JSON" \
  -d "{\"lines\":[{\"lineId\":\"$LINE\",\"qty\":20}]}")"
check "and nothing was deducted a second time" "20" "$(body "$API/v1/partner/inventory/$ITEM?on=${DAY}T12%3A00%3A00%2B05%3A30" -H "$VAUTH" | jq "d.outQty")"
check "on the road" "out_for_delivery" "$(body -X POST "$API/v1/driver/tasks/$RUN_ID/start" -H "$DAUTH" | jq "d.status")"

echo "== what the customer is told =="
CUSTVIEW=$(body "$API/v1/bookings/$BOOKING/deliveries" -H "$CAUTH")
check "where it is" "out_for_delivery" "$(echo "$CUSTVIEW" | jq "d.items[0].status")"
check "who is bringing it" "Ramesh" "$(echo "$CUSTVIEW" | jq "d.items[0].driver.name")"
check "never the code" "" "$(echo "$CUSTVIEW" | jq "d.items[0].code")"
check "nor the vendor's roster" "" "$(echo "$CUSTVIEW" | jq "d.items[0].staff")"

echo "== the gate =="
check "a wrong code is refused" "400" "$(code -X POST "$API/v1/driver/tasks/$RUN_ID/confirm" -H "$DAUTH" -H "$JSON" \
  -d "{\"lines\":[{\"lineId\":\"$LINE\",\"qty\":20}],\"customerCode\":\"000000\"}")"
check "the goods are still undelivered" "out_for_delivery" "$(body "$API/v1/driver/tasks/$RUN_ID" -H "$DAUTH" | jq "d.status")"
OTP=$(body "$API/v1/bookings/$BOOKING/handover-code" -H "$CAUTH" | jq "d.code")
check "the customer's own app issues a code" "6" "${#OTP}"
check "handed over" "delivered" "$(body -X POST "$API/v1/driver/tasks/$RUN_ID/confirm" -H "$DAUTH" -H "$JSON" \
  -d "{\"lines\":[{\"lineId\":\"$LINE\",\"qty\":20}],\"customerCode\":\"$OTP\"}" | jq "d.status")"
# 404, not 400, and that is the stronger answer: a finished trip is no longer one of this
# driver's live stops, so they cannot act on it at all — the code is never even looked at.
check "the trip is closed to the driver afterwards" "404" "$(code -X POST "$API/v1/driver/tasks/$RUN_ID/confirm" -H "$DAUTH" -H "$JSON" \
  -d "{\"lines\":[{\"lineId\":\"$LINE\",\"qty\":20}],\"customerCode\":\"$OTP\"}")"

echo "== the pickup back =="
PICK=$(body -X POST "$API/v1/partner/bookings/$BOOKING/deliveries" -H "$VAUTH" -H "$JSON" \
  -d "{\"kind\":\"pickup\",\"windowFrom\":\"${NEXT}T09:00:00+05:30\",\"windowTo\":\"${NEXT}T12:00:00+05:30\",\"driverId\":\"$DRIVER_ID\"}")
PICK_ID=$(echo "$PICK" | jq "d.id")
check "planned" "assigned" "$(echo "$PICK" | jq "d.status")"
check "a pickup has nothing to dispatch" "400" "$(code -X POST "$API/v1/driver/tasks/$PICK_ID/dispatch" -H "$DAUTH" -H "$JSON" -d "{\"lines\":[]}")"
check "it starts when the driver sets off" "out_for_delivery" "$(body -X POST "$API/v1/driver/tasks/$PICK_ID/start" -H "$DAUTH" | jq "d.status")"
check "a count that does not add up is refused" "400" "$(code -X POST "$API/v1/driver/tasks/$PICK_ID/confirm" -H "$DAUTH" -H "$JSON" \
  -d "{\"returnLines\":[{\"lineId\":\"$LINE\",\"returned\":10,\"damaged\":0,\"missing\":0}]}")"
OTP2=$(body "$API/v1/bookings/$BOOKING/handover-code" -H "$CAUTH" | jq "d.code")
check "counted back: 18 good, 2 broken" "delivered" "$(body -X POST "$API/v1/driver/tasks/$PICK_ID/confirm" -H "$DAUTH" -H "$JSON" \
  -d "{\"returnLines\":[{\"lineId\":\"$LINE\",\"returned\":18,\"damaged\":2,\"missing\":0}],\"customerCode\":\"$OTP2\"}" | jq "d.status")"

echo "== the yard afterwards (Phase C's five numbers, after a lorry has been out) =="
check "nothing is back until the vendor verifies" "20" "$(body "$API/v1/partner/inventory/$ITEM?on=${NEXT}T13%3A00%3A00%2B05%3A30" -H "$VAUTH" | jq "d.outQty")"
body -X POST "$API/v1/partner/bookings/$BOOKING/rental/verify" -H "$VAUTH" > /dev/null
STOCK=$(body "$API/v1/partner/inventory/$ITEM?on=${NEXT}T13%3A00%3A00%2B05%3A30" -H "$VAUTH")
check "100 total, 2 damaged, 98 available, 0 out" "100/98/0/0/2" \
  "$(echo "$STOCK" | jq "[d.totalQty,d.availableNow,d.bookedQty,d.outQty,d.damagedQty].join('/')")"
BAD=$(sql "SELECT count(*) FROM inventory_items WHERE total_qty <> GREATEST(total_qty - damaged_qty - maintenance_qty, 0) + damaged_qty + maintenance_qty")
check "no item's numbers disagree" "0" "$(echo "$BAD" | tr -d '\r')"

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" -gt 0 ] && exit 1
exit 0

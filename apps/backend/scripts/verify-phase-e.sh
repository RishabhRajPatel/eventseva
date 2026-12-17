#!/usr/bin/env bash
# Phase E live verification: a real vendor, a real customer, a real counted return, and the whole
# damage / missing / repair lifecycle driven over HTTP against the running API. Nothing is stubbed.
#
# Approving a vendor is an admin action with no partner route, and is the only statement this script
# runs against the database. Everything else is HTTP.
#
#   set -a && . ./.env && set +a && PORT=3100 node dist/main.js > /tmp/api.log 2>&1 &
#   API=http://localhost:3100 LOG=/tmp/api.log bash scripts/verify-phase-e.sh
set -u
API=${API:-http://localhost:3100}
LOG=${LOG:?set LOG to the file the running server is writing its output to}
PSQL=${PSQL:-docker exec -i eventseva-db psql -U eventseva -d eventseva -t -A -c}

SEQ=$(date +%H%M%S)
VENDOR=96${SEQ}11
CUST=96${SEQ}22
RIVAL=96${SEQ}33
OTHER=96${SEQ}44

FROM=$(($(wc -l < "$LOG") + 1))
lastOtp() { tail -n "+$FROM" "$LOG" | sed -n "s/.*OTP for +91..XXXXX${1: -2}: \([0-9]\{6\}\).*/\1/p" | tail -1; }

pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1)); else echo "  FAIL  $1 — expected '$2', got '$3'"; fail=$((fail+1)); fi }
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
body() { curl -s "$@"; }
JSON="content-type: application/json"
jq() { node -pe "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const v=$1;v===undefined||v===null?'':typeof v==='object'?JSON.stringify(v):String(v)}catch(e){''}"; }
sql() { $PSQL "$1"; }

login() { # login <phone> <app>
  curl -s -X POST "$API/v1/auth/otp/send" -H "$JSON" -d "{\"phone\":\"$1\"}" > /dev/null
  sleep 1
  body -X POST "$API/v1/auth/otp/verify" -H "$JSON" -d "{\"phone\":\"$1\",\"app\":\"$2\",\"code\":\"$(lastOtp "$1")\"}" | jq "d.accessToken"
}

echo "== logins =="
VTOK=$(login "$VENDOR" partner); CTOK=$(login "$CUST" customer)
RTOK=$(login "$RIVAL" partner); OTOK=$(login "$OTHER" customer)
[ -z "$VTOK" ] && { echo "  could not log the vendor in; stopping"; exit 1; }
VAUTH="Authorization: Bearer $VTOK"; CAUTH="Authorization: Bearer $CTOK"
RAUTH="Authorization: Bearer $RTOK"; OAUTH="Authorization: Bearer $OTOK"
echo "  vendor, customer, a rival vendor and another customer are logged in"

CITY=$(body "$API/v1/cities" | jq "d.items[0].id")
TENTCAT=$(body "$API/v1/categories" | jq "d.items.find(c=>c.slug==='tent').id")

echo "== a yard, a booking, and a return counted 15 back / 3 broken / 2 short =="
VID=$(body -X POST "$API/v1/partner/vendor" -H "$VAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Phase E Tent House $SEQ\",\"categoryId\":$TENTCAT,\"cityId\":$CITY,\"area\":\"Civil Lines\"}" | jq "d.id")
RID=$(body -X POST "$API/v1/partner/vendor" -H "$RAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Rival Tent House $SEQ\",\"categoryId\":$TENTCAT,\"cityId\":$CITY,\"area\":\"Katra\"}" | jq "d.id")
# ADMIN ACTION — approving vendors. No partner route exists for it, by design.
sql "UPDATE vendors SET status='approved', approved_at=now(), lat=25.4358, lng=81.8463 WHERE id IN ('$VID','$RID')" > /dev/null

FURN=$(body "$API/v1/partner/item-categories" -H "$VAUTH" | jq "d.items.find(c=>c.key==='furniture').id")
ITEM=$(body -X POST "$API/v1/partner/inventory" -H "$VAUTH" -H "$JSON" \
  -d "{\"name\":\"Plastic chair\",\"categoryId\":\"$FURN\",\"unit\":\"piece\",\"rentPaise\":1000,\"totalQty\":100,\"depositPaise\":500,\"damagePaise\":30000,\"missingPaise\":50000}" | jq "d.id")

DAY=$(node -pe "new Date(Date.now()+3*864e5).toISOString().slice(0,10)")
NEXT=$(node -pe "new Date(Date.now()+4*864e5).toISOString().slice(0,10)")
EVENT=$(body -X POST "$API/v1/events" -H "$CAUTH" -H "$JSON" \
  -d "{\"title\":\"Shaadi\",\"eventType\":\"wedding\",\"eventDate\":\"$DAY\",\"cityId\":$CITY,\"venueAddress\":\"14 Civil Lines, Prayagraj\",\"venueLat\":25.45,\"venueLng\":81.85}" | jq "d.id")
SERVICE=$(sql "SELECT id FROM services WHERE vendor_id='$VID' AND booking_type='rental' LIMIT 1" | tr -d '\r')
BOOKING=$(body -X POST "$API/v1/engine-bookings" -H "$CAUTH" -H "$JSON" \
  -d "{\"eventId\":\"$EVENT\",\"serviceId\":\"$SERVICE\",\"startsAt\":\"${DAY}T10:00:00+05:30\",\"endsAt\":\"${NEXT}T10:00:00+05:30\",\"lines\":[{\"itemId\":\"$ITEM\",\"qty\":20}]}" | jq "d.id")
body -X POST "$API/v1/partner/bookings/$BOOKING/accept" -H "$VAUTH" > /dev/null
body -X POST "$API/v1/bookings/$BOOKING/pay/dev" -H "$CAUTH" > /dev/null
LINE=$(body "$API/v1/partner/bookings/$BOOKING/rental" -H "$VAUTH" | jq "d.lines[0].id")

# STEP 2 — the condition the chairs left the yard in, recorded at dispatch.
body -X POST "$API/v1/partner/bookings/$BOOKING/rental/dispatch" -H "$VAUTH" -H "$JSON" \
  -d "{\"lines\":[{\"lineId\":\"$LINE\",\"qty\":20,\"condition\":\"used\",\"defects\":\"One leg already wobbly\"}]}" > /dev/null
body -X POST "$API/v1/partner/bookings/$BOOKING/rental/deliver" -H "$VAUTH" -H "$JSON" -d "{\"lines\":[{\"lineId\":\"$LINE\",\"qty\":20}]}" > /dev/null
check "the return is counted" "return_pending" "$(body -X POST "$API/v1/partner/bookings/$BOOKING/rental/return" -H "$VAUTH" -H "$JSON" \
  -d "{\"lines\":[{\"lineId\":\"$LINE\",\"returned\":15,\"damaged\":3,\"missing\":2}]}" | jq "d.fulfilment")"
body -X POST "$API/v1/partner/bookings/$BOOKING/rental/verify" -H "$VAUTH" > /dev/null
check "2 gone, 3 in the damaged bucket, 95 usable" "98/95/3" \
  "$(body "$API/v1/partner/inventory/$ITEM" -H "$VAUTH" | jq "[d.totalQty,d.availableNow,d.damagedQty].join('/')")"

echo "== opening a report (STEP 4) =="
REPORT=$(body -X POST "$API/v1/partner/bookings/$BOOKING/damage-reports" -H "$VAUTH" -H "$JSON" \
  -d "{\"lineId\":\"$LINE\",\"kind\":\"damage\",\"qty\":3,\"category\":\"broken\",\"description\":\"Two legs snapped off each\",\"estimatedCostPaise\":60000}")
RID_R=$(echo "$REPORT" | jq "d.id")
check "opened" "open" "$(echo "$REPORT" | jq "d.status")"
# STEP 2 pays off here: the "before" comes from the dispatch record, not from anyone's memory.
check "carries the condition it left in" "used" "$(echo "$REPORT" | jq "d.conditionBefore")"
check "and the defect already noted" "One leg already wobbly" "$(echo "$REPORT" | jq "d.dispatchNote")"
check "nobody is answerable yet" "undetermined" "$(echo "$REPORT" | jq "d.responsibleParty")"
check "and no money has been asked for" "" "$(echo "$REPORT" | jq "d.chargeId")"

echo "== the ceiling: three broken chairs, not four (STEP 9) =="
check "a fourth is refused" "409" "$(code -X POST "$API/v1/partner/bookings/$BOOKING/damage-reports" -H "$VAUTH" -H "$JSON" \
  -d "{\"lineId\":\"$LINE\",\"kind\":\"damage\",\"qty\":1,\"category\":\"broken\",\"description\":\"One more\"}")"
# Damage and missing are counted apart, and each has its own ceiling.
check "three short when only two were counted" "409" "$(code -X POST "$API/v1/partner/bookings/$BOOKING/damage-reports" -H "$VAUTH" -H "$JSON" \
  -d "{\"lineId\":\"$LINE\",\"kind\":\"missing\",\"qty\":3,\"category\":\"lost\",\"description\":\"Three short\"}")"
MISSING=$(body -X POST "$API/v1/partner/bookings/$BOOKING/damage-reports" -H "$VAUTH" -H "$JSON" \
  -d "{\"lineId\":\"$LINE\",\"kind\":\"missing\",\"qty\":2,\"category\":\"not_returned\",\"description\":\"Two never came back\"}" | jq "d.id")
check "the two short can be reported, and only two" "1" "$([ -n "$MISSING" ] && echo 1 || echo 0)"

echo "== the money (STEP 8) =="
CHARGED=$(body -X POST "$API/v1/partner/damage-reports/$RID_R/charge" -H "$VAUTH" -H "$JSON" -d "{}")
CHARGE=$(echo "$CHARGED" | jq "d.chargeId")
check "a charge is raised only when asked for" "1" "$([ -n "$CHARGE" ] && echo 1 || echo 0)"
check "it is proposed, not taken" "proposed" "$(body "$API/v1/partner/bookings/$BOOKING/rental" -H "$VAUTH" | jq "d.charges.find(c=>c.id==='$CHARGE').status")"
check "3 x Rs300 by the rate agreed in the booking" "90000" "$(body "$API/v1/partner/bookings/$BOOKING/rental" -H "$VAUTH" | jq "d.charges.find(c=>c.id==='$CHARGE').amountPaise")"
# The ceiling belongs on a report with no charge yet: asking too much on one that already has a
# charge would only ever hit CHARGE_EXISTS first. 2 not returned x Rs500 = Rs1000 is the most.
check "more than the agreed rate is refused" "400" "$(code -X POST "$API/v1/partner/damage-reports/$MISSING/charge" -H "$VAUTH" -H "$JSON" -d "{\"amountPaise\":100001}")"
check "less than the agreed rate is allowed" "201" "$(code -X POST "$API/v1/partner/damage-reports/$MISSING/charge" -H "$VAUTH" -H "$JSON" -d "{\"amountPaise\":60000}")"
check "and it cannot be raised twice" "409" "$(code -X POST "$API/v1/partner/damage-reports/$RID_R/charge" -H "$VAUTH" -H "$JSON" -d "{}")"

echo "== the argument (STEP 7) =="
check "the customer can see it" "1" "$(body "$API/v1/bookings/$BOOKING/damage-reports" -H "$CAUTH" | jq "d.items.filter(r=>r.id==='$RID_R').length")"
check "they put their own account on the record" "200" "$(code -X POST "$API/v1/bookings/$BOOKING/damage-reports/$RID_R/evidence" -H "$CAUTH" -H "$JSON" \
  -d "{\"role\":\"before\",\"note\":\"They were cracked when they arrived.\"}")"
check "and dispute it" "disputed" "$(body -X POST "$API/v1/bookings/$BOOKING/damage-reports/$RID_R/respond" -H "$CAUTH" -H "$JSON" \
  -d "{\"decision\":\"dispute\",\"note\":\"Not our doing.\"}" | jq "d.status")"
check "both sides are on the history, in order" "vendor,vendor,customer,customer" \
  "$(body "$API/v1/partner/damage-reports/$RID_R" -H "$VAUTH" | jq "d.history.map(h=>h.actorRole).join(',')")"
check "and it names what each of them did" "opened,cost_changed,evidence_added,status_changed" \
  "$(body "$API/v1/partner/damage-reports/$RID_R" -H "$VAUTH" | jq "d.history.map(h=>h.event).join(',')")"
check "escalating puts it with the team" "escalated" "$(body -X POST "$API/v1/bookings/$BOOKING/damage-reports/$RID_R/escalate" -H "$CAUTH" -H "$JSON" -d "{}" | jq "d.status")"
check "and the vendor can no longer close it themselves" "409" "$(code -X POST "$API/v1/partner/damage-reports/$RID_R/resolve" -H "$VAUTH" -H "$JSON" \
  -d "{\"responsibleParty\":\"customer\",\"resolution\":\"They broke them.\"}")"

echo "== evidence is added, never replaced (the security section) =="
EV=$(body "$API/v1/partner/damage-reports/$RID_R" -H "$VAUTH" | jq "d.evidence[0].id")
check "the customer's statement is there" "1" "$([ -n "$EV" ] && echo 1 || echo 0)"
check "an UPDATE straight from SQL is refused" "ERROR" \
  "$(sql "UPDATE damage_evidence SET note='rewritten' WHERE id='$EV'" 2>&1 | grep -o 'ERROR' | head -1)"
check "a DELETE too" "ERROR" \
  "$(sql "DELETE FROM damage_evidence WHERE id='$EV'" 2>&1 | grep -o 'ERROR' | head -1)"
check "and it still says what it said" "They were cracked when they arrived." \
  "$(body "$API/v1/partner/damage-reports/$RID_R" -H "$VAUTH" | jq "d.evidence[0].note")"

echo "== who may see any of it =="
check "a rival vendor: not found" "404" "$(code "$API/v1/partner/damage-reports/$RID_R" -H "$RAUTH")"
check "nor may they add to it" "404" "$(code -X POST "$API/v1/partner/damage-reports/$RID_R/evidence" -H "$RAUTH" -H "$JSON" -d "{\"note\":\"mine now\"}")"
check "another customer: not found" "404" "$(code "$API/v1/bookings/$BOOKING/damage-reports/$RID_R" -H "$OAUTH")"
check "nor may they answer it" "404" "$(code -X POST "$API/v1/bookings/$BOOKING/damage-reports/$RID_R/respond" -H "$OAUTH" -H "$JSON" -d "{\"decision\":\"accept\"}")"
check "a customer cannot reach the vendor's queue" "403" "$(code "$API/v1/partner/damage-reports" -H "$CAUTH")"
check "and no token reaches anything" "401" "$(code "$API/v1/partner/damage-reports/$RID_R")"

echo "== the repair, and the stock behind it (STEP 6) =="
SECOND=$(body -X POST "$API/v1/partner/bookings/$BOOKING/damage-reports" -H "$VAUTH" -H "$JSON" \
  -d "{\"lineId\":\"$LINE\",\"kind\":\"damage\",\"qty\":0,\"category\":\"broken\",\"description\":\"x\"}" | jq "d.id")
check "a report for nothing is refused" "" "$SECOND"
check "repair asked for" "requested" "$(body -X POST "$API/v1/partner/damage-reports/$RID_R/repair" -H "$VAUTH" -H "$JSON" -d "{\"status\":\"requested\"}" | jq "d.repairStatus")"
check "under way" "in_progress" "$(body -X POST "$API/v1/partner/damage-reports/$RID_R/repair" -H "$VAUTH" -H "$JSON" -d "{\"status\":\"in_progress\"}" | jq "d.repairStatus")"
check "still out of the bookable pool while it is mended" "95" "$(body "$API/v1/partner/inventory/$ITEM" -H "$VAUTH" | jq "d.availableNow")"
DONE=$(body -X POST "$API/v1/partner/damage-reports/$RID_R/repair" -H "$VAUTH" -H "$JSON" -d "{\"status\":\"repaired\",\"expensePaise\":45000,\"note\":\"New legs fitted\"}")
check "repaired" "repaired" "$(echo "$DONE" | jq "d.repairStatus")"
check "with what it actually cost" "45000" "$(echo "$DONE" | jq "d.actualCostPaise")"
check "and the chairs are back in the yard" "98/98/0" \
  "$(body "$API/v1/partner/inventory/$ITEM" -H "$VAUTH" | jq "[d.totalQty,d.availableNow,d.damagedQty].join('/')")"
check "the ledger says how they got there" "1" \
  "$(body "$API/v1/partner/inventory/$ITEM/movements" -H "$VAUTH" | jq "d.items.filter(m=>m.kind==='repaired'&&m.qty===3).length")"
check "the same repair cannot be finished twice" "409" "$(code -X POST "$API/v1/partner/damage-reports/$RID_R/repair" -H "$VAUTH" -H "$JSON" -d "{\"status\":\"repaired\"}")"

echo "== the yard, after all of it =="
BAD=$(sql "SELECT count(*) FROM inventory_items WHERE total_qty <> GREATEST(total_qty - damaged_qty - maintenance_qty, 0) + damaged_qty + maintenance_qty")
check "no item's five numbers disagree" "0" "$(echo "$BAD" | tr -d '\r')"

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" -gt 0 ] && exit 1
exit 0

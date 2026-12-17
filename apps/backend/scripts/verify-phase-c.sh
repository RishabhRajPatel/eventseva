#!/usr/bin/env bash
# Phase C live verification: a real partner, a real OTP read from the server's own log, and the new
# stock endpoints exercised over HTTP against the running API. Nothing is stubbed.
#
# Needs a server already running with its output captured to a file, because the OTP is read back
# out of that log exactly as a user would read it from an SMS:
#
#   set -a && . ./.env && set +a && PORT=3100 node dist/main.js > /tmp/api.log 2>&1 &
#   API=http://localhost:3100 LOG=/tmp/api.log bash scripts/verify-phase-c.sh
set -u
API=${API:-http://localhost:3100}
LOG=${LOG:?set LOG to the file the running server is writing its output to}
# A fresh pair of numbers each run: asking again for a code the server has already sent is refused
# by its own resend cooldown, and the script would then read a stale code out of the log.
SEQ=$(date +%H%M%S)
PHONE=${1:-98$SEQ 21}
PHONE=${PHONE// /}
OTHER=98${SEQ}22

# Only lines this run produced: the log masks the number to its first two and last two digits, so an
# earlier run's code for a different phone can look like this one's. Everything before now is skipped.
FROM=$(( $(wc -l < "$LOG") + 1 ))
# The log carries ANSI colour, so the six digits are matched exactly rather than "everything after
# the colon", which would swallow the escape that follows and send a code two digits too long.
lastCode() { tail -n "+$FROM" "$LOG" | sed -n "s/.*OTP for +91..XXXXX${1: -2}: \([0-9]\{6\}\).*/\1/p" | tail -1; }

pass=0; fail=0
check() { # check <label> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1));
  else echo "  FAIL  $1 — expected $2, got $3"; fail=$((fail+1)); fi
}
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
body() { curl -s "$@"; }

echo "== login =="
curl -s -X POST "$API/v1/auth/otp/send" -H 'content-type: application/json' \
  -d "{\"phone\":\"$PHONE\"}" > /dev/null
sleep 1
OTP=$(lastCode "$PHONE")
echo "  code from the server log: $OTP"
TOK=$(body -X POST "$API/v1/auth/otp/verify" -H 'content-type: application/json' \
  -d "{\"phone\":\"$PHONE\",\"app\":\"partner\",\"code\":\"$OTP\"}" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).accessToken||''")
if [ -z "$TOK" ]; then echo "  could not log in; stopping"; exit 1; fi
AUTH="Authorization: Bearer $TOK"
JSON="content-type: application/json"
echo "  token issued"

echo "== authentication =="
check "summary without a token"            401 "$(code $API/v1/partner/inventory/summary)"
check "stock move without a token"         401 "$(code -X POST $API/v1/partner/inventory/00000000-0000-4000-8000-000000000000/stock -H "$JSON" -d '{"action":"add","qty":1}')"

echo "== the vendor and an item =="
CITY=$(body $API/v1/cities | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items[0].id")
CAT=$(body $API/v1/categories | node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')).items; (j.find(c=>c.slug==='tent')||j.find(c=>c.bookingType==='rental')||j[0]).id")
V=$(body -X POST "$API/v1/partner/vendor" -H "$AUTH" -H "$JSON" \
  -d "{\"businessName\":\"Phase C Tent House\",\"categoryId\":$CAT,\"cityId\":$CITY,\"area\":\"Civil Lines\"}")
echo "  vendor: $(echo "$V" | head -c 120)"
ICAT=$(body "$API/v1/partner/item-categories" -H "$AUTH" | node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')).items||[]; (j.find(c=>c.key==='furniture')||j[0]||{}).id||''")
NAME="Phase C chair $(date +%s)"
ITEM=$(body -X POST "$API/v1/partner/inventory" -H "$AUTH" -H "$JSON" \
  -d "{\"name\":\"$NAME\",\"categoryId\":\"$ICAT\",\"unit\":\"piece\",\"rentPaise\":1000,\"totalQty\":100,\"depositPaise\":500,\"damagePaise\":30000}")
ID=$(echo "$ITEM" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).id||''")
if [ -z "$ID" ]; then echo "  could not create an item: $ITEM"; exit 1; fi
echo "  item $ID"
check "new item is all available"          "100|0|0|0|0" "$(echo "$ITEM" | node -pe "const i=JSON.parse(require('fs').readFileSync(0,'utf8'));[i.totalQty,i.availableNow===100?0:1,i.bookedQty,i.damagedQty,i.maintenanceQty].join('|')")"

echo "== stock actions =="
five() { body "$API/v1/partner/inventory/$ID" -H "$AUTH" | node -pe "const i=JSON.parse(require('fs').readFileSync(0,'utf8'));[i.totalQty,i.availableNow,i.bookedQty,i.outQty,i.damagedQty,i.maintenanceQty].join('/')"; }
move() { body -X POST "$API/v1/partner/inventory/$ID/stock" -H "$AUTH" -H "$JSON" -d "$1"; }
mcode() { code -X POST "$API/v1/partner/inventory/$ID/stock" -H "$AUTH" -H "$JSON" -d "$1"; }

move '{"action":"add","qty":20,"note":"Bought 20 more"}' > /dev/null
check "add 20"                             "120/120/0/0/0/0" "$(five)"
move '{"action":"damage","qty":8,"note":"Legs cracked"}' > /dev/null
check "damage 8"                           "120/112/0/0/8/0" "$(five)"
move '{"action":"maintenance","qty":5,"note":"Washing"}' > /dev/null
check "maintenance 5"                      "120/107/0/0/8/5" "$(five)"
move '{"action":"repair","qty":3,"note":"Welded"}' > /dev/null
check "repair 3"                           "120/110/0/0/5/5" "$(five)"
move '{"action":"service","qty":5,"note":"Back from the wash"}' > /dev/null
check "service 5"                          "120/115/0/0/5/0" "$(five)"
move '{"action":"write_off","qty":5,"note":"Beyond repair"}' > /dev/null
check "write off 5 damaged"                "115/115/0/0/0/0" "$(five)"
move '{"action":"adjust","totalQty":110,"note":"Counted the yard"}' > /dev/null
check "recount to 110"                     "110/110/0/0/0/0" "$(five)"

echo "== what the server refuses =="
check "repair more than is damaged"        409 "$(mcode '{"action":"repair","qty":1}')"
check "service more than is out"           409 "$(mcode '{"action":"service","qty":1}')"
check "write off with no damaged stock"    409 "$(mcode '{"action":"write_off","qty":1,"note":"Scrap"}')"
# The shape is checked before the stock is: a one-character reason never reaches the yard at all.
check "a one-character reason"             400 "$(mcode '{"action":"write_off","qty":1,"note":"x"}')"
check "recount with no reason"             400 "$(mcode '{"action":"adjust","totalQty":90}')"
check "write-off with no reason"           400 "$(mcode '{"action":"write_off","qty":1}')"
check "negative quantity"                  400 "$(mcode '{"action":"add","qty":-5}')"
check "zero quantity"                      400 "$(mcode '{"action":"add","qty":0}')"
check "fractional quantity"                400 "$(mcode '{"action":"add","qty":1.5}')"
check "an action that does not exist"      400 "$(mcode '{"action":"melt","qty":1}')"
check "stock untouched by all of that"     "110/110/0/0/0/0" "$(five)"

echo "== the invariant =="
check "total = available + booked + out + damaged + maintenance" true \
  "$(body "$API/v1/partner/inventory/$ID" -H "$AUTH" | node -pe "const i=JSON.parse(require('fs').readFileSync(0,'utf8')); String(i.totalQty === i.availableNow + i.bookedQty + i.outQty + i.damagedQty + i.maintenanceQty)")"

echo "== the dashboard =="
S=$(body "$API/v1/partner/inventory/summary" -H "$AUTH")
check "summary adds up"                    true "$(echo "$S" | node -pe "const t=JSON.parse(require('fs').readFileSync(0,'utf8')).totals; String(t.totalQty === t.availableQty + t.bookedQty + t.outQty + t.damagedQty + t.maintenanceQty)")"
check "summary says which moment"          true "$(echo "$S" | node -pe "String(!!JSON.parse(require('fs').readFileSync(0,'utf8')).asOf)")"
check "summary honours ?on"                200 "$(code "$API/v1/partner/inventory/summary?on=2026-12-25T12:00:00%2B05:30" -H "$AUTH")"
check "summary refuses a bad ?on"          400 "$(code "$API/v1/partner/inventory/summary?on=whenever" -H "$AUTH")"
check "utilisation answers"                200 "$(code "$API/v1/partner/inventory/$ID/utilisation" -H "$AUTH")"

echo "== the history =="
H=$(body "$API/v1/partner/inventory/$ID/movements?limit=3" -H "$AUTH")
check "paged, 3 at a time"                 3 "$(echo "$H" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.length")"
check "has more"                           true "$(echo "$H" | node -pe "String(JSON.parse(require('fs').readFileSync(0,'utf8')).hasMore)")"
check "every row says what it was and became" true \
  "$(echo "$H" | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')).items; String(r.every(m=>m.prevQty!==null&&m.newQty!==null&&Math.abs(m.newQty-m.prevQty)===m.qty))")"
CUR=$(echo "$H" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).nextCursor||''")
P2=$(body "$API/v1/partner/inventory/$ID/movements?limit=3&cursor=$(node -pe "encodeURIComponent(process.argv[1])" "$CUR")" -H "$AUTH")
check "page 2 repeats nothing from page 1" true \
  "$(node -pe "const a=JSON.parse(process.argv[1]).items.map(x=>x.id), b=JSON.parse(process.argv[2]).items.map(x=>x.id); String(!a.some(id=>b.includes(id)))" "$H" "$P2")"
check "a made-up cursor is refused"        400 "$(code "$API/v1/partner/inventory/$ID/movements?cursor=nonsense" -H "$AUTH")"
check "limit 0 refused"                    400 "$(code "$API/v1/partner/inventory/$ID/movements?limit=0" -H "$AUTH")"
check "limit 500 refused"                  400 "$(code "$API/v1/partner/inventory/$ID/movements?limit=500" -H "$AUTH")"

echo "== another vendor's eyes =="
curl -s -X POST "$API/v1/auth/otp/send" -H "$JSON" -d "{\"phone\":\"$OTHER\"}" > /dev/null
sleep 1
O=$(lastCode "$OTHER")
OTOK=$(body -X POST "$API/v1/auth/otp/verify" -H "$JSON" -d "{\"phone\":\"$OTHER\",\"app\":\"partner\",\"code\":\"$O\"}" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).accessToken||''")
OAUTH="Authorization: Bearer $OTOK"
OV=$(body -X POST "$API/v1/partner/vendor" -H "$OAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Rival Tent House $(date +%s)\",\"categoryId\":$CAT,\"cityId\":$CITY,\"area\":\"Katra\"}")
# The rival has to be a real vendor with a real yard of their own, or every 404 below would be the
# trivial one a vendorless account gets and would prove nothing about reaching someone else's stock.
check "the rival is a vendor in their own right" true "$(echo "$OV" | node -pe "String(!!JSON.parse(require('fs').readFileSync(0,'utf8')).id)")"
body -X POST "$API/v1/partner/inventory" -H "$OAUTH" -H "$JSON" \
  -d "{\"name\":\"Rival chair $(date +%s)\",\"categoryId\":\"$ICAT\",\"unit\":\"piece\",\"rentPaise\":1000,\"totalQty\":7}" > /dev/null
check "cannot read the item"               404 "$(code "$API/v1/partner/inventory/$ID" -H "$OAUTH")"
check "cannot move its stock"              404 "$(code -X POST "$API/v1/partner/inventory/$ID/stock" -H "$OAUTH" -H "$JSON" -d '{"action":"add","qty":500}')"
check "cannot recount it to zero"          404 "$(code -X POST "$API/v1/partner/inventory/$ID/stock" -H "$OAUTH" -H "$JSON" -d '{"action":"adjust","totalQty":0,"note":"gone"}')"
check "cannot read its history"            404 "$(code "$API/v1/partner/inventory/$ID/movements" -H "$OAUTH")"
check "their summary holds only their own" 7 "$(body "$API/v1/partner/inventory/summary" -H "$OAUTH" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).totals.totalQty")"
check "and the stock is still there"       "110/110/0/0/0/0" "$(five)"

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" = 0 ]

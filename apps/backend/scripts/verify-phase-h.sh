#!/usr/bin/env bash
# Phase H live verification: admin intelligence driven over HTTP against the running API.
#
# A real super admin, a real finance admin, a real support admin, a real verifier, a real vendor and
# a real customer — every admin logged in through the real login with a real TOTP code. Nothing is
# stubbed.
#
# Three questions run through all of it:
#
#   * does the detector find what it should, and — more importantly — leave alone what it should?
#   * do the three revenue bases stay apart, and do the parts add up to the whole?
#   * can anything here be reached, or rewritten, by somebody who should not be able to?
#
# Statements that go to the database rather than over HTTP, and only these:
#   * creating the admin accounts and their 2FA secrets — there is no self-service admin signup, by
#     design, and `pnpm create-admin` is the only other way in;
#   * marking the step-up window open, which is what entering a fresh 2FA code in the panel does;
#   * manufacturing the behaviour the fraud rules look for (failed payments, vendor cancellations),
#     which otherwise needs a month of real traffic;
#   * moving an event into the past, because revenue is reckoned on the day of the event and the
#     API will not — and should not — let anybody book a wedding for last Tuesday;
#   * reading rows back to check the API did what it said.
#
#   set -a && . ./.env && set +a && PORT=3100 \
#     AUTH_RATE_LIMIT_PER_MIN=10000 RATE_LIMIT_PER_MIN=10000 \
#     OTP_MAX_PER_IP_PER_HOUR=100 OTP_MAX_PER_IP_PER_DAY=100 \
#     BOOKING_SWEEP_SEC=0 \
#     node dist/main.js > /tmp/api.log 2>&1 &
#   API=http://localhost:3100 LOG=/tmp/api.log bash scripts/verify-phase-h.sh
#
# `BOOKING_SWEEP_SEC=0` also switches off the hourly detector, so the only scans are the ones this
# script asks for. The raised rate limits are for the harness and not for the feature — the same
# reasoning Phase F's and Phase G's scripts set out at length. Nothing below tests rate limiting,
# except the campaign limit in Module 5, which is a product rule rather than a transport one.
set -u
API=${API:-http://localhost:3100}
LOG=${LOG:?set LOG to the file the running server is writing its output to}
PSQL=${PSQL:-docker exec -i eventseva-db psql -U eventseva -d eventseva -t -A -c}

SEQ=$(date +%H%M%S)
VENDOR=97${SEQ}11
CUST=97${SEQ}22
CUST2=97${SEQ}33

FROM=$(($(wc -l < "$LOG") + 1))
lastOtp() { tail -n "+$FROM" "$LOG" | sed -n "s/.*OTP for +91..XXXXX${1: -2}: \([0-9]\{6\}\).*/\1/p" | tail -1; }

pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1)); else echo "  FAIL  $1 — expected '$2', got '$3'"; fail=$((fail+1)); fi }
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
body() { curl -s "$@"; }
JSON="content-type: application/json"
jq() { node -pe "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const v=$1;v===undefined||v===null?'':typeof v==='object'?JSON.stringify(v):String(v)}catch(e){''}"; }
sql() { $PSQL "$1" | tr -d '\r'; }

daysOn() { node -pe "new Date(Date.now()+330*60000+$1*864e5).toISOString().slice(0,10)"; }

login() { # login <phone> <app>
  curl -s -X POST "$API/v1/auth/otp/send" -H "$JSON" -d "{\"phone\":\"$1\"}" > /dev/null
  sleep 1
  body -X POST "$API/v1/auth/otp/verify" -H "$JSON" -d "{\"phone\":\"$1\",\"app\":\"$2\",\"code\":\"$(lastOtp "$1")\"}" | jq "d.accessToken"
}

# The hash and the code come from the server's own compiled helpers rather than a second
# implementation here: a harness that rolled its own scrypt format or its own RFC 6238 would be
# testing the harness, and would go quietly wrong the day either of them changed.
adminLogin() { # adminLogin <role>
  local role=$1 email="h$1-$SEQ@eventseva.test"
  local secret hash totp token ims
  secret=$(node -e "console.log(require('./dist/admin/totp').newTotpSecret())")
  hash=$(node -e "require('./dist/admin/password').hashPassword('correct horse battery').then(h => console.log(h))")
  sql "INSERT INTO admin_users (email, password_hash, totp_secret, role) VALUES ('$email', '$hash', '$secret', '$role')" > /dev/null
  totp=$(node -e "console.log(require('./dist/admin/totp').totpAt('$secret'))")
  token=$(body -X POST "$API/v1/admin/login" -H "$JSON" \
    -d "{\"email\":\"$email\",\"password\":\"correct horse battery\",\"totp\":\"$totp\"}" | jq "d.accessToken")
  [ -z "$token" ] && { echo ""; return; }
  ims=$(node -pe "JSON.parse(Buffer.from('$token'.split('.')[1],'base64url').toString()).ims")
  sql "UPDATE admin_users SET step_up_until = now() + interval '1 day', step_up_session = $ims WHERE email = '$email'" > /dev/null
  echo "$token"
}

echo "== logins =="
VTOK=$(login "$VENDOR" partner); CTOK=$(login "$CUST" customer); C2TOK=$(login "$CUST2" customer)
[ -z "$VTOK" ] && { echo "  could not log the vendor in; stopping"; exit 1; }
SUP=$(adminLogin super); FIN=$(adminLogin finance); SPT=$(adminLogin support); VER=$(adminLogin verifier)
[ -z "$SUP" ] && { echo "  could not log the super admin in; stopping"; exit 1; }
VAUTH="Authorization: Bearer $VTOK"; CAUTH="Authorization: Bearer $CTOK"; C2AUTH="Authorization: Bearer $C2TOK"
UAUTH="Authorization: Bearer $SUP"; FAUTH="Authorization: Bearer $FIN"; SAUTH="Authorization: Bearer $SPT"; RAUTH="Authorization: Bearer $VER"
echo "  a vendor, two customers, and super / finance / support / verifier admins are logged in"

CITY=$(body "$API/v1/cities" | jq "d.items[0].id")
DJCAT=$(body "$API/v1/categories" | jq "d.items.find(c=>c.slug==='dj').id")

# A vendor with a service, approved, so bookings can actually be made against them.
VID=$(body -X POST "$API/v1/partner/vendor" -H "$VAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Phase H DJ $SEQ\",\"categoryId\":$DJCAT,\"cityId\":$CITY,\"area\":\"Civil Lines\"}" | jq "d.id")
sql "UPDATE vendors SET status='approved', approved_at=now() WHERE id='$VID'" > /dev/null
SVC=$(body -X POST "$API/v1/partner/services" -H "$VAUTH" -H "$JSON" \
  -d "{\"title\":\"Wedding DJ\",\"pricePaise\":1500000,\"unit\":\"per_event\"}" | jq "d.id")

mkBooking() { # mkBooking <token> <daysOut> <pay>
  local ev bid
  ev=$(body -X POST "$API/v1/events" -H "Authorization: Bearer $1" -H "$JSON" \
    -d "{\"title\":\"Shaadi\",\"eventType\":\"wedding\",\"eventDate\":\"$(daysOn "$2")\",\"cityId\":$CITY}" | jq "d.id")
  bid=$(body -X POST "$API/v1/bookings" -H "Authorization: Bearer $1" -H "$JSON" \
    -d "{\"eventId\":\"$ev\",\"vendorId\":\"$VID\",\"serviceId\":\"$SVC\",\"slot\":\"night\"}" | jq "d.id")
  body -X POST "$API/v1/partner/bookings/$bid/accept" -H "$VAUTH" > /dev/null
  [ "$3" = "pay" ] && body -X POST "$API/v1/bookings/$bid/pay/dev" -H "Authorization: Bearer $1" > /dev/null
  echo "$bid"
}

echo "== MODULE 1 — fraud detection =="
check "the rule catalogue is published, not hidden" "8" "$(body "$API/v1/admin/risk/rules" -H "$SAUTH" | jq "d.rules.length")"
check "and every rule says when it fires" "true" \
  "$(body "$API/v1/admin/risk/rules" -H "$SAUTH" | jq "d.rules.every(r=>typeof r.fires==='string'&&r.fires.length>5)")"

B_ORD=$(mkBooking "$CTOK" 25 pay)
CID=$(sql "SELECT id FROM users WHERE phone='+91$CUST'")
body -X POST "$API/v1/admin/risk/scan" -H "$UAUTH" > /dev/null
# Scoped to the people this run created. A development database keeps whatever earlier runs left
# behind, so "the detector found nothing anywhere" would be a claim about the database rather
# than about this booking.
check "an ordinary booking raises nothing against the customer" "0" \
  "$(body "$API/v1/admin/risk/signals?kind=user" -H "$SAUTH" | jq "d.items.filter(x=>x.subjectId==='$CID').length")"
check "nor against the vendor" "0" \
  "$(body "$API/v1/admin/risk/signals?kind=vendor" -H "$SAUTH" | jq "d.items.filter(x=>x.subjectId==='$VID').length")"
check "and opens no case for either" "0" \
  "$(body "$API/v1/admin/risk/cases?live=true" -H "$SAUTH" | jq "d.items.filter(c=>c.subjectId==='$CID'||c.subjectId==='$VID').length")"

# Five declined payments on one account in a day: the documented threshold.
B_FAIL=$(mkBooking "$C2TOK" 26 no)
sql "INSERT INTO payments (booking_id, type, amount_paise, razorpay_order_id, status)
     SELECT '$B_FAIL','advance',1000,'order_h${SEQ}_'||g,'failed' FROM generate_series(1,5) g" > /dev/null
body -X POST "$API/v1/admin/risk/scan" -H "$UAUTH" > /dev/null
C2ID=$(sql "SELECT id FROM users WHERE phone='+91$CUST2'")
check "five declined payments in a day is noticed" "1" \
  "$(body "$API/v1/admin/risk/signals?rule=payment_failures" -H "$SAUTH" | jq "d.items.filter(s=>s.subjectId==='$C2ID').length")"
check "and the evidence is counts, not somebody's phone number" "false" \
  "$(body "$API/v1/admin/risk/signals?rule=payment_failures" -H "$SAUTH" | jq "JSON.stringify(d.items).includes('$CUST2')")"
check "a second scan in the same hour counts nothing twice" "0" \
  "$(body -X POST "$API/v1/admin/risk/scan" -H "$UAUTH" | jq "d.signalsNew")"

# Three vendor cancellations of confirmed bookings in a month.
for d in 27 28 29; do
  B=$(mkBooking "$CTOK" "$d" pay)
  sql "UPDATE bookings SET status='cancelled_by_vendor', updated_at=now() WHERE id='$B'" > /dev/null
done
body -X POST "$API/v1/admin/risk/scan" -H "$UAUTH" > /dev/null
check "a vendor who keeps cancelling is noticed" "1" \
  "$(body "$API/v1/admin/risk/signals?kind=vendor" -H "$SAUTH" | jq "d.items.filter(s=>s.subjectId==='$VID'&&s.rule==='vendor_cancellations').length")"

# Enough points to cross the review threshold.
sql "INSERT INTO risk_signals (subject_kind, subject_id, rule, score, severity, window_from, window_to, evidence)
     VALUES ('vendor','$VID','inventory_manipulation',20,'high',now()-interval '7 days',now(),'{\"corrections\":14}')
     ON CONFLICT DO NOTHING" > /dev/null
body -X POST "$API/v1/admin/risk/scan" -H "$UAUTH" > /dev/null
CASE=$(body "$API/v1/admin/risk/cases?live=true" -H "$SAUTH" | jq "(d.items.find(c=>c.subjectId==='$VID')||{}).id")
check "crossing the threshold opens a case" "true" "$([ -n "$CASE" ] && echo true || echo false)"
check "and only one, however often the detector runs" "1" \
  "$(body -X POST "$API/v1/admin/risk/scan" -H "$UAUTH" | jq "d.casesOpened===0?1:0")"
check "the case carries the evidence it was opened on" "true" \
  "$(body "$API/v1/admin/risk/cases/$CASE" -H "$SAUTH" | jq "d.signals.length>=2")"
check "and names who it is about, without their phone number" "true" \
  "$(body "$API/v1/admin/risk/cases/$CASE" -H "$SAUTH" | jq "d.subject.name.includes('Phase H')&&!JSON.stringify(d.subject).includes('$VENDOR')")"

# Counted before any decision is taken: this script cancelled three bookings itself a moment ago,
# to make the vendor-cancellation rule fire, so "zero cancellations" would be measuring the harness.
# What matters is that *deciding the case* changes none of these numbers.
BEFORE_CANCELLED=$(sql "SELECT count(*) FROM bookings WHERE vendor_id='$VID' AND status='cancelled_by_vendor'")
BEFORE_HELD=$(sql "SELECT count(*) FROM payouts WHERE vendor_id='$VID' AND status='held'")

check "an investigation can be opened" "investigating" \
  "$(body -X POST "$API/v1/admin/risk/cases/$CASE/investigate" -H "$SAUTH" | jq "d.status")"
check "and closed with a reason" "cleared" \
  "$(body -X POST "$API/v1/admin/risk/cases/$CASE/clear" -H "$SAUTH" -H "$JSON" -d '{"note":"Called them; a van broke down."}' | jq "d.status")"
check "a closed case cannot be quietly re-decided" "409" \
  "$(code -X POST "$API/v1/admin/risk/cases/$CASE/action-taken" -H "$SAUTH" -H "$JSON" -d '{"note":"Actually blocked."}')"
check "and the first answer still stands" "Called them; a van broke down." \
  "$(body "$API/v1/admin/risk/cases/$CASE" -H "$SAUTH" | jq "d.resolution")"
check "every step is in the history, in order" "opened,investigating,cleared" \
  "$(body "$API/v1/admin/risk/cases/$CASE" -H "$SAUTH" | jq "d.events.map(e=>e.event).join(',')")"

echo "== the line Module 1 must not cross =="
check "deciding a case did not suspend the vendor" "approved" "$(sql "SELECT status FROM vendors WHERE id='$VID'")"
check "nor block the customer" "f" "$(sql "SELECT is_blocked FROM users WHERE id='$C2ID'")"
check "nor cancel anything that was not already cancelled" "$BEFORE_CANCELLED" \
  "$(sql "SELECT count(*) FROM bookings WHERE vendor_id='$VID' AND status='cancelled_by_vendor'")"
check "nor hold a payout" "$BEFORE_HELD" "$(sql "SELECT count(*) FROM payouts WHERE vendor_id='$VID' AND status='held'")"
check "case history cannot be rewritten from SQL" "ERROR" \
  "$($PSQL "UPDATE risk_case_events SET note='nothing happened' WHERE case_id='$CASE'" 2>&1 | grep -o 'ERROR' | head -1)"
check "nor deleted" "ERROR" \
  "$($PSQL "DELETE FROM risk_case_events WHERE case_id='$CASE'" 2>&1 | grep -o 'ERROR' | head -1)"

echo "== MODULE 2 — revenue =="
# Revenue is reckoned on the event day, so give it an event that has happened.
B_DONE=$(mkBooking "$CTOK" 30 pay)
sql "UPDATE bookings SET day = current_date - 3, status='completed' WHERE id='$B_DONE'" > /dev/null
sql "UPDATE events SET event_date = current_date - 3 WHERE id=(SELECT event_id FROM bookings WHERE id='$B_DONE')" > /dev/null

REV=$(body "$API/v1/admin/revenue" -H "$FAUTH")
AMT=$(sql "SELECT amount_paise FROM bookings WHERE id='$B_DONE'")
COMM=$(sql "SELECT commission_paise FROM bookings WHERE id='$B_DONE'")
PAID=$(sql "SELECT COALESCE(sum(amount_paise),0) FROM payments WHERE booking_id='$B_DONE' AND status='paid'")
check "gross booking value is the whole booking, on the event day" "true" \
  "$(echo "$REV" | jq "d.money.grossBookingValuePaise>=$AMT")"
# Reconciliation rather than comparison: the figure has to equal the payments it is derived from.
# (Comparing it against one booking only held on an empty database — this script pays several
# advances, and every one of them is collected today.)
CASH=$(sql "SELECT COALESCE(sum(amount_paise),0) FROM payments WHERE status IN ('paid','refunded') AND type <> 'refund'
            AND paid_at >= (current_date - 29) AND paid_at < (current_date + 1)")
check "collected reconciles against the payments it came from" "true" \
  "$(echo "$REV" | jq "d.money.capturedPaise===$CASH")"
check "and the balance on an unpaid-in-full booking was not collected" "true" \
  "$(echo "$REV" | jq "$PAID < $AMT")"
check "platform income is commission less funded discounts, plus promotions" "true" \
  "$(echo "$REV" | jq "d.money.recognisedIncomePaise===d.money.commissionEarnedPaise+d.money.featuredPaise-d.money.couponDiscountPaise")"
check "and each figure says which basis it is on" "event-day,cash" \
  "$(echo "$REV" | jq "[d.basis.grossBookingValuePaise,d.basis.capturedPaise].join(',')")"
check "a delivered booking's commission is earned" "true" "$(echo "$REV" | jq "d.money.commissionEarnedPaise>=$COMM")"

# A booking that is confirmed but has not happened: a forecast, never income.
B_SOON=$(mkBooking "$CTOK" 31 pay)
sql "UPDATE bookings SET day = current_date - 1 WHERE id='$B_SOON'" > /dev/null
sql "UPDATE events SET event_date = current_date - 1 WHERE id=(SELECT event_id FROM bookings WHERE id='$B_SOON')" > /dev/null
REV2=$(body "$API/v1/admin/revenue" -H "$FAUTH")
SOON_COMM=$(sql "SELECT commission_paise FROM bookings WHERE id='$B_SOON'")
EARNED_BEFORE=$(echo "$REV" | jq "d.money.commissionEarnedPaise")
check "a confirmed booking adds to the forecast" "true" \
  "$(echo "$REV2" | jq "d.money.commissionExpectedPaise>=$SOON_COMM")"
check "and not a paisa to earned income" "true" \
  "$(echo "$REV2" | jq "d.money.commissionEarnedPaise===$EARNED_BEFORE")"
check "the category breakdown adds up to the whole" "true" \
  "$(echo "$REV2" | jq "d.byCategory.reduce((s,c)=>s+c.grossPaise,0)===d.money.grossBookingValuePaise")"
check "and so does the city breakdown" "true" \
  "$(echo "$REV2" | jq "d.byCity.reduce((s,c)=>s+c.grossPaise,0)===d.money.grossBookingValuePaise")"
check "a window with nothing in it says so, rather than 0%" "" \
  "$(body "$API/v1/admin/revenue?from=2020-01-01&to=2020-01-31" -H "$FAUTH" | jq "d.cancellations.vendorFailureRate")"
check "the future has no numbers" "400" "$(code "$API/v1/admin/revenue?from=$(daysOn 1)&to=$(daysOn 2)" -H "$FAUTH")"
check "revenue is finance's alone" "403" "$(code "$API/v1/admin/revenue" -H "$SAUTH")"

echo "== MODULE 7 — vendor performance =="
PERF=$(body "$API/v1/admin/performance/$VID" -H "$SAUTH")
check "a vendor's scorecard is returned" "true" "$(echo "$PERF" | jq "d.bookings>0")"
check "a rate with too small a sample is blank, not zero" "true" \
  "$(echo "$PERF" | jq "d.onTimeRate.value===null&&d.onTimeRate.enough===false")"
check "and it says how far off a real figure is" "true" "$(echo "$PERF" | jq "d.onTimeRate.min>0")"
check "the raw counts are still there, because they are facts" "true" \
  "$(echo "$PERF" | jq "typeof d.cancelledByVendor==='number'")"
check "the list and the detail page agree" "true" \
  "$(body "$API/v1/admin/performance" -H "$SAUTH" | jq "(d.items.find(v=>v.id==='$VID')||{}).bookings===$(echo "$PERF" | jq 'd.bookings')")"
check "a window with no bookings gets blanks, not zeros" "true" \
  "$(body "$API/v1/admin/performance/$VID?from=2020-01-01&to=2020-01-31" -H "$SAUTH" | jq "d.bookings===0&&typeof d.note==='string'")"
check "performance is not a verifier's business" "403" "$(code "$API/v1/admin/performance" -H "$RAUTH")"

echo "== MODULE 3 — cities =="
check "a city shows what it holds before anybody closes it" "true" \
  "$(body "$API/v1/admin/cities/$CITY" -H "$UAUTH" | jq "d.counts.liveVendors>=1&&d.counts.upcoming>=0")"
check "with no coverage rows, a city is open for everything" "true" \
  "$(body "$API/v1/admin/cities/$CITY" -H "$UAUTH" | jq "d.restricted===false&&d.coverage.every(c=>c.covered)")"
check "coverage can be narrowed to one category" "true" \
  "$(body -X PUT "$API/v1/admin/cities/$CITY/categories" -H "$UAUTH" -H "$JSON" -d "{\"categoryIds\":[$DJCAT]}" | jq "d.restricted===true")"
check "and an empty list clears it rather than closing the city" "false" \
  "$(body -X PUT "$API/v1/admin/cities/$CITY/categories" -H "$UAUTH" -H "$JSON" -d '{"categoryIds":[]}' | jq "d.restricted")"
check "a category that does not exist is refused" "400" \
  "$(code -X PUT "$API/v1/admin/cities/$CITY/categories" -H "$UAUTH" -H "$JSON" -d '{"categoryIds":[999999]}')"
check "the vendors in a city are listed" "true" \
  "$(body "$API/v1/admin/cities/$CITY/vendors" -H "$UAUTH" | jq "d.items.some(v=>v.id==='$VID')")"
check "and the bookings" "true" "$(body "$API/v1/admin/cities/$CITY/bookings" -H "$UAUTH" | jq "d.items.length>0")"
check "a city with history is never deleted" "409" "$(code -X DELETE "$API/v1/admin/cities/$CITY" -H "$UAUTH")"
check "and it says to deactivate instead" "true" \
  "$(body -X DELETE "$API/v1/admin/cities/$CITY" -H "$UAUTH" | jq "d.error.message.includes('Deactivate it instead')")"
NEWCITY=$(body -X POST "$API/v1/admin/cities" -H "$UAUTH" -H "$JSON" -d "{\"name\":\"Testpur $SEQ\",\"nameHi\":\"टेस्टपुर\",\"state\":\"UP\"}" | jq "d.id")
check "a city nothing points at can go" "200" "$(code -X DELETE "$API/v1/admin/cities/$NEWCITY" -H "$UAUTH")"
check "cities are a super admin's" "403" "$(code "$API/v1/admin/cities/$CITY" -H "$SAUTH")"

echo "== MODULE 4 — categories =="
SUBCAT=$(body -X POST "$API/v1/admin/categories" -H "$UAUTH" -H "$JSON" \
  -d "{\"nameEn\":\"Sangeet DJ $SEQ\",\"nameHi\":\"संगीत डीजे\",\"icon\":\"dj\",\"defaultUnit\":\"per_event\",\"parentId\":$DJCAT}" | jq "d.id")
PARENT_TYPE=$(sql "SELECT booking_type FROM categories WHERE id=$DJCAT")
check "a subcategory inherits how its parent is booked" "$PARENT_TYPE" "$(sql "SELECT booking_type FROM categories WHERE id=$SUBCAT")"
check "a subcategory of a subcategory is refused" "400" \
  "$(code -X POST "$API/v1/admin/categories" -H "$UAUTH" -H "$JSON" \
     -d "{\"nameEn\":\"Deeper $SEQ\",\"nameHi\":\"गहरा\",\"icon\":\"dj\",\"defaultUnit\":\"per_event\",\"parentId\":$SUBCAT}")"
check "and refused by the database too" "ERROR" \
  "$($PSQL "INSERT INTO categories (slug,name_en,name_hi,icon,default_unit,parent_id) VALUES ('deep-$SEQ','D','D','dj','per_event',$SUBCAT)" 2>&1 | grep -o 'ERROR' | head -1)"
check "a subcategory may not set its own booking rules" "400" \
  "$(code -X PATCH "$API/v1/admin/categories/$SUBCAT" -H "$UAUTH" -H "$JSON" -d '{"bookingType":"rental"}')"
check "a parent cannot be hidden while its children are live" "409" \
  "$(code -X PATCH "$API/v1/admin/categories/$DJCAT" -H "$UAUTH" -H "$JSON" -d '{"isActive":false}')"
check "an image must be https" "400" \
  "$(code -X PATCH "$API/v1/admin/categories/$SUBCAT" -H "$UAUTH" -H "$JSON" -d '{"imageUrl":"http://x.test/a.jpg"}')"
check "a category vendors sell under is never deleted" "409" "$(code -X DELETE "$API/v1/admin/categories/$DJCAT" -H "$UAUTH")"
check "existing categories were not moved by any of this" "0" \
  "$(sql "SELECT count(*) FROM categories WHERE parent_id IS NOT NULL AND id <> $SUBCAT")"
check "and the vendor is still in the category they registered under" "$DJCAT" "$(sql "SELECT category_id FROM vendors WHERE id='$VID'")"
body -X DELETE "$API/v1/admin/categories/$SUBCAT" -H "$UAUTH" > /dev/null

echo "== MODULE 5 — announcements =="
# The campaign rate limit is a real product rule and is exercised deliberately further down. It is
# also platform-wide and rolling-daily, so a previous run of this script would use up today's
# allowance and this one could never send anything. Older sends are moved out of the window — the
# same kind of harness accommodation as the raised request limits, and for the same reason.
sql "UPDATE broadcasts SET sent_at = sent_at - interval '2 days' WHERE status = 'sent' AND sent_at > now() - interval '1 day'" > /dev/null
BC=$(body -X POST "$API/v1/admin/broadcasts" -H "$UAUTH" -H "$JSON" \
  -d "{\"titleEn\":\"New in town $SEQ\",\"titleHi\":\"शहर में नया\",\"bodyEn\":\"Catering vendors are now live.\",\"bodyHi\":\"कैटरिंग वेंडर अब उपलब्ध हैं।\",\"audience\":\"customers\"}" | jq "d.id")
check "a draft previews the real audience" "true" \
  "$(body "$API/v1/admin/broadcasts/$BC/preview" -H "$UAUTH" | jq "d.counts.reaches>=2&&d.counts.alreadySent===0")"
# Compared inside node rather than as a shell literal: Devanagari does not survive the round trip
# through a Windows console, and a test that fails on the terminal's encoding teaches nothing.
check "and shows both languages, each different from the other" "true" \
  "$(body "$API/v1/admin/broadcasts/$BC/preview" -H "$UAUTH" | jq "d.messages.hi.title!==d.messages.en.title&&d.messages.hi.title.length>3")"
sql "UPDATE users SET language='hi' WHERE phone='+91$CUST'" > /dev/null
check "sending reaches people" "sent" "$(body -X POST "$API/v1/admin/broadcasts/$BC/send" -H "$UAUTH" | jq "d.status")"
# The comparison happens in Postgres, where both sides are already UTF-8.
check "in the recipient's own language" "t" \
  "$(sql "SELECT (n.title = b.title_hi AND n.title <> b.title_en) FROM notifications n, broadcasts b
            WHERE n.user_id='$CID' AND n.kind='announcement' AND b.id='$BC' ORDER BY n.id DESC LIMIT 1")"
check "sending twice is refused" "409" "$(code -X POST "$API/v1/admin/broadcasts/$BC/send" -H "$UAUTH")"
check "and nobody was announced to twice" "1" \
  "$(sql "SELECT count(*) FROM notifications WHERE user_id='$CID' AND kind='announcement'")"
check "the delivery record cannot be edited" "ERROR" \
  "$($PSQL "DELETE FROM broadcast_recipients WHERE broadcast_id='$BC'" 2>&1 | grep -o 'ERROR' | head -1)"

# Consent.
body -X PATCH "$API/v1/me/notification-preferences" -H "$C2AUTH" -H "$JSON" -d '{"announcements":false}' > /dev/null
BC2=$(body -X POST "$API/v1/admin/broadcasts" -H "$UAUTH" -H "$JSON" \
  -d "{\"titleEn\":\"Second notice $SEQ\",\"titleHi\":\"दूसरी सूचना\",\"bodyEn\":\"Something else entirely.\",\"bodyHi\":\"कुछ और।\",\"audience\":\"customers\"}" | jq "d.id")
check "somebody who opted out is counted as missed, not reached" "true" \
  "$(body "$API/v1/admin/broadcasts/$BC2/preview" -H "$UAUTH" | jq "d.counts.optedOut>=1")"
sql "UPDATE broadcasts SET sent_at = sent_at - interval '20 minutes' WHERE id='$BC'" > /dev/null
body -X POST "$API/v1/admin/broadcasts/$BC2/send" -H "$UAUTH" > /dev/null
# Counted for this announcement, not for all time: they opted out after the first one had already
# arrived, which is right — consent takes effect from when it is given, and a message already
# delivered is not retrospectively undelivered.
check "and is not sent the next announcement" "0" \
  "$(sql "SELECT count(*) FROM broadcast_recipients WHERE broadcast_id='$BC2' AND user_id='$C2ID'")"
check "while somebody who did not opt out is" "1" \
  "$(sql "SELECT count(*) FROM broadcast_recipients WHERE broadcast_id='$BC2' AND user_id='$CID'")"
check "but still gets the service they signed up for" "true" \
  "$(sql "SELECT count(*) > 0 FROM notifications WHERE user_id='$C2ID' AND kind <> 'announcement'" | sed 's/^t$/true/;s/^f$/false/')"
check "two announcements minutes apart are refused" "429" \
  "$(code -X POST "$API/v1/admin/broadcasts/$(body -X POST "$API/v1/admin/broadcasts" -H "$UAUTH" -H "$JSON" -d "{\"titleEn\":\"Third $SEQ\",\"titleHi\":\"तीसरी\",\"bodyEn\":\"And again.\",\"bodyHi\":\"फिर से।\",\"audience\":\"customers\"}" | jq "d.id")/send" -H "$UAUTH")"
check "a message with two links is refused" "400" \
  "$(code -X POST "$API/v1/admin/broadcasts" -H "$UAUTH" -H "$JSON" \
     -d '{"titleEn":"Links","titleHi":"लिंक","bodyEn":"See https://a.in and https://b.in","bodyHi":"देखें https://a.in और https://b.in","audience":"customers"}')"
check "a sent announcement cannot be edited" "409" \
  "$(code -X PATCH "$API/v1/admin/broadcasts/$BC" -H "$UAUTH" -H "$JSON" -d '{"titleEn":"Changed"}')"
check "announcing is a super admin's alone" "403" "$(code "$API/v1/admin/broadcasts" -H "$FAUTH")"

echo "== MODULE 6 — the audit log =="
check "an admin logging in is on the record" "true" \
  "$(body "$API/v1/admin/audit?action=admin.login" -H "$UAUTH" | jq "d.items.some(r=>r.adminEmail==='hsuper-$SEQ@eventseva.test')")"
body -X POST "$API/v1/admin/login" -H "$JSON" -d "{\"email\":\"hsuper-$SEQ@eventseva.test\",\"password\":\"definitely-not-it\",\"totp\":\"000000\"}" > /dev/null
check "so is a failed attempt on a real account" "true" \
  "$(body "$API/v1/admin/audit?action=admin.login_failed" -H "$UAUTH" | jq "d.items.length>=1")"
check "and the password is not in the row" "false" \
  "$(body "$API/v1/admin/audit?action=admin.login_failed" -H "$UAUTH" | jq "JSON.stringify(d.items).includes('definitely-not-it')")"
RQ="h-verify-$SEQ"
body -X POST "$API/v1/admin/cities" -H "$UAUTH" -H "$JSON" -H "x-request-id: $RQ" \
  -d "{\"name\":\"Traceville $SEQ\",\"nameHi\":\"ट्रेस\",\"state\":\"UP\"}" > /dev/null
check "every audit row carries the request that caused it" "1" \
  "$(body "$API/v1/admin/audit?requestId=$RQ" -H "$UAUTH" | jq "d.items.length")"
check "and the caller got the same id back" "$RQ" \
  "$(curl -s -D - -o /dev/null "$API/v1/admin/audit" -H "$UAUTH" -H "x-request-id: $RQ" | sed -n 's/^[Xx]-[Rr]equest-[Ii]d: //p' | tr -d '\r')"
check "the audit log cannot be rewritten from SQL" "ERROR" \
  "$($PSQL "UPDATE admin_audit_log SET action='nothing.happened' WHERE action='city.create'" 2>&1 | grep -o 'ERROR' | head -1)"
check "nor deleted" "ERROR" \
  "$($PSQL "DELETE FROM admin_audit_log WHERE action='city.create'" 2>&1 | grep -o 'ERROR' | head -1)"
check "every kind of act the brief lists is recorded" "true" \
  "$(body "$API/v1/admin/audit" -H "$UAUTH" | jq "['admin.login','city.create','broadcast.send'].every(a=>d.items.some(r=>r.action===a))")"
check "reading it is a super admin's" "403" "$(code "$API/v1/admin/audit" -H "$FAUTH")"

echo "== MODULE 8 — the dashboard =="
check "the overview carries the risk counts" "true" \
  "$(body "$API/v1/admin/dashboard" -H "$SAUTH" | jq "typeof d.openRiskCases==='number'&&typeof d.riskSignals24h==='number'")"
check "and a city breakdown" "true" "$(body "$API/v1/admin/dashboard" -H "$SAUTH" | jq "Array.isArray(d.topCities)")"
check "but not who is under investigation" "false" \
  "$(body "$API/v1/admin/dashboard" -H "$SAUTH" | jq "JSON.stringify(d).includes('$C2ID')")"
check "recent admin activity stays behind the audit log's role" "403" "$(code "$API/v1/admin/dashboard/activity" -H "$SAUTH")"
check "and a super admin can read it" "true" \
  "$(body "$API/v1/admin/dashboard/activity" -H "$UAUTH" | jq "d.items.length>0")"

echo "== MODULE 9 — authorization, from the outside =="
check "no token: the risk queue" "401" "$(code "$API/v1/admin/risk/cases")"
check "no token: revenue" "401" "$(code "$API/v1/admin/revenue")"
check "no token: performance" "401" "$(code "$API/v1/admin/performance")"
check "no token: announcements" "401" "$(code "$API/v1/admin/broadcasts")"
check "no token: a city's detail" "401" "$(code "$API/v1/admin/cities/$CITY")"
check "a customer token reaches no admin route" "401" "$(code "$API/v1/admin/risk/cases" -H "$CAUTH")"
check "a vendor token reaches no admin route" "401" "$(code "$API/v1/admin/revenue" -H "$VAUTH")"
check "a verifier cannot read the risk queue" "403" "$(code "$API/v1/admin/risk/cases" -H "$RAUTH")"
check "support cannot re-run the detector" "403" "$(code -X POST "$API/v1/admin/risk/scan" -H "$SAUTH")"
check "finance cannot announce" "403" \
  "$(code -X POST "$API/v1/admin/broadcasts" -H "$FAUTH" -H "$JSON" -d '{"titleEn":"No","titleHi":"नहीं","bodyEn":"Nope at all","bodyHi":"नहीं जी","audience":"customers"}')"

echo "== what the database itself refuses =="
check "a second live case for one subject" "ERROR" \
  "$($PSQL "INSERT INTO risk_cases (subject_kind, subject_id, score, band) SELECT 'vendor','$VID',50,'medium' FROM generate_series(1,2)" 2>&1 | grep -o 'ERROR' | head -1)"
check "the same signal counted twice" "ERROR" \
  "$($PSQL "INSERT INTO risk_signals (subject_kind, subject_id, rule, score, severity, window_from, window_to)
            SELECT 'vendor','$VID','dup_h$SEQ',10,'low',date_trunc('hour',now()),now() FROM generate_series(1,2)" 2>&1 | grep -o 'ERROR' | head -1)"
check "a case closed without a reason" "ERROR" \
  "$($PSQL "INSERT INTO risk_cases (subject_kind, subject_id, score, band, status, closed_at) VALUES ('user','$C2ID',50,'medium','cleared',now())" 2>&1 | grep -o 'ERROR' | head -1)"
check "one person receiving one announcement twice" "ERROR" \
  "$($PSQL "INSERT INTO broadcast_recipients (broadcast_id, user_id) SELECT '$BC','$CID' FROM generate_series(1,1)" 2>&1 | grep -o 'ERROR' | head -1)"

echo "== Phase 3 and earlier phases were only ever read =="
check "no payout was invented by this phase" "0" \
  "$(sql "SELECT count(*) FROM payouts WHERE vendor_id='$VID' AND created_at > now() - interval '10 minutes' AND status='held'")"
check "no commission due was invented" "0" "$(sql "SELECT count(*) FROM commission_dues WHERE vendor_id='$VID'")"
check "no refund was started" "0" "$(sql "SELECT count(*) FROM refunds WHERE booking_id='$B_DONE'")"
check "and the completed booking still says what it always said" "$AMT" \
  "$(sql "SELECT amount_paise FROM bookings WHERE id='$B_DONE'")"

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" -gt 0 ] && exit 1
exit 0

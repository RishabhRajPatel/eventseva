#!/usr/bin/env bash
# Phase G live verification: admin business operations driven over HTTP against the running API.
# A real verifier, a real finance admin, a real support admin, a real vendor and a real customer —
# every role logged in through the real login, with real TOTP codes. Nothing is stubbed.
#
# Four statements go to the database rather than over HTTP, and only these four:
#   * creating the admin accounts and their 2FA secrets — there is no self-service admin signup,
#     by design, and `pnpm create-admin` is the only other way in;
#   * marking the step-up window open, which is what entering a fresh 2FA code in the panel does;
#   * putting a vendor into `pending`, which the Partner app does on submit and which needs a
#     complete profile this script has no reason to build;
#   * adding a second city, so the coupon's city restriction is exercised rather than skipped on a
#     one-city development database. Cities are a super-admin action with no finance route;
#   * reading rows back to check the API did what it said.
#
#   set -a && . ./.env && set +a && PORT=3100 \
#     AUTH_RATE_LIMIT_PER_MIN=10000 RATE_LIMIT_PER_MIN=10000 \
#     OTP_MAX_PER_IP_PER_HOUR=100 OTP_MAX_PER_IP_PER_DAY=100 \
#     BOOKING_SWEEP_SEC=0 \
#     node dist/main.js > /tmp/api.log 2>&1 &
#   API=http://localhost:3100 LOG=/tmp/api.log bash scripts/verify-phase-g.sh
#
# The raised limits are for the harness and not for the feature — the same reasoning as Phase F's
# script, which documents it at length. Nothing below tests rate limiting or the sweep.
set -u
API=${API:-http://localhost:3100}
LOG=${LOG:?set LOG to the file the running server is writing its output to}
PSQL=${PSQL:-docker exec -i eventseva-db psql -U eventseva -d eventseva -t -A -c}

SEQ=$(date +%H%M%S)
VENDOR=96${SEQ}11
CUST=96${SEQ}22

FROM=$(($(wc -l < "$LOG") + 1))
lastOtp() { tail -n "+$FROM" "$LOG" | sed -n "s/.*OTP for +91..XXXXX${1: -2}: \([0-9]\{6\}\).*/\1/p" | tail -1; }

pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1)); else echo "  FAIL  $1 — expected '$2', got '$3'"; fail=$((fail+1)); fi }
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
body() { curl -s "$@"; }
JSON="content-type: application/json"
jq() { node -pe "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const v=$1;v===undefined||v===null?'':typeof v==='object'?JSON.stringify(v):String(v)}catch(e){''}"; }
sql() { $PSQL "$1"; }

daysOn() { node -pe "new Date(Date.now()+330*60000+$1*864e5).toISOString().slice(0,10)"; }

login() { # login <phone> <app>
  curl -s -X POST "$API/v1/auth/otp/send" -H "$JSON" -d "{\"phone\":\"$1\"}" > /dev/null
  sleep 1
  body -X POST "$API/v1/auth/otp/verify" -H "$JSON" -d "{\"phone\":\"$1\",\"app\":\"$2\",\"code\":\"$(lastOtp "$1")\"}" | jq "d.accessToken"
}

# An admin, created the only way admins are created, and logged in with a real TOTP code.
#
# The hash and the code come from the server's **own** compiled helpers rather than from a second
# implementation in this script: a harness that rolled its own scrypt format or its own RFC 6238
# would be testing the harness, and would go quietly wrong the day either of them changed.
adminLogin() { # adminLogin <role>
  local role=$1 email="$1-$SEQ@eventseva.test"
  local secret hash totp token ims
  secret=$(node -e "console.log(require('./dist/admin/totp').newTotpSecret())")
  hash=$(node -e "require('./dist/admin/password').hashPassword('correct horse battery').then(h => console.log(h))")
  sql "INSERT INTO admin_users (email, password_hash, totp_secret, role) VALUES ('$email', '$hash', '$secret', '$role')" > /dev/null
  totp=$(node -e "console.log(require('./dist/admin/totp').totpAt('$secret'))")
  token=$(body -X POST "$API/v1/admin/login" -H "$JSON" \
    -d "{\"email\":\"$email\",\"password\":\"correct horse battery\",\"totp\":\"$totp\"}" | jq "d.accessToken")
  [ -z "$token" ] && { echo ""; return; }
  # The step-up window: exactly what entering a fresh 2FA code in the panel opens.
  ims=$(node -pe "JSON.parse(Buffer.from('$token'.split('.')[1],'base64url').toString()).ims")
  sql "UPDATE admin_users SET step_up_until = now() + interval '1 day', step_up_session = $ims WHERE email = '$email'" > /dev/null
  echo "$token"
}

echo "== logins =="
VTOK=$(login "$VENDOR" partner); CTOK=$(login "$CUST" customer)
[ -z "$VTOK" ] && { echo "  could not log the vendor in; stopping"; exit 1; }
FIN=$(adminLogin finance); VER=$(adminLogin verifier); SUP=$(adminLogin support)
[ -z "$FIN" ] && { echo "  could not log the finance admin in; stopping"; exit 1; }
VAUTH="Authorization: Bearer $VTOK"; CAUTH="Authorization: Bearer $CTOK"
FAUTH="Authorization: Bearer $FIN"; RAUTH="Authorization: Bearer $VER"; SAUTH="Authorization: Bearer $SUP"
echo "  a vendor, a customer, and finance / verifier / support admins are logged in"

CITY=$(body "$API/v1/cities" | jq "d.items[0].id")
DJCAT=$(body "$API/v1/categories" | jq "d.items.find(c=>c.slug==='dj').id")

echo "== MODULE 1 — vendor verification =="
VID=$(body -X POST "$API/v1/partner/vendor" -H "$VAUTH" -H "$JSON" \
  -d "{\"businessName\":\"Phase G DJ $SEQ\",\"categoryId\":$DJCAT,\"cityId\":$CITY,\"area\":\"Civil Lines\"}" | jq "d.id")
sql "UPDATE vendors SET status='pending' WHERE id='$VID'" > /dev/null

check "a verifier sees the application" "1" "$(body "$API/v1/admin/vendors/$VID" -H "$RAUTH" | jq "d.id==='$VID'?1:0")"
check "finance has no business in KYC" "403" "$(code "$API/v1/admin/vendors/$VID" -H "$FAUTH")"
check "asking for more is not a rejection" "draft" \
  "$(body -X POST "$API/v1/admin/vendors/$VID/request-info" -H "$RAUTH" -H "$JSON" -d "{\"reason\":\"Please upload the GST certificate\"}" | jq "d.status")"
check "and what was asked for is on the record" "Please upload the GST certificate" \
  "$(sql "SELECT info_requested FROM vendors WHERE id='$VID'" | tr -d '\r')"
sql "UPDATE vendors SET status='pending' WHERE id='$VID'" > /dev/null
check "approved" "approved" "$(body -X POST "$API/v1/admin/vendors/$VID/approve" -H "$RAUTH" | jq "d.status")"
check "the ask is cleared on approval" "" "$(sql "SELECT COALESCE(info_requested,'') FROM vendors WHERE id='$VID'" | tr -d '\r')"
check "the vendor is now public" "200" "$(code "$API/v1/vendors/$VID")"
check "suspended" "on_hold" \
  "$(body -X POST "$API/v1/admin/vendors/$VID/suspend" -H "$RAUTH" -H "$JSON" -d "{\"reason\":\"Repeated no-shows\"}" | jq "d.status")"
check "and hidden from customers" "404" "$(code "$API/v1/vendors/$VID")"
check "reactivated" "approved" "$(body -X POST "$API/v1/admin/vendors/$VID/reactivate" -H "$RAUTH" | jq "d.status")"
check "approving an approved vendor is refused" "409" "$(code -X POST "$API/v1/admin/vendors/$VID/approve" -H "$RAUTH")"
check "every decision is on the audit log" "vendor.request_info,vendor.approve,vendor.suspend,vendor.reactivate" \
  "$(sql "SELECT string_agg(action, ',' ORDER BY id) FROM admin_audit_log WHERE target_type='vendor' AND target_id='$VID'" | tr -d '\r')"

echo "== MODULE 2 — commission =="
SERVICE=$(body -X POST "$API/v1/partner/services" -H "$VAUTH" -H "$JSON" \
  -d "{\"title\":\"Wedding DJ\",\"pricePaise\":1500000,\"unit\":\"per_event\"}" | jq "d.id")
booking() { # booking <daysAhead>
  local ev
  ev=$(body -X POST "$API/v1/events" -H "$CAUTH" -H "$JSON" \
    -d "{\"title\":\"Shaadi\",\"eventType\":\"wedding\",\"eventDate\":\"$(daysOn "$1")\",\"cityId\":$CITY}" | jq "d.id")
  local id
  id=$(body -X POST "$API/v1/bookings" -H "$CAUTH" -H "$JSON" \
    -d "{\"eventId\":\"$ev\",\"vendorId\":\"$VID\",\"serviceId\":\"$SERVICE\",\"slot\":\"night\"}" | jq "d.id")
  body -X POST "$API/v1/partner/bookings/$id/accept" -H "$VAUTH" > /dev/null
  body -X POST "$API/v1/bookings/$id/pay/dev" -H "$CAUTH" > /dev/null
  echo "$id"
}

B_DEFAULT=$(booking 21)
check "with no rule, the platform setting prices it" "150000" "$(sql "SELECT commission_paise FROM bookings WHERE id='$B_DEFAULT'" | tr -d '\r')"
check "and the booking points at no rule" "" "$(sql "SELECT COALESCE(commission_rule_id::text,'') FROM bookings WHERE id='$B_DEFAULT'" | tr -d '\r')"

RULE=$(body -X POST "$API/v1/admin/commission/rules" -H "$FAUTH" -H "$JSON" \
  -d "{\"scope\":\"vendor\",\"vendorId\":\"$VID\",\"kind\":\"percent\",\"percent\":20,\"note\":\"Phase G check\"}" | jq "d.id")
check "a vendor rate is published" "1" "$([ -n "$RULE" ] && echo 1 || echo 0)"
B_RULED=$(booking 22)
check "the next booking is charged by it" "300000" "$(sql "SELECT commission_paise FROM bookings WHERE id='$B_RULED'" | tr -d '\r')"
check "and says which rule charged it" "$RULE" "$(sql "SELECT commission_rule_id FROM bookings WHERE id='$B_RULED'" | tr -d '\r')"
check "an overlapping rate for the same vendor is refused" "409" \
  "$(code -X POST "$API/v1/admin/commission/rules" -H "$FAUTH" -H "$JSON" \
    -d "{\"scope\":\"vendor\",\"vendorId\":\"$VID\",\"kind\":\"percent\",\"percent\":5}")"
check "a rate above the advance is refused" "400" \
  "$(code -X POST "$API/v1/admin/commission/rules" -H "$FAUTH" -H "$JSON" -d "{\"scope\":\"platform\",\"kind\":\"percent\",\"percent\":90}")"
check "a backdated rate is refused" "400" \
  "$(code -X POST "$API/v1/admin/commission/rules" -H "$FAUTH" -H "$JSON" \
    -d "{\"scope\":\"platform\",\"kind\":\"percent\",\"percent\":5,\"effectiveFrom\":\"$(node -pe 'new Date(Date.now()-864e5).toISOString()')\"}")"

echo "== the rule the module exists for: history does not move =="
body -X POST "$API/v1/admin/commission/rules/$RULE/close" -H "$FAUTH" -H "$JSON" -d "{}" > /dev/null
body -X POST "$API/v1/admin/commission/rules" -H "$FAUTH" -H "$JSON" \
  -d "{\"scope\":\"vendor\",\"vendorId\":\"$VID\",\"kind\":\"percent\",\"percent\":5}" > /dev/null
check "the earlier booking still says what it was charged" "300000" "$(sql "SELECT commission_paise FROM bookings WHERE id='$B_RULED'" | tr -d '\r')"
check "and still points at the rule that charged it" "$RULE" "$(sql "SELECT commission_rule_id FROM bookings WHERE id='$B_RULED'" | tr -d '\r')"
B_NEW=$(booking 23)
check "a booking taken now is charged the new rate" "75000" "$(sql "SELECT commission_paise FROM bookings WHERE id='$B_NEW'" | tr -d '\r')"
check "the closed rule still shows what it charged" "1" \
  "$(body "$API/v1/admin/commission/rules" -H "$FAUTH" | jq "d.items.find(r=>r.id==='$RULE').bookingsCharged")"
check "support cannot read the rates" "403" "$(code "$API/v1/admin/commission/rules" -H "$SAUTH")"
check "a vendor token reaches nothing" "401" "$(code "$API/v1/admin/commission/rules" -H "$VAUTH")"

echo "== MODULE 3 — disputes =="
DISPUTE=$(body -X POST "$API/v1/bookings/$B_DEFAULT/disputes" -H "$CAUTH" -H "$JSON" \
  -d "{\"kind\":\"service\",\"subject\":\"They arrived three hours late\",\"details\":\"The DJ reached at 11pm for an 8pm start.\"}" | jq "d.id")
check "a customer can raise one" "open" "$(body "$API/v1/admin/dispute-cases/$DISPUTE" -H "$SAUTH" | jq "d.status")"
check "the vendor can see it and answer" "200" \
  "$(code -X POST "$API/v1/partner/disputes/$DISPUTE/evidence" -H "$VAUTH" -H "$JSON" -d "{\"note\":\"We were held up at the previous venue.\"}")"
check "support can put it under review" "under_review" "$(body -X POST "$API/v1/admin/dispute-cases/$DISPUTE/review" -H "$SAUTH" | jq "d.status")"
body -X POST "$API/v1/admin/dispute-cases/$DISPUTE/note" -H "$SAUTH" -H "$JSON" -d "{\"note\":\"Third complaint about this vendor\",\"internal\":true}" > /dev/null
check "an internal note is hidden from the customer" "0" \
  "$(body "$API/v1/bookings/$B_DEFAULT/disputes/$DISPUTE" -H "$CAUTH" | jq "d.events.filter(e=>e.internal).length")"
check "and from the vendor" "0" "$(body "$API/v1/partner/disputes/$DISPUTE" -H "$VAUTH" | jq "d.events.filter(e=>e.internal).length")"
check "but the team sees it" "1" "$(body "$API/v1/admin/dispute-cases/$DISPUTE" -H "$SAUTH" | jq "d.events.filter(e=>e.internal).length")"
check "asking for evidence notifies the vendor" "200" \
  "$(code -X POST "$API/v1/admin/dispute-cases/$DISPUTE/request-evidence" -H "$SAUTH" -H "$JSON" -d "{\"from\":\"vendor\",\"note\":\"Send the route log for that evening.\"}")"
DEC=$(body -X POST "$API/v1/admin/dispute-cases/$DISPUTE/resolve" -H "$SAUTH" -H "$JSON" \
  -d "{\"decision\":\"customer\",\"note\":\"Vendor confirmed the delay.\"}")
check "resolved, with the decision on the record" "customer" "$(echo "$DEC" | jq "d.decision")"
check "and the history says what happened, in order" "opened,evidence_added,status_changed,note,evidence_requested,decided" \
  "$(echo "$DEC" | jq "d.events.map(e=>e.event).join(',')")"
check "a decided case cannot be decided again" "409" \
  "$(code -X POST "$API/v1/admin/dispute-cases/$DISPUTE/resolve" -H "$SAUTH" -H "$JSON" -d "{\"decision\":\"vendor\",\"note\":\"again\"}")"
check "the history cannot be rewritten from SQL" "ERROR" \
  "$(sql "UPDATE dispute_events SET note='rewritten' WHERE dispute_id='$DISPUTE'" 2>&1 | grep -o 'ERROR' | head -1)"
check "nor deleted" "ERROR" \
  "$(sql "DELETE FROM dispute_events WHERE dispute_id='$DISPUTE'" 2>&1 | grep -o 'ERROR' | head -1)"
check "a verifier has no business in a case file" "403" "$(code "$API/v1/admin/dispute-cases" -H "$RAUTH")"
check "and no token reaches it" "401" "$(code "$API/v1/admin/dispute-cases")"

echo "== MODULE 4 — refund requests =="
REQ=$(body -X POST "$API/v1/bookings/$B_DEFAULT/refund-requests" -H "$CAUTH" -H "$JSON" \
  -d "{\"amountPaise\":100000,\"reason\":\"Vendor arrived three hours late\"}")
RID=$(echo "$REQ" | jq "d.id")
check "a customer can ask" "pending" "$(echo "$REQ" | jq "d.status")"
check "more than was captured is refused" "400" \
  "$(code -X POST "$API/v1/bookings/$B_RULED/refund-requests" -H "$CAUTH" -H "$JSON" -d "{\"amountPaise\":1500000,\"reason\":\"Everything back please\"}")"
check "a second live request on one booking returns the first" "$RID" \
  "$(body -X POST "$API/v1/bookings/$B_DEFAULT/refund-requests" -H "$CAUTH" -H "$JSON" -d "{\"amountPaise\":20000,\"reason\":\"Trying again\"}" | jq "d.id")"
check "a retry with the same key is the same request" "1" \
  "$(body -X POST "$API/v1/bookings/$B_RULED/refund-requests" -H "$CAUTH" -H "$JSON" \
      -d "{\"amountPaise\":50000,\"reason\":\"Late start\",\"idempotencyKey\":\"key-$SEQ-0001\"}" > /dev/null;
     body -X POST "$API/v1/bookings/$B_RULED/refund-requests" -H "$CAUTH" -H "$JSON" \
      -d "{\"amountPaise\":90000,\"reason\":\"Changed my mind\",\"idempotencyKey\":\"key-$SEQ-0001\"}" | jq "d.amountPaise===50000?1:0")"
check "only the team may take it off a vendor payout" "403" \
  "$(code -X POST "$API/v1/bookings/$B_NEW/refund-requests" -H "$CAUTH" -H "$JSON" \
    -d "{\"amountPaise\":10000,\"reason\":\"Their fault\",\"fromVendorPayout\":true}")"
check "support may read the queue but not approve" "403" "$(code -X POST "$API/v1/admin/refund-requests/$RID/approve" -H "$SAUTH" -H "$JSON" -d "{}")"
check "finance approves, and the money is queued" "processed" \
  "$(body -X POST "$API/v1/admin/refund-requests/$RID/approve" -H "$FAUTH" -H "$JSON" -d "{\"note\":\"Confirmed with the vendor\"}" | jq "d.status")"
check "the booking records the refund" "100000" "$(sql "SELECT refund_paise FROM bookings WHERE id='$B_DEFAULT'" | tr -d '\r')"
check "a refund row was queued, not sent by hand" "1" \
  "$(sql "SELECT count(*) FROM refunds WHERE booking_id='$B_DEFAULT' AND reason='admin'" | tr -d '\r')"
check "approving twice is refused" "409" "$(code -X POST "$API/v1/admin/refund-requests/$RID/approve" -H "$FAUTH" -H "$JSON" -d "{}")"
check "and the refund did not double" "100000" "$(sql "SELECT refund_paise FROM bookings WHERE id='$B_DEFAULT'" | tr -d '\r')"

echo "== MODULE 5 — coupons =="
COUPON=$(body -X POST "$API/v1/admin/coupons" -H "$FAUTH" -H "$JSON" \
  -d "{\"code\":\"PHASEG$SEQ\",\"titleEn\":\"10% off\",\"titleHi\":\"10% छूट\",\"discountType\":\"percent\",\"discountValue\":10,\"maxDiscountPaise\":50000,\"cityIds\":[$CITY],\"vendorIds\":[\"$VID\"],\"maxUses\":1,\"perCustomerLimit\":1}")
CID=$(echo "$COUPON" | jq "d.id")
check "a coupon is created with its restrictions" "1" "$(echo "$COUPON" | jq "d.cities.length")"
check "and the vendor it is limited to" "1" "$(echo "$COUPON" | jq "d.vendors.length")"

# A booking to spend it on: coupons apply before payment.
EV=$(body -X POST "$API/v1/events" -H "$CAUTH" -H "$JSON" \
  -d "{\"title\":\"Shaadi\",\"eventType\":\"wedding\",\"eventDate\":\"$(daysOn 31)\",\"cityId\":$CITY}" | jq "d.id")
B_COUPON=$(body -X POST "$API/v1/bookings" -H "$CAUTH" -H "$JSON" \
  -d "{\"eventId\":\"$EV\",\"vendorId\":\"$VID\",\"serviceId\":\"$SERVICE\",\"slot\":\"night\"}" | jq "d.id")
check "the discount is the server's, capped at the coupon's ceiling" "50000" \
  "$(body -X POST "$API/v1/bookings/$B_COUPON/coupon" -H "$CAUTH" -H "$JSON" -d "{\"code\":\"PHASEG$SEQ\"}" | jq "d.discountPaise")"

# ADMIN ACTION — a second city, so the restriction below is exercised and not skipped.
sql "INSERT INTO cities (name, name_hi, state) VALUES ('Phase G City $SEQ', 'फेज़ जी', 'UP')
     ON CONFLICT DO NOTHING" > /dev/null
OTHERCITY=$(sql "SELECT id FROM cities WHERE name = 'Phase G City $SEQ'" | tr -d '\r')
body -X PATCH "$API/v1/admin/coupons/$CID" -H "$FAUTH" -H "$JSON" -d "{\"cityIds\":[$OTHERCITY]}" > /dev/null
EV2=$(body -X POST "$API/v1/events" -H "$CAUTH" -H "$JSON" \
  -d "{\"title\":\"Tilak\",\"eventType\":\"wedding\",\"eventDate\":\"$(daysOn 32)\",\"cityId\":$CITY}" | jq "d.id")
B2=$(body -X POST "$API/v1/bookings" -H "$CAUTH" -H "$JSON" \
  -d "{\"eventId\":\"$EV2\",\"vendorId\":\"$VID\",\"serviceId\":\"$SERVICE\",\"slot\":\"day\"}" | jq "d.id")
check "a city restriction keeps it out of other cities" "city" \
  "$(body -X POST "$API/v1/bookings/$B2/coupon" -H "$CAUTH" -H "$JSON" -d "{\"code\":\"PHASEG$SEQ\"}" | jq "d.error.reason")"
# Opened up to this city, the city check stops refusing it — and the next refusal is the
# per-customer limit, which is the point: the *reason* moved on, so the restriction was what was
# blocking it. (It cannot succeed outright: this coupon allows one use per customer and has had it.)
body -X PATCH "$API/v1/admin/coupons/$CID" -H "$FAUTH" -H "$JSON" -d "{\"cityIds\":[$OTHERCITY,$CITY]}" > /dev/null
check "adding the city stops it being the reason" "COUPON_ALREADY_USED" \
  "$(body -X POST "$API/v1/bookings/$B2/coupon" -H "$CAUTH" -H "$JSON" -d "{\"code\":\"PHASEG$SEQ\"}" | jq "d.error.code")"

body -X PATCH "$API/v1/admin/coupons/$CID" -H "$FAUTH" -H "$JSON" -d "{\"isActive\":false}" > /dev/null
EV3=$(body -X POST "$API/v1/events" -H "$CAUTH" -H "$JSON" \
  -d "{\"title\":\"Sagai\",\"eventType\":\"wedding\",\"eventDate\":\"$(daysOn 33)\",\"cityId\":$CITY}" | jq "d.id")
B3=$(body -X POST "$API/v1/bookings" -H "$CAUTH" -H "$JSON" \
  -d "{\"eventId\":\"$EV3\",\"vendorId\":\"$VID\",\"serviceId\":\"$SERVICE\",\"slot\":\"full\"}" | jq "d.id")
check "a deactivated coupon cannot be used" "COUPON_INVALID" \
  "$(body -X POST "$API/v1/bookings/$B3/coupon" -H "$CAUTH" -H "$JSON" -d "{\"code\":\"PHASEG$SEQ\"}" | jq "d.error.code")"
check "coupons are finance work" "403" "$(code "$API/v1/admin/coupons" -H "$SAUTH")"
# Create once, then one row per edit. The count is not asserted — the edits above are a means to
# an end and adding one should not fail this — but both actions must be there.
check "the creation is on the audit log" "1" \
  "$(sql "SELECT count(*) FROM admin_audit_log WHERE target_type='coupon' AND target_id='$CID' AND action='coupon.create'" | tr -d '\r')"
check "and so is every edit" "1" \
  "$(sql "SELECT (count(*) >= 3)::int FROM admin_audit_log WHERE target_type='coupon' AND target_id='$CID' AND action='coupon.update'" | tr -d '\r')"

echo "== MODULE 7 — authorization, from the outside =="
check "no token: the rates" "401" "$(code "$API/v1/admin/commission/rules")"
check "no token: the disputes queue" "401" "$(code "$API/v1/admin/dispute-cases")"
check "no token: the refund queue" "401" "$(code "$API/v1/admin/refund-requests")"
check "no token: the coupon list" "401" "$(code "$API/v1/admin/coupons")"
check "a customer token reaches no admin route" "401" "$(code "$API/v1/admin/refund-requests" -H "$CAUTH")"
check "a vendor token reaches no admin route" "401" "$(code "$API/v1/admin/coupons" -H "$VAUTH")"
check "another customer cannot read this dispute" "404" \
  "$(code "$API/v1/bookings/$B_DEFAULT/disputes/$DISPUTE" -H "Authorization: Bearer $(login "96${SEQ}44" customer)")"

echo "== what the database itself refuses =="
ADMINID=$(sql "SELECT id FROM admin_users WHERE email='finance-$SEQ@eventseva.test'" | tr -d '\r')
check "two overlapping rates for one target" "ERROR" \
  "$(sql "INSERT INTO commission_rules (scope, vendor_id, kind, percent, effective_from, created_by)
          VALUES ('vendor','$VID','percent',7,now(),'$ADMINID')" 2>&1 | grep -o 'ERROR' | head -1)"
check "a percent rate carrying a flat amount" "ERROR" \
  "$(sql "INSERT INTO commission_rules (scope, kind, percent, fixed_paise, effective_from, created_by)
          VALUES ('platform','percent',5,1000,now(),'$ADMINID')" 2>&1 | grep -o 'ERROR' | head -1)"
check "a resolved dispute with no decision" "ERROR" \
  "$(sql "UPDATE disputes SET status='resolved', decision=NULL WHERE id='$DISPUTE'" 2>&1 | grep -o 'ERROR' | head -1)"
check "a second live refund request on one booking" "ERROR" \
  "$(sql "INSERT INTO refund_requests (booking_id, requested_by_role, reason, amount_paise)
          SELECT '$B_RULED','admin','duplicate',1000 FROM generate_series(1,2)" 2>&1 | grep -o 'ERROR' | head -1)"

echo "== Payment Phase 3 was only ever read =="
check "the refund went through the queue, not a gateway call" "1" \
  "$(sql "SELECT count(*) FROM refunds WHERE booking_id='$B_DEFAULT' AND status IN ('pending','sending','sent','processed')" | tr -d '\r')"
check "no payout was invented by this phase" "0" "$(sql "SELECT count(*) FROM payouts WHERE vendor_id='$VID'" | tr -d '\r')"
check "and no commission due either" "0" "$(sql "SELECT count(*) FROM commission_dues WHERE vendor_id='$VID'" | tr -d '\r')"

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" -gt 0 ] && exit 1
exit 0

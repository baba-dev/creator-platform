# Paymob Oman gateway (PAY-0–PAY-3)

This is a dormant gateway foundation, not a merchant activation. Manual
cash/cheque payments and existing wallet entries are unchanged. The initial
server-side recharge choices are OMR 5, 10, 25 and 50 (subject to product
review). No subscription charges or refunds are initiated by this PR.

## Configuration

Use the Oman dashboard at https://om.dashboard.paymob.com/ and the regional API
origin https://oman.paymob.com. Configure the test secret/public keys, HMAC
secret and one or both numeric integration IDs via the server environment. Use
HTTPS APP_URL. Do not place secrets in GitHub, browser bundles or logs. Set
PAYMOB_ENABLED=true and PAYMOB_MODE=test only on a test installation. Test
payments are recorded as TEST_PAID and grant zero spendable credits.

Live requires APP_ENV=production, PAYMOB_MODE=live, live keys/IDs,
PAYMOB_LIVE_ENABLED=true, and PAYMOB_OMR_BAISA_CONFIRMED=true. Leave live
disabled until a merchant test confirms OMR minor-unit scaling and all release
gates pass. Do not switch mode with outstanding payments. The same host is used
for test and live; keys and integration IDs select the mode.

## API

POST /api/organizations/:organizationId/payments/paymob requires a verified
session, trusted origin and current organization ownership. Supply packageId
("5", "10", "25", "50"), a UUID idempotencyKey, and billing details (first_name,
last_name, phone_number in E.164, country as ISO alpha-3, city, state, street,
building, apartment, floor). Email is sourced from the session. The response
contains a hosted checkout URL only on successful initial creation. An existing
or unknown checkout is not automatically resubmitted. No card fields are
collected.

POST /api/webhooks/paymob?hmac=... accepts signed TRANSACTION events, matches
the persisted provider order ID, amount, currency, integration and mode, and
settles within the same transaction as the immutable ledger entry and audit.
Pending/failed events are retained without granting credit; late success can
settle once. Refund/void/auth-only, inconsistent or additional paid transactions
enter REVIEW; no automatic reversal is performed. The browser return only
redirects to /app and does not settle anything.

## Acceptance and operations

- Merchant sandbox: real card and OmanNet callbacks, verify exact amount units
  and signature fields, test declined/pending/success and repeated delivery.
- Confirm only the intended mode's keys and integrations are configured.
- Ensure Cloudflare and the reverse proxy accept callback POSTs without a
  browser challenge and redact query strings (including HMAC) and checkout URLs.
- Inspect UNKNOWN, stale CREATING, REVIEW and unmatched callbacks before any new
  charge. Use the Paymob dashboard for manual investigation; do not resubmit an
  ambiguous intention.
- Run formatting, lint, typecheck, tests, migration acceptance and build.
- PAY-4–PAY-6 must deliver customer/admin UI, reconciliation and approved
  refund/dispute workflows before production enablement. No live acceptance is
  claimed without actual credentials and end-to-end tests.

References:
https://developers.paymob.com/paymob-docs/intention-apis/create-intention
https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/transaction-callbacks
https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac

## Pausing and recovery

During an incident set `PAYMOB_CHECKOUT_PAUSED=true` and keep the gateway,
credentials and mode unchanged. This stops new purchases while allowing signed
callbacks to settle existing ones. Disabling the gateway completely returns 503
for callbacks. Install the Nginx payment location and verify equivalent edge log
redaction before exposing the endpoints.

The organization lock admits one unresolved checkout per mode, even across
different browser tabs. The server expires an untouched PENDING checkout on the
next purchase attempt after the 30-minute intention plus two minutes of grace. A
signed bank-pending event moves it to PROCESSING. Never expire PROCESSING,
UNKNOWN, CREATING or REVIEW by time alone. A confirmed decline can be retried.
Late success can still settle an expired or failed checkout exactly once.

A verified event enters PaymobInbox before correlation. Only normalized fields
and a fingerprint are stored. Early events are replayed when the provider order
is linked. Unmatched deliveries return 503 and remain available for
investigation. Check stale inbox entries against the dashboard using mode,
order, transaction, amount, currency and integration. Never guess the workspace
from a browser redirect or a customer screenshot. Escalate unresolved matches to
finance.

## PAY-4 customer billing

Workspace owners can reach `/app/{slug}/billing` through the dashboard, sidebar,
organization settings, generation quote and Pixel balance card. Studio and Pixel
links open a separate tab so the current prompt stays in place. The wallet and
online history remain readable while checkout is disabled. Only the owner of the
active workspace can view this page.

Use `/api/billing/paymob/return/{paymentId}` as the per-intention return path.
The server discards all query values and scopes the local reference to the
signed-in owner. The original static return route remains a safe fallback for
old intentions. Verify dynamic paths and payment redirects with Paymob before
activation. Suppress payment query strings in edge and application logs.

History lists online purchases in Muscat time. Confirmed live purchases offer a
plain-text receipt. Tax invoices, PDF receipts, reconciliation and dispute
handling are outside PAY-4. The page reads the ledger-backed balance and
refreshes pending results for a bounded period. Customers can check again
manually. Closing the hosted page is not proof of a failed payment. A checkout
with no callback remains pending until expiry.

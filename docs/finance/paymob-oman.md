# Paymob Oman gateway (PAY-0–PAY-8)

Gateway activation is separate from deployment. The initial server-side recharge
choices are OMR 5, 10, 25 and 50. For approved returns and disputes follow the
[Finance runbook](paymob-returns.md). All submission switches default to off.

For owner receipts and verified email rollout, follow the
[billing documents runbook](billing-documents.md).

For controlled live access and transfer comparisons, follow the
[PAY-8 acceptance runbook](paymob-acceptance.md). New live writes default to off
even for existing live configurations.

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
manually. Closing the hosted page is not proof of a failed payment. Without
inquiry, a checkout with no callback remains pending until expiry.

## PAY-5 finance operations

Open `/admin/payments` with a verified, MFA-enabled platform account. The
`payments:read` permission covers search, diagnostics, the transaction drawer
and CSV. `payments:manage` is required for cash and cheque changes, inquiry and
exception reviews. Search by workspace, owner email, local payment, order,
transaction or manual reference. Treat URLs and downloads as sensitive financial
data. Suppress query strings in access logs.

The report groups records by checkout creation or manual receipt date, with both
selected calendar days included in Muscat time. Collected revenue counts the
original confirmed live amount once and confirmed manual receipts before fees. A
later gateway review retains that original receipt. A second success never
inflates revenue. Reversed receipts, sandbox purchases and inbox callbacks add
nothing. Credits follow the recorded grant snapshot, including historical rates.
Check exceptions before closing a period. These are operational totals, not bank
settlement or payout statements. Export includes all matching pages up to 10,000
records and logs the actor and count. Narrow the dates for larger periods.

### Enabling the optional inquiry worker

1. Deploy the additive `20261228000000_paymob_finance` migration before
   deploying web and worker. Keep the existing checkout, mode and live gates
   unchanged. A worker owning `maintenance` must be running. Signed inbox
   recovery works with the base gateway configuration even when inquiry is off.
2. On an isolated test installation, configure the server environment on web and
   worker with `PAYMOB_INQUIRY_ENABLED=true`, `PAYMOB_API_KEY` (the separate
   Paymob API key) and `PAYMOB_INQUIRY_OWNER_ID` (numeric transaction owner
   confirmed with the merchant). Never use the checkout public key, intention
   secret, integration ID or HMAC secret in those fields. Restart both services.
   Diagnostics show configuration and observed events. They do not validate
   credentials on page load.
3. Use a known test card order and select **Check Paymob** with a reason. Check
   the merchant dashboard against the transaction ID and amount. Verify
   `TEST_PAID`, zero issued credits and an unchanged wallet. Repeat with a
   delayed signed webhook. Verify a pending or rejected attempt cannot create a
   grant. Check one missing callback in isolation and verify worker pickup. Use
   only integrations available in that mode. A live-only OmanNet ID must stay
   out of test. Verify the Oman response shape before enabling any live inquiry.
4. Turn `PAYMOB_INQUIRY_ENABLED` off on both services to stop new inquiry runs
   after in-flight work drains. Queued jobs remain available for a same-mode
   restart. Pausing new checkouts alone leaves recovery enabled. Preserve
   inquiry and audit history if rolling back application code.

The worker checks every 30 seconds. It schedules up to five unresolved orders
per pass, aged five minutes to seven days. Checks are spaced 15 minutes apart
during the first hour and six hours thereafter. Older transactions remain
available for manual inquiry. One open job per payment and a reclaimable
one-minute lease prevent parallel settlement. A stale worker cannot commit its
result after another worker takes the lease. Provider requests happen outside
the ledger transaction.

The Oman client posts to `/api/auth/tokens` and
`/api/ecommerce/orders/transaction_inquiry`. It requests the latest transaction
by order ID or the exact local merchant reference after an interrupted
intention. Only a final standalone sale with matching merchant reference, order,
owner, mode, integration, currency and integer amount can enter the existing
locked settlement path. Missing or conflicting fields never authorize credits.
Transport failures leave the payment available for retry. Raw responses and
access tokens are discarded. No action resubmits a charge, forces a grant or
initiates a refund.

### Exception handling

- Open **Exceptions** and compare the gateway order and transaction against the
  timeline, then check the wallet grant and any reversal. Multiple distinct
  successes or a transaction reused across payments need merchant review. The
  order endpoint exposes the latest attempt only. Earlier attempts are visible
  only if recorded locally. Older callbacks with only a REVIEW outcome may
  require dashboard verification.
- Check **Gateway diagnostics** for invalid settings, a queue older than five
  minutes, unmatched callbacks or inquiry failures. Verify maintenance worker
  availability and mode before retrying. Leave unsupported refunds, voids,
  mismatches and ledger anomalies for authorized investigation.
- **Save review** records the reviewer and disposition without changing the
  payment. Select **Escalated** after handing off through the normal finance
  process. The button does not send a message. The issue remains visible until
  its cause clears. Review and inquiry submissions use idempotent request IDs.

[Paymob order inquiry](https://developers.paymob.com/paymob-docs/developers/transaction-inquiry-apis/transaction-inquiry/by-order-id-or-reference)
and
[official API collection](https://github.com/PaymobAccept/API-Postman-Collections).

## PAY-6 returns and disputes

See [the Finance runbook](paymob-returns.md) for charge verification, manual
repayment records, holds, dispute evidence, reconciliation and the independent
switches for gateway submissions.

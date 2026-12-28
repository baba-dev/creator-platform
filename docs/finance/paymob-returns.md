# PAY-6 · Refunds, voids and disputes

## Rollout

Apply the additive migration before starting the matching web and maintenance
worker releases. Keep the PAY-5 [Oman configuration](paymob-oman.md) and
authenticated webhook active. Use the same account, mode, owner ID and method
IDs on both services. One merchant per installation is supported. Changing
accounts requires a separate reconciliation and data migration.

Begin with all four submission switches false. Enable PAY-5 inquiry with a test
account for observation. Confirm the gateway diagnostics, verify the original
transaction in **Admin → Payments**, then compare order, method, amount,
settlement, duplicate transactions, previous returns and original credit grant
with the merchant portal. Paid orders in Review are inventoried in small
batches. Older records without a trustworthy transaction ID require manual
investigation. Verification queues reads and never moves money.

| Switch                           | Effect when true                                                |
| -------------------------------- | --------------------------------------------------------------- |
| `PAYMOB_REFUNDS_ENABLED`         | Allow settled card refunds in the configured mode               |
| `PAYMOB_VOIDS_ENABLED`           | Allow full voids of verified, unsettled card sales              |
| `PAYMOB_OMANNET_REFUNDS_ENABLED` | Additionally allow OmanNet refunds when refunds are enabled     |
| `PAYMOB_LIVE_RETURNS_ENABLED`    | Required in addition to each method switch for live submissions |

The switches apply to Paymob writes. Authorized dispute outcomes and recording
money already returned externally can still change a live wallet. Limit Finance
access throughout rollout. A verified email and enabled MFA are required for
active finance administrators and platform owners. Read-only access permits
reporting. Test charges have zero wallet effect.

Before enabling any method, compare controlled test evidence to the Oman
account's transaction lookup and void/refund responses. Validate baisa, parent
and child IDs, order and merchant identity, timestamp offsets, settlement flags,
partial refund totals, final and pending outcomes, signed callback replay and
the exact authentication scheme. Missing or contradictory fields require
investigation. Do not relax checks to make a sample pass. Obtain Finance
sign-off on receipts, ledger movements and both exports. Enable one capability
at a time. OmanNet requires its own merchant evidence and authorization. Card
results do not establish OmanNet support. No live capability is enabled by this
release.

## Process a return

1. Open the payment and verify the specific successful transaction. Identify
   which charge funded the original grant. A second charge without a grant has
   zero credit impact. If an external return is already visible, record only the
   verified difference. Never request another refund to fix an accounting
   mismatch.
2. Select the basis under the customer terms. A funded voluntary return needs a
   written agreement or legal requirement. Enter the internal evidence ID and
   integer baisa. Check the preview against the remaining original amount,
   credits and available balance. The server calculates the adjustment again.
   Only one active case per charge is permitted.
3. A different authorized administrator reviews the exact amount, method, credit
   impact and evidence. Refresh evidence older than 15 minutes. Cancel and
   replace an incorrect request before dispatch. A discretionary refund needs
   all affected credits available. For a legal obligation or dispute, reserve up
   to the available amount. Shortfalls require Finance review. Customer support
   cannot initiate returns.
4. Approval reserves spendable credits and schedules the maintenance worker. The
   worker reads the sale again, checks permissions and configuration, then
   persists submission before contacting Paymob. A declined void never turns
   into a refund. Only a verified result converts the hold to a reversal. A
   verified decline or pre-dispatch cancellation releases the hold.
5. A timeout, crash, missing child ID or conflicting total keeps the case open.
   Check **Provider checks** and **Exceptions**. Never replay the POST or issue
   a replacement from the portal. Use **Verify return ID** with the actual child
   transaction ID after a lost response. The worker checks the operation
   independently against the original and its cumulative total. Escalate missing
   or ambiguous evidence to the merchant team. Keep the hold until reconciled.
   Never change a case state directly in SQL.
6. For an external return or loss, report the entire cash amount. Recover only
   available credits for a verified external return or the original hold for a
   dispatched return or dispute. Never collect from a later deposit
   automatically. Resolve any shortfall with an explicit, documented Finance
   write-off. Recheck each charge before closing a paid order review. Unmatched
   callbacks, conflicting grants or overages stay in Exceptions.

For cash and cheque, use the existing full wallet reversal. Record the
off-platform repayment reference only once the full sum was actually paid back.
The reference records evidence only. Job failures continue to use the generation
credit release or refund workflow.

## Disputes

Enter the Paymob dispute ID, principal, separate provider fee and actual
deadline in Muscat time. Assign an active Finance owner. The evidence queue
orders by deadline. The worker queues email reminders within 48 hours and again
at most daily while evidence remains due. Check the queue even if email delivery
is impaired or the assignee loses access.

Compare authorization, original receipt, grant, relevant usage totals,
applicable terms and prior adjustments. Keep documentation in the approved
restricted evidence system under its retention policy. Store only opaque
references here. Exclude prompts, media, signed URLs, card details and keys.
Accept or challenge the dispute in the provider portal. Log the submission
receipt afterwards. Recording an action in Creators sends no evidence.

A second reviewer records the provider outcome. A win or withdrawal releases the
hold. A loss posts principal and fee separately. A reopened loss retains its
accounting until a verified reversal restores only the credits previously
recovered. Check overlaps with refunds before recording any loss. Escalate
conflicts and preserve the provider record even if the outstanding principal
cannot cover it.

## Daily reconciliation and emergency pause

- Review approvals, provider checks, aged holds, shortfalls, overdue evidence
  and PAY-5 unmatched callbacks. Check worker health and the mail outbox.
  Investigate a failed inquiry before clearing review. A verified charge can be
  refreshed with **Verify charge**.
- The PAY-5 view preserves collections. The live case dashboard includes
  verified extra charges. Subtract posted net returns, lost principal and fees
  from gross Paymob receipts. Open disputed principal is exposure. Compare to
  the merchant statement, including adjustments made outside Creators. Do not
  treat the result as a bank settlement statement.
- Export the adjustment CSV by effective date in Muscat. Select test mode
  separately. Sum movement columns only. Context columns repeat across events.
  Positive debit and hold changes reduce spendable credits. A reversal of a loss
  contributes a recovery and reverses the recorded fee. Keep the original paid
  date for receipt matching. Narrow exports over 10,000 events. Owner
  notifications link the workflow to Wallet & billing without sharing internal
  evidence or promising a bank posting date.
- To stop new gateway writes, disable all four switches on both services and
  drain/restart workers using the normal release procedure. Keep inquiry,
  callbacks and the mail worker running. Inspect approved and dispatched cases
  individually. Disabling a switch cannot recall a dispatched request. Cancel
  eligible queued requests explicitly. Leave ambiguous holds intact.
- Roll back application code only after reconciling in-flight work or arranging
  supervised monitoring. Preserve the tables, ledger and events. Earlier workers
  cannot resolve new cases. Resume with the compatible release and verify each
  outstanding operation before re-enabling writes.

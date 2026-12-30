# PAY-8 · Controlled Paymob acceptance

Use this procedure **after the PAY-8 release is installed**.
[Gateway setup](paymob-oman.md), [return controls](paymob-returns.md) and
[receipt rollout](billing-documents.md) still apply. The release provides
controls and read-only comparisons. It never authorizes live funds.

## Change to existing installations

New live checkouts, refund submissions and void submissions default to **off**,
even on a host that already has live keys. Test checkout is unchanged. Before
upgrading, inventory approved or in-flight returns. Drain or explicitly cancel
approved work with Finance. An approved return blocked before dispatch follows
PAY-6 and releases its credit hold. An already submitted or uncertain return
must continue through verification.

Keep the configured integration IDs, keys and mode available while payments are
outstanding. Keep web and worker settings consistent. Restrict Finance access
and use two different authorized administrators for returns. Do not copy
merchant secrets, payment references, customer details, raw payloads or bank
statements into source control, support tickets or logs.

## Operator preflight

Run from the matching worker release using the normal service environment and a
read-only database connection. No gateway request or database mutation is made.

```sh
node apps/worker/dist/paymob-acceptance.cjs
```

Compare the reported configuration to **Finance → Gateway diagnostics**. Check
maintenance and mail worker health separately. Record release revision,
environment, Muscat time, operator, review owner and the reference to evidence
held privately by Finance.

- Counts cover all recorded history by mode and method. Callback and inquiry
  counts can overlap. A recorded settlement flag is transaction evidence. A bank
  credit requires a separate comparison.
- Review unmatched callbacks, unresolved payments, open cases, test-credit
  anomalies and Finance exceptions. Inspect stale PENDING orders individually.
  Confirm test activity did not grant spendable credits. Do not switch a running
  merchant between test and live with pending evidence.
- A zero exit for the preflight means it ran successfully. Empty counters cannot
  establish payment acceptance. Confirm production HTTPS, amount units, correct
  merchant and mode, callback delivery through the edge, redacted logs and
  recovery by inquiry.

## Rollout controls

| Setting                           | Default | Meaning                                                                                                    |
| --------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `PAYMOB_LIVE_AUDIENCE`            | `off`   | `pilot` permits named workspaces. `all` requires an empty pilot list and a separate decision.              |
| `PAYMOB_LIVE_PILOT_ORGANIZATIONS` | empty   | Comma-separated exact Prisma workspace IDs. Pilot requires at least one. Slugs and wildcards are rejected. |
| `PAYMOB_LIVE_CAPABILITIES`        | empty   | Select only the operations approved in the table below. Unknown entries close all new live writes.         |

For pilot checkout only the existing OMR 5 package is accepted by the server.
This is a per-checkout limit. It does not cap cumulative spending. A pilot
workspace's current owner can start another purchase after the previous one
resolves. Use a dedicated workspace and pause new checkout immediately after the
agreed exercise. The checkout audience also scopes new gateway returns for
existing payments in those workspaces. External-return recording, manual
payments, dispute decisions and callback settlement retain their existing
permissions and effects.

## Acceptance record

For each exercise record the method, amount in baisa, expected credit movement,
actual result, timestamp, reviewer and evidence location. Require a separate
authorization for each live-money exercise. Pilot scope alone is insufficient.
Preserve existing master switches and PAY-6 method checks.

| Capability       | Evidence required                                                                                                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `card`           | Confirm sandbox success and signed delivery, the exact amount and OMR scale, decline, delayed confirmation, replay and recovery. In an approved live pilot reconcile one sale to one grant, statement and receipt.                                                |
| `omannet`        | Check the merchant's OmanNet integration and mode independently. If only live is offered, leave sandbox configuration unchanged. Test this method alone under separate live authorization. Verify the selected integration, callback, inquiry, ledger and payout. |
| `card-refund`    | For a verified settled card charge, review eligibility and basis, then verify partial and cumulative totals, returned credits and linked adjustment.                                                                                                              |
| `card-void`      | Verify an eligible unsettled card payment and the full authorization amount. Confirm the parent void and released or reversed credits.                                                                                                                            |
| `omannet-refund` | Require independent merchant confirmation of support. Verify the OmanNet parent, final amount and credits. Keep disabled if unsupported or inconclusive. OmanNet void is unavailable.                                                                             |

A signed callback, an inquiry and a browser redirect can arrive in any order.
Only verified financial evidence may post credits. Never repeat an ambiguous
charge or return. Confirm that repeated events leave the same ledger entries and
documents.

## Compare one transfer

Use the
[merchant transaction and transfer reports](https://developers.paymob.com/paymob-docs/payments-and-features/core-features/transaction-inquiry-and-reports)
and independent bank evidence. Finance must identify the same transfer and
verify completeness, fees and dates. Use the normalized pilot format below. This
is an application input contract, separate from Paymob's export format. Use
decimal **strings of integer baisa**. The example uses synthetic identifiers and
an illustrative fee.

```json
{
  "mode": "live",
  "currency": "OMR",
  "merchantId": "1234",
  "transferBaisa": "7375",
  "bankBaisa": "7375",
  "lines": [
    {
      "orderId": "101",
      "transactionId": "102",
      "method": "Card",
      "grossBaisa": "10000",
      "refundedBaisa": "2500",
      "feeBaisa": "125"
    }
  ]
}
```

Refresh the exact original charge evidence in Finance first. Use a private file
readable only by the operator. Run on a trusted host.

```sh
node apps/worker/dist/paymob-acceptance.cjs --settlement < "$PRIVATE_STATEMENT"
```

The comparison accepts one positive OMR transfer, up to 100 unique funded sales
and 64 KiB of input. Each order must have one original sale. It checks the
configured inquiry owner, method, sale and ledger checks, a verified settled
parent less than 15 minutes old, posted returns, and gross minus included
cumulative refunds and fees against both amounts. Only use this format when
those amounts belong to the same transfer. Cross-period refunds, mixed
adjustments, reserves, uncredited duplicate charges, voids and disputes require
manual comparison. Do not omit lines to make a transfer match.

Exit 0 means supplied rows and amounts match. Exit 2 means a discrepancy. Exit 1
means invalid input, scope or execution failure. Reports identify issues by
one-based row number without exposing payment identifiers. The command neither
reads a bank account nor proves the source documents are authentic. It cannot
establish completeness across transfers. Finance retains the original evidence
and signs off independently.

## Stop or expand

Pause new intentions with `PAYMOB_CHECKOUT_PAUSED=true`. Stop new return
submissions with `PAYMOB_LIVE_RETURNS_ENABLED=false`. Set the audience to `off`
for both. Restart affected roles under the deployment runbook. Leave inquiry and
existing callbacks available. Investigate unresolved submissions, ledger
differences, double charges or payout variance before expanding scope. On
rollback to pre-PAY-8 software the new controls are ignored, so apply and verify
the older pause switches first.

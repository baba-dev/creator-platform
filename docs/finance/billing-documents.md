# PAY-7 · Receipts and customer communications

Finance can open **Payments → Receipts & delivery** at
`/admin/payments/documents`. Owners use **Wallet & billing → Receipts &
adjustments**. Documents confirm payments and credit movements. Tax invoices
remain outside this feature.

## Release order

1. Back up MariaDB. Apply `20261229080000_billing_documents` before upgrading
   the web, maintenance and mail processes. Confirm the
   [PAY-6 checks](paymob-returns.md), active worker roles, migration status,
   queue health and correct HTTPS `APP_URL`. Keep all gateway submission
   controls unchanged.
2. Deploy with the defaults below everywhere. Validate that normal callbacks,
   inquiries, wallet grants, text receipts and existing messages continue. Drain
   old workers before enabling new mail.
3. In a controlled observation window, enable capture and then rendering.
   Compare Finance exports with the missing and all-record queues over the same
   Muscat dates. Review unsettled exceptions and verify the original grant,
   every posted change and the number of issued PDFs. A payment in review may
   still have a verified original. A hold alone has no adjustment PDF.
4. Review the missing-document preview grouped by workspace and channel.
   Reconstruct up to ten payments per batch. Refresh the first page after each
   batch. The server checks payment and ledger proof and independently commits
   each payment. Conflicts remain for Finance to investigate. Review histories
   over 100 financial events individually with engineering. Reconstructed
   documents use the workspace name at reconstruction and label the issue date.
   Historical capture never sends automatic mail.
5. After balancing the records, enable downloads. Check both themes, narrow
   screens, keyboard navigation, mixed Arabic and Latin names and print layout.
   Check anonymous, former owner, ordinary member and foreign workspace denials.
   Preserve the owner text fallback.
6. Use a local mail sink and explicitly approved internal owner addresses first.
   Review the delivery queue and allowlist results before separately authorizing
   live mail. Record the release SHA, time, approver, counts, discrepancies and
   rollback decision at each stage. No live-money exercise is required.

| Server setting              | Default | Effect                                                                                                                           |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `BILLING_RECORDS_ENABLED`   | `false` | Snapshot eligible changes in the source transaction and enable Finance actions. With capture off, legacy notices continue.       |
| `BILLING_RENDER_ENABLED`    | `false` | Maintenance generates up to five PDFs per pass with a two-minute lease.                                                          |
| `BILLING_DOWNLOADS_ENABLED` | `false` | Show the owner list and allow authenticated private downloads.                                                                   |
| `BILLING_EMAIL_MODE`        | `off`   | Use `allowlist` for approved addresses or `live` for eligible verified owners. Also requires the mail worker and `MAIL_ENABLED`. |
| `BILLING_EMAIL_ALLOWLIST`   | empty   | Comma-separated exact owner addresses, case insensitive. No recipient override.                                                  |

**Capture replaces legacy manual and case notices.** With capture on, off-mode
and out-of-allowlist events receive no automatic customer email, including after
a later mode change. Plan this window with Finance. Operator reminders and
authentication mail remain independent. Apply coordinated settings and restart
the relevant processes. The dashboard reflects web configuration. Confirm worker
settings separately without printing addresses or secrets.

## Verification and recovery

- A 10.000 OMR grant of 10,000 credits followed by 2.500 and 1.000 OMR external
  returns must leave the receipt unchanged, two linked adjustments and a
  remaining amount of 6.500 OMR. An extra uncredited charge returned in full
  changes neither the funded amount nor the wallet. A manual reversal does not
  confirm cash repayment. Require the separate Finance proof.
- Test checkout mode never produces PAY-7 customer records. A processing notice
  waits 15 minutes and a failure waits one minute. Recipient eligibility and
  pending status are checked at dispatch and before SMTP. Successful SMTP
  handoff records acceptance only. Use the mail provider for delivery evidence.
- **Overdue** flags work more than 30 minutes late or an outstanding mail job
  older than 30 minutes. Check the worker role, queue and current mode. Inspect
  **Failed PDFs** after three failed renders. Retry from the transaction drawer
  using the same snapshot. Check storage, fonts and the worker release if
  failures repeat.
- **Delivery issues** includes suppressed and failed messages. For uncertain
  SMTP outcomes or an interrupted send, check the provider log against the
  stable Message-ID before any deliberate resend. Do not automatically replay. A
  Finance manager with MFA can resend a ready document link to the current
  verified owner after the cooldown and pending deliveries clear. A new request
  records an actor and reason. Suppressed stale status updates should remain
  suppressed.
- PDF bytes are stored privately in MariaDB with a 2,000,000-byte application
  limit and SHA-256 verification. Include them in protected backups and capacity
  planning. Keep originals, associated history, audits and delivery evidence
  under Finance retention controls. Investigate digest mismatches before
  restoring from a verified backup. Never edit the original or replay a charge
  to repair a document.

## Pause and rollback

Set email mode to `off` to pause new billing sends. Disable rendering and
downloads independently as needed. Work already accepted by SMTP cannot be
recalled. Keep capture running to preserve new facts. Inspect pending deliveries
and check for stale messages before resuming. Before reverting to older workers,
drain or isolate queued `billing.v2.` mail so older software cannot send it
without owner checks. Preserve the additive tables and all ledger links. Leave
settlement, callbacks, PAY-6 reconciliation and text receipts running.

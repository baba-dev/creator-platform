import { billingHistory, captureEnabled, renderEnabled } from "@aiwa/payments";
import {
  formatBaisa,
  formatCredits,
  formatMuscatDateTime,
} from "@/lib/format-baisa";
import { DocumentAction } from "./action";

export async function DocumentHistory({
  channel,
  paymentId,
  paid,
  manage,
}: {
  channel: "online" | "manual";
  paymentId: string;
  paid: boolean;
  manage: boolean;
}) {
  const targets = [{ channel, paymentId }];
  const history = await billingHistory({ channel, paymentId });
  if (!history.length && !paid) return null;
  return (
    <section className="space-y-3 rounded-2xl border border-border p-4">
      <h3 className="font-display text-lg font-semibold">
        Receipts & delivery
      </h3>
      {!history.length && (
        <p className="text-xs text-muted-foreground">
          No documents recorded yet.
        </p>
      )}
      {history.map((r) => (
        <details key={r.id} className="text-xs">
          <summary className="cursor-pointer py-3 font-semibold">
            {r.kind} · {formatBaisa(r.amount)} · {r.render?.status ?? "Notice"}
            {r.historical ? " · Reconstructed" : ""}
          </summary>
          <div className="space-y-2 rounded-xl bg-secondary/60 p-3">
            <p className="break-all">Reference · {r.id}</p>
            {r.original && <p className="break-all">Original · {r.original}</p>}
            <p>
              Effective {formatMuscatDateTime(r.effectiveAt)} ·{" "}
              {formatCredits(r.credits)} credits
            </p>
            <p>Issued {formatMuscatDateTime(r.issuedAt)}</p>
            {r.deliveries.map((d) => (
              <p key={d.id} className="break-words">
                {d.recipient} · {d.state} · {d.attempts} attempts {d.error}
              </p>
            ))}
            {!r.deliveries.length && <p>No email requested</p>}
            {manage &&
              r.render &&
              captureEnabled() &&
              ((r.render.status === "FAILED" && renderEnabled()) ||
                (r.render.status === "READY" &&
                  ["allowlist", "live"].includes(
                    process.env.BILLING_EMAIL_MODE ?? "",
                  ))) && (
                <DocumentAction
                  targets={targets}
                  action={r.render.status === "FAILED" ? "RETRY" : "RESEND"}
                  recordId={r.id}
                />
              )}
          </div>
        </details>
      ))}
      {paid && manage && captureEnabled() && (
        <DocumentAction targets={targets} action="BACKFILL" />
      )}
    </section>
  );
}

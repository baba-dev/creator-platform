"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

type Scope = { channel: "online" | "manual"; paymentId: string };
export function DocumentAction({
  targets,
  action,
  recordId,
}: {
  targets: Scope[];
  action: "BACKFILL" | "RETRY" | "RESEND";
  recordId?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const keys = useRef(new Map<string, string>());
  const title =
    action === "RESEND"
      ? "Resend to owner"
      : action === "RETRY"
        ? "Retry PDF"
        : targets.length > 1
          ? "Reconstruct " + targets.length + " payments"
          : "Reconstruct missing documents";
  return (
    <div className="space-y-2 text-sm">
      {!open ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setOpen(true);
            setMessage("");
          }}
        >
          {title}
        </Button>
      ) : (
        <form
          className="space-y-3 rounded-xl border border-border bg-background p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const reason = new FormData(e.currentTarget).get("reason");
            setBusy(true);
            setMessage("");
            let count = 0;
            let issue = "";
            try {
              for (const t of targets) {
                const fingerprint = JSON.stringify([
                  t,
                  action,
                  recordId,
                  reason,
                ]);
                const key =
                  keys.current.get(fingerprint) ?? crypto.randomUUID();
                keys.current.set(fingerprint, key);
                const response = await fetch("/api/admin/payments/documents", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ ...t, action, reason, recordId, key }),
                });
                const r = await response.json();
                if (!response.ok) {
                  issue = r.message || "Refresh before retrying.";
                  if (response.status === 429) break;
                  continue;
                }
                count++;
                keys.current.delete(fingerprint);
              }
              setMessage(
                issue
                  ? (targets.length > 1 ? count + " completed. " : "") + issue
                  : action === "BACKFILL"
                    ? "Records checked. No emails sent."
                    : "Request queued.",
              );
              if (!issue) setOpen(false);
            } catch {
              setMessage("Refresh to check the outcome before retrying.");
            } finally {
              setBusy(false);
              router.refresh();
            }
          }}
        >
          <b>{title}</b>
          <p className="text-xs text-muted-foreground">
            {action === "BACKFILL"
              ? "Use verified history and the current workspace name. Historical copies are labelled and send no emails."
              : action === "RETRY"
                ? "Render the original snapshot again."
                : "This sends an email to the current verified owner. Check any uncertain delivery with the mail provider first."}
          </p>
          {action === "RESEND" ? (
            <label className="block text-xs">
              Reason
              <select
                name="reason"
                className="mt-1 block h-11 w-full rounded-lg border border-border bg-background px-2 text-sm"
              >
                <option value="OWNER_REQUEST">Owner requested a copy</option>
                <option value="DELIVERY_FAILURE">
                  Delivery failure verified
                </option>
              </select>
            </label>
          ) : (
            <input
              type="hidden"
              name="reason"
              value={action === "RETRY" ? "RENDER_FAILURE" : "HISTORICAL_COPY"}
            />
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? "Working…" : "Confirm"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Back
            </Button>
          </div>
        </form>
      )}
      {message && (
        <p role="status" className="text-xs">
          {message}
        </p>
      )}
    </div>
  );
}

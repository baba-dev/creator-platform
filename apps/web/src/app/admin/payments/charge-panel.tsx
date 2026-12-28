"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DeskCharge } from "@aiwa/payments";
import { Button } from "@/components/ui/button";
import {
  formatBaisa,
  formatCredits,
  formatMuscatDateTime,
  muscatLocalDateTimeToIso,
} from "@/lib/format-baisa";

const field =
  "min-h-11 w-full min-w-0 rounded-xl border border-input bg-background px-3 text-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring";
const label = (s: string) =>
  s[0] + s.slice(1).toLowerCase().replaceAll("_", " ");
const currency = (s: string | bigint) => formatBaisa(BigInt(s));
type Actor = { id: string; name: string };
type Row = DeskCharge["cases"][number];
const actionLabels: Record<string, string> = {
  APPROVE: "Approve",
  CANCEL: "Cancel request",
  ASSIGN: "Change owner",
  WON: "Record win",
  LOST: "Record chargeback loss",
  WITHDRAWN: "Record withdrawal",
  REOPEN: "Reopen dispute",
  SUBMIT_EVIDENCE: "Log evidence submitted",
  WRITE_OFF: "Write off shortfall",
  MATCH: "Verify return ID",
  CLEAR_REVIEW: "Close reconciled review",
};
function options(row: Row, actor: string) {
  const other = row.requester !== actor;
  const items: string[] = [];
  if (row.state === "REQUESTED" && other) items.push("APPROVE");
  if (["REQUESTED", "APPROVED"].includes(row.state)) items.push("CANCEL");
  if (row.kind === "DISPUTE") {
    if (["EVIDENCE_REQUIRED", "REOPENED"].includes(row.state))
      items.push("SUBMIT_EVIDENCE");
    if (
      other &&
      ["EVIDENCE_REQUIRED", "UNDER_REVIEW", "REOPENED"].includes(row.state)
    )
      items.push("WON", "LOST", "WITHDRAWN");
    if (other && ["LOST", "WON", "WITHDRAWN"].includes(row.state))
      items.push("REOPEN");
  }
  if (
    other &&
    BigInt(row.shortfall) > 0n &&
    ["LOST", "CONFIRMED"].includes(row.state)
  )
    items.push("WRITE_OFF");
  if (
    row.active &&
    !row.providerActionId &&
    ["UNKNOWN", "CONFLICT"].includes(row.state)
  )
    items.push("MATCH");
  if (row.active) items.push("ASSIGN");
  return items;
}
export function ChargePanel({
  charge: c,
  actor,
  admins,
}: {
  charge: DeskCharge;
  actor: string;
  admins: Actor[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [editing, setEditing] = useState(false);
  const [kind, setKind] = useState("REFUND"),
    [amount, setAmount] = useState(""),
    [action, setAction] = useState(""),
    [selected, setSelected] = useState<Row | null>(null);
  const key = useRef({ body: "", id: "" });
  const who = (id: string) =>
    admins.find((a) => a.id === id)?.name ?? "Former administrator";
  const open = c.cases.find((row) => row.active);
  const remaining = BigInt(c.principal) - BigInt(c.applied),
    external = BigInt(c.external) - BigInt(c.returned);
  const fixed = kind === "VOID" || kind === "EXTERNAL";
  const requested =
    kind === "VOID"
      ? remaining
      : kind === "EXTERNAL"
        ? external
        : /^\d{1,12}$/.test(amount)
          ? BigInt(amount)
          : 0n;
  const grant = BigInt(c.grant),
    principal = BigInt(c.principal),
    used = BigInt(c.applied);
  const credits =
    (grant * (used + requested)) / principal - (grant * used) / principal;
  const shortfall =
    credits > BigInt(c.balance) ? credits - BigInt(c.balance) : 0n;
  const queued =
    c.queued ||
    (!!open &&
      ["SUBMITTING", "APPROVED", "VERIFYING", "PENDING", "DECLINED"].includes(
        open.state,
      ));
  useEffect(() => {
    if (!queued) return;
    let attempts = 0;
    const interval = setInterval(() => {
      router.refresh();
      if (++attempts === 12) clearInterval(interval);
    }, 5000);
    return () => clearInterval(interval);
  }, [queued, router]);
  async function send(data: object) {
    const body = JSON.stringify(data);
    if (key.current.body !== body)
      key.current = { body, id: crypto.randomUUID() };
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/admin/payments/cases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentId: c.paymentId,
          transactionId: c.transactionId,
          key: key.current.id,
          ...data,
        }),
      });
      setMessage(
        (await r.json()).message || "Request unavailable. Try again shortly.",
      );
      if (r.ok) {
        key.current = { body: "", id: "" };
        setAction("");
        setEditing(false);
        setSelected(null);
      }
      router.refresh();
    } catch {
      setMessage("Request could not be confirmed. Refresh before retrying.");
    } finally {
      setBusy(false);
    }
  }
  function decide(row: Row | null, name: string) {
    setSelected(row);
    setAction(name);
    setEditing(false);
    setMessage("");
  }
  return (
    <section className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            {c.funded ? "Original charge" : "Extra charge"} · {c.mode}
          </p>
          <h3 className="mt-1 font-display text-xl font-semibold">
            {currency(c.principal)} · {c.method ?? "Paymob"}
          </h3>
          <p className="break-all text-xs text-muted-foreground">
            Transaction {c.transactionId}
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() => send({ action: "CHECK" })}
        >
          Verify charge
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {c.queued
          ? "Waiting for a gateway check"
          : c.result === "VERIFIED" && c.checked
            ? "Verified " +
              formatMuscatDateTime(new Date(c.checked)) +
              " · " +
              (c.voided ? "Voided" : c.settled ? "Settled" : "Unsettled")
            : "Verify the original sale to check eligibility."}
      </p>
      {!c.funded && (
        <p className="text-xs font-semibold text-warning">
          No credits were granted for this charge. Wallet impact is zero.
        </p>
      )}
      {c.checked && (
        <div className="grid grid-cols-2 gap-3 rounded-xl bg-secondary/60 p-3 text-xs">
          <div>
            Remaining principal
            <p className="mt-1 text-base font-semibold tabular-nums">
              {currency(remaining)}
            </p>
          </div>
          <div>
            Available credits
            <p className="mt-1 text-base font-semibold tabular-nums">
              {formatCredits(BigInt(c.balance))}
            </p>
          </div>
        </div>
      )}
      {external !== 0n && (
        <p className="text-sm text-destructive">
          Gateway and recorded returns differ by {currency(external)}. Reconcile
          before requesting another payment action.
        </p>
      )}
      {!open && c.checked && remaining > 0n && !editing && !action && (
        <Button
          size="sm"
          onClick={() => {
            setKind(
              external > 0n ? "EXTERNAL" : c.settled ? "REFUND" : "DISPUTE",
            );
            setEditing(true);
          }}
        >
          Open a case
        </Button>
      )}
      {editing && !open && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const d = new FormData(e.currentTarget);
            void send({
              action: "OPEN",
              kind,
              amount: String(requested),
              reference: d.get("reference"),
              basis: d.get("basis") ?? "PROVIDER_RECORD",
              ...(kind === "DISPUTE"
                ? {
                    fee: d.get("fee") || "0",
                    deadline: muscatLocalDateTimeToIso(
                      String(d.get("deadline")),
                    ),
                  }
                : {}),
            });
          }}
        >
          <label className="block">
            Case type
            <select
              className={field}
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              {external > 0n ? (
                <option value="EXTERNAL">
                  Record verified external return
                </option>
              ) : (
                <>
                  <option value="REFUND" disabled={!c.settled}>
                    Refund settled charge
                  </option>
                  <option
                    value="VOID"
                    disabled={
                      c.settled ||
                      c.method !== "Card" ||
                      remaining !== principal
                    }
                  >
                    Void entire card charge
                  </option>
                  <option value="DISPUTE">Dispute or chargeback</option>
                </>
              )}
            </select>
          </label>
          {["REFUND", "VOID"].includes(kind) && (
            <label className="block">
              Approval basis
              <select name="basis" className={field}>
                {c.funded ? (
                  <>
                    <option value="WRITTEN_AGREEMENT">Written agreement</option>
                    <option value="LEGAL_REQUIREMENT">Legal requirement</option>
                  </>
                ) : (
                  <option value="DUPLICATE">Duplicate charge</option>
                )}
              </select>
            </label>
          )}
          <label className="block">
            {kind === "DISPUTE" ? "Provider dispute ID" : "Evidence reference"}
            <input
              name="reference"
              required
              minLength={3}
              maxLength={80}
              className={field}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Use an internal ID only. Keep customer information and evidence
            files in the approved system.
          </p>
          <label className="block">
            Amount in baisa
            <input
              className={field}
              inputMode="numeric"
              required
              readOnly={fixed}
              maxLength={12}
              value={fixed ? String(requested) : amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          {kind === "DISPUTE" && (
            <>
              <Deadline />
              <label className="block">
                Provider fee in baisa
                <input
                  name="fee"
                  className={field}
                  inputMode="numeric"
                  defaultValue="0"
                />
              </label>
            </>
          )}
          <div
            className="rounded-xl border border-border p-3 text-sm tabular-nums"
            aria-live="polite"
          >
            {currency(requested)} · {formatCredits(credits)} credits affected
            <p className="mt-1 text-xs text-muted-foreground">
              Original grant {formatCredits(grant)} · Previously adjusted{" "}
              {currency(used)}
            </p>
            {shortfall > 0n && (
              <p className="text-destructive">
                Shortfall of {formatCredits(shortfall)} credits
              </p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">
              A different administrator must approve. Opening this case moves no
              money.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy || requested <= 0n || requested > remaining}
            >
              Request review
            </Button>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => setEditing(false)}
            >
              Back
            </Button>
          </div>
        </form>
      )}
      {c.cases.map((row) => (
        <article key={row.id} className="space-y-2 border-t border-border pt-4">
          <div className="flex flex-wrap justify-between gap-2 font-semibold">
            <span>
              {label(row.kind)} · {currency(row.amount)}
            </span>
            <span className="text-primary">{label(row.state)}</span>
          </div>
          <p className="break-all text-xs">
            {label(row.basis)} · {row.reference}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Owner {who(row.assignee)} · Requested by {who(row.requester)}
            {row.approver && " · Approved by " + who(row.approver)}
          </p>
          <p className="text-xs tabular-nums">
            {row.target} credits affected · {row.held} held · {row.recovered}{" "}
            reversed
          </p>
          {row.shortfall !== "0" && (
            <p className="text-destructive">
              {row.shortfall} credits outstanding
            </p>
          )}
          {row.writtenOff !== "0" && (
            <p>{row.writtenOff} credits written off</p>
          )}
          {row.providerActionId && (
            <p className="text-xs">Paymob return · {row.providerActionId}</p>
          )}
          {row.kind === "DISPUTE" && (
            <div className="rounded-xl bg-secondary p-3 text-xs leading-relaxed">
              {row.deadline && (
                <b>
                  Evidence due {formatMuscatDateTime(new Date(row.deadline))}
                </b>
              )}
              <p>
                Fee {currency(row.fee)}. Check the receipt, purchase
                authorization, grant, usage totals, prior returns and policy
                version. Submit evidence in the Paymob portal, then record its
                receipt here.
              </p>
            </div>
          )}
          {row.state === "REQUESTED" && row.requester === actor && (
            <p className="text-xs text-muted-foreground">
              Waiting for a second administrator.
            </p>
          )}
          {["UNKNOWN", "CONFLICT"].includes(row.state) && (
            <p role="alert">
              Outcome uncertain. Check Paymob before any further action. No
              automatic resubmission.
            </p>
          )}
          {!editing && !action && (
            <div className="flex flex-wrap gap-2">
              {options(row, actor).map((a) => (
                <Button
                  key={a}
                  size="sm"
                  variant="secondary"
                  disabled={
                    busy ||
                    (a === "APPROVE" &&
                      ((row.kind === "REFUND" && !c.refundEnabled) ||
                        (row.kind === "VOID" && !c.voidEnabled)))
                  }
                  onClick={() => decide(row, a)}
                >
                  {actionLabels[a]}
                </Button>
              ))}
            </div>
          )}
          {row.state === "REQUESTED" &&
            ((row.kind === "REFUND" && !c.refundEnabled) ||
              (row.kind === "VOID" && !c.voidEnabled)) && (
              <p className="text-xs text-muted-foreground">
                Gateway submissions are disabled for this action.
              </p>
            )}
          <details>
            <summary className="cursor-pointer py-2 text-xs font-semibold">
              Case history
            </summary>
            {row.events.map((ev, i) => (
              <p
                key={i}
                className="break-all py-1 text-xs text-muted-foreground"
              >
                {label(ev.action)} · {ev.actor ? who(ev.actor) : "Worker"} ·{" "}
                {dateTime(ev.date)} {ev.evidence}
              </p>
            ))}
          </details>
        </article>
      ))}
      {c.funded && c.review && !open && !editing && !action && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => decide(null, "CLEAR_REVIEW")}
        >
          Close reconciled review
        </Button>
      )}
      {action && (
        <form
          className="space-y-3 rounded-xl border border-warning/40 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void send({
              action,
              caseId: selected?.id,
              version: selected?.version,
              evidence: data.get("evidence") || undefined,
              assignee: data.get("assignee") || undefined,
              deadline: data.get("deadline")
                ? muscatLocalDateTimeToIso(String(data.get("deadline")))
                : undefined,
            });
          }}
        >
          <h4 className="font-semibold">{actionLabels[action]}</h4>
          {selected && (
            <p>
              {label(selected.kind)} · {currency(selected.amount)} ·{" "}
              {selected.target} credits affected
            </p>
          )}
          {action === "ASSIGN" ? (
            <label className="block">
              Finance owner
              <select className={field} name="assignee">
                {admins.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="block">
              {action === "MATCH"
                ? "Paymob return transaction ID"
                : "Decision reference"}
              <input
                className={field}
                minLength={3}
                maxLength={80}
                name="evidence"
                required
              />
            </label>
          )}
          {action === "APPROVE" &&
            selected &&
            BigInt(selected.target) > BigInt(c.balance) && (
              <p role="alert" className="text-destructive text-xs">
                {formatCredits(BigInt(selected.target) - BigInt(c.balance))}{" "}
                credits unavailable.{" "}
                {selected.basis === "WRITTEN_AGREEMENT"
                  ? "Approval requires sufficient available credits."
                  : "Only available credits can be recovered. Finance must review any shortfall."}
              </p>
            )}
          {action === "REOPEN" && <Deadline />}
          {action === "APPROVE" && selected && (
            <p className="text-xs">
              {["VOID", "REFUND"].includes(selected.kind)
                ? "Approval holds credits and queues a Paymob " +
                  selected.kind.toLowerCase() +
                  "."
                : selected.kind === "DISPUTE"
                  ? "Approval reserves available credits."
                  : "This records a completed return and reverses available credits."}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="destructive" disabled={busy}>
              Confirm {actionLabels[action]?.toLowerCase()}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => setAction("")}
            >
              Back
            </Button>
          </div>
        </form>
      )}
      <p className="text-xs text-muted-foreground" role="status">
        {busy ? "Saving…" : message}
      </p>
    </section>
  );
}
function dateTime(iso: string) {
  return formatMuscatDateTime(new Date(iso));
}
function Deadline() {
  return (
    <label className="block">
      Evidence deadline in Muscat
      <input type="datetime-local" className={field} name="deadline" required />
    </label>
  );
}

export function RepaymentForm({
  paymentId,
  amount,
}: {
  paymentId: string;
  amount: string;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const router = useRouter();
  return (
    <form
      className="space-y-3 rounded-2xl border border-border p-4 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        const reference = new FormData(e.currentTarget).get("reference");
        setBusy(true);
        try {
          const response = await fetch("/api/admin/payments/cases", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "MANUAL_REPAID",
              key: crypto.randomUUID(),
              paymentId,
              reference,
            }),
          });
          setMessage(
            response.ok
              ? "Repayment recorded."
              : (await response.json()).message ||
                  "Check your reference and try again.",
          );
          router.refresh();
        } catch {
          setMessage(
            "Refresh the payment to check whether the reference was recorded.",
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="font-semibold">Off-platform repayment</h3>
      <p className="text-muted-foreground">
        The wallet reversal is complete. Only record this if {currency(amount)}{" "}
        has also been returned to the payer. This creates a permanent audit
        record and sends no money.
      </p>
      <label className="block">
        Repayment reference
        <input
          className={field}
          required
          name="reference"
          minLength={3}
          maxLength={80}
          pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{2,79}"
          placeholder="Internal ID only"
        />
      </label>
      <Button size="sm" disabled={busy} type="submit">
        Record repayment of {currency(amount)}
      </Button>
      <p role="status">{message}</p>
    </form>
  );
}

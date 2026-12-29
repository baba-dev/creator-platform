import { createHash, randomUUID } from "node:crypto";
import PDFDocument from "pdfkit/js/pdfkit.standalone.js";
import bidiFactory from "bidi-js";
import sharp from "sharp";
import { db } from "@aiwa/db";
import { type BillingRecord, renderEnabled } from "@aiwa/payments";
import { loadBillingAssets } from "./billing-assets";

declare const __BILLING_ASSETS__: ReturnType<typeof loadBillingAssets>;
const bidi = bidiFactory();
const ink = "#191826",
  purple = "#6434C6",
  muted = "#565263";
const stamp = (date: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Muscat",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
const titles: Record<string, string> = {
  PURCHASE: "Payment receipt",
  VOID: "Card void",
  REFUND: "Refund confirmed",
  LOSS: "Chargeback",
  RECOVERY: "Chargeback reversed",
  REVERSED: "Credit reversal",
  REPAID: "Repayment recorded",
};

// Reorder runs visually. Fontkit shapes each Arabic run in logical order.
function workspace(doc: PDFKit.PDFDocument, name: string) {
  const text = name.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").trim();
  const levels = bidi.getEmbeddingLevels(text);
  const indices = bidi.getReorderedIndices(text, levels);
  const parts: { arabic: boolean; start: number; end: number; rtl: boolean }[] =
    [];
  for (const i of indices) {
    const rtl = !!((levels.levels[i] ?? 0) % 2),
      arabic = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/u.test(text[i]!);
    const last = parts.at(-1);
    if (
      last &&
      last.rtl === rtl &&
      last.arabic === arabic &&
      (rtl ? last.start - 1 === i : last.end + 1 === i)
    ) {
      last.start = Math.min(last.start, i);
      last.end = Math.max(last.end, i);
    } else parts.push({ arabic, start: i, end: i, rtl });
  }
  let x = 48,
    y = 377;
  doc.fillColor(ink).fontSize(13);
  for (const part of parts) {
    doc.font(part.arabic ? "Arabic" : "Body");
    const segment = text.slice(part.start, part.end + 1);
    for (const value of segment.split(/(\s+)/u)) {
      if (!value) continue;
      const chunks =
        doc.widthOfString(value) > 490
          ? (value.match(/.{1,30}/gu) ?? [])
          : [value];
      for (const chunk of chunks) {
        const width = doc.widthOfString(chunk);
        if (x + width > 547) {
          x = 48;
          y += 23;
        }
        if (y > 470) throw Error("Workspace name exceeds supported layout");
        doc.text(chunk, x, y - (part.arabic ? 3 : 0), { lineBreak: false });
        x += width;
      }
    }
  }
}

export async function receiptPdf(r: BillingRecord) {
  if (!titles[r.kind] || r.version !== 1) throw Error("Unsupported document");
  const a =
    typeof __BILLING_ASSETS__ === "undefined"
      ? loadBillingAssets()
      : __BILLING_ASSETS__;
  const logo = await sharp(Buffer.from(a.logo, "base64"))
    .resize(430)
    .png()
    .toBuffer();
  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    info: { Title: titles[r.kind], Author: r.issuer, CreationDate: r.issuedAt },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c) => chunks.push(Buffer.from(c)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc
    .registerFont("Body", Buffer.from(a.body, "base64"))
    .registerFont("Heading", Buffer.from(a.display, "base64"))
    .registerFont("Arabic", Buffer.from(a.arabic, "base64"));
  const label = (
    str: string,
    x: number,
    y: number,
    size = 10,
    color = muted,
    font = "Body",
  ) =>
    doc
      .font(font)
      .fontSize(size)
      .fillColor(color)
      .text(str, x, y, { lineBreak: false });
  doc.rect(0, 0, 596, 7).fill(purple);
  doc.image("data:image/png;base64," + logo.toString("base64"), 48, 44, {
    fit: [134, 42],
  });
  label(
    "WALLET  /  " + (r.historical ? "RECONSTRUCTED COPY" : "PAYMENTS"),
    370,
    59,
    10,
    purple,
    "Heading",
  );
  label(titles[r.kind]!, 48, 113, 33, ink, "Heading");
  label("Reference    " + r.id, 49, 168);
  doc.roundedRect(48, 207, 499, 115, 15).fill("#F1EDFC");
  const omr =
    r.amountBaisa / 1000n +
    "." +
    (r.amountBaisa % 1000n).toString().padStart(3, "0");
  label(
    r.kind === "REVERSED" ? "ORIGINAL PAYMENT" : "AMOUNT",
    70,
    230,
    10,
    purple,
    "Heading",
  );
  label(omr + " OMR", 70, 256, 24, ink, "Heading");
  label("CREDIT CHANGE", 349, 230, 10, purple, "Heading");
  label(
    (r.creditChange > 0n ? "+" : "") + r.creditChange.toLocaleString("en-US"),
    349,
    256,
    24,
    ink,
    "Heading",
  );
  label("WORKSPACE", 48, 351, 10, muted, "Heading");
  workspace(doc, r.workspace);
  const lines = [
    ["Payment method", r.method],
    ["Effective in Muscat", stamp(r.effectiveAt)],
    ["Issued in Muscat", stamp(r.issuedAt)],
    ...(r.originalId ? [["Original receipt", r.originalId]] : []),
  ];
  lines.forEach(([k, v], i) => {
    const y = 512 + i * 36;
    doc
      .moveTo(48, y - 10)
      .lineTo(547, y - 10)
      .strokeColor("#DDD8D2")
      .stroke();
    label(k!, 48, y);
    label(v!, 207, y, 11, ink);
  });
  const note = !r.funded
    ? "Extra charge returned. No credits were issued for this charge."
    : r.kind === "REVERSED"
      ? "Wallet adjustment only. Repayment is recorded separately."
      : r.kind === "REPAID"
        ? "Finance recorded a repayment outside Paymob."
        : r.kind === "REFUND" || r.kind === "VOID"
          ? "Bank processing times may vary."
          : "Keep this record for your workspace.";
  label(note, 48, 684, 10, ink);
  label(
    "For help, open Wallet & billing and include the reference above.",
    48,
    724,
  );
  doc.rect(0, 770, 596, 72).fill("#F7F4ED");
  label(r.issuer, 48, 795, 12, ink, "Heading");
  label(
    "Payment record only. This document is not a tax invoice.",
    236,
    797,
    10,
  );
  doc.end();
  return done;
}

export async function runBillingPdfs(stopping = () => false) {
  if (!renderEnabled()) return;
  const due = await db.billingRender.findMany({
    where: {
      status: { in: ["PENDING", "RENDERING"] },
      nextAt: { lte: new Date() },
    },
    orderBy: { nextAt: "asc" },
    select: { record: true, attempts: true },
    take: 5,
  });
  for (const { record, attempts } of due) {
    if (stopping()) return;
    const claim = randomUUID(),
      recordId = record.id;
    const leased = await db.billingRender.updateMany({
      where: {
        recordId,
        status: { in: ["PENDING", "RENDERING"] },
        nextAt: { lte: new Date() },
        attempts,
      },
      data: {
        status: "RENDERING",
        nextAt: new Date(Date.now() + 120000),
        attempts: { increment: 1 },
        claim,
      },
    });
    if (!leased.count) continue;
    let pdf: Buffer | undefined;
    try {
      pdf = await receiptPdf(record);
      if (pdf.length > 2000000) pdf = undefined;
    } catch {
      /* Never print customer data. */
    }
    const status = pdf ? "READY" : attempts >= 2 ? "FAILED" : "PENDING";
    await db.$transaction(async (tx) => {
      const posted = await tx.billingRender.updateMany({
        where: { recordId, claim },
        data: {
          status,
          claim: null,
          nextAt: new Date(Date.now() + 60000 * (attempts + 1)),
          ...(pdf
            ? {
                pdf: new Uint8Array(pdf),
                sha256: createHash("sha256").update(pdf).digest("hex"),
              }
            : {}),
        },
      });
      if (posted.count)
        await tx.auditEvent.create({
          data: {
            targetType: "BillingRecord",
            targetId: recordId,
            organizationId: record.organizationId,
            action: "billing.render_" + status.toLowerCase(),
          },
        });
    });
  }
}

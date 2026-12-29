import {
  currentBillingRecipient,
  billingPaused,
  deliveryAudit,
} from "./billing";
import { createHash } from "node:crypto";
import type { ServerEnv } from "@aiwa/config";
import { db } from "@aiwa/db";
import nodemailer from "nodemailer";
import { senderForKind, type MailKind } from "./index";

type SmtpTransport = ReturnType<typeof nodemailer.createTransport>;
type TransportEntry = { fingerprint: string; transport: SmtpTransport };
const transporters = new Map<MailKind, TransportEntry>();

export function smtpCredentialsForKind(
  env: ServerEnv,
  kind: MailKind,
): { user: string; password: string } {
  if (kind === "SECURITY") {
    return { user: env.SMTP_USER, password: env.SMTP_PASSWORD };
  }
  return {
    user: env.ROUTINE_USER ?? env.SMTP_USER,
    password: env.ROUTINE_USER_PASSWORD ?? env.SMTP_PASSWORD,
  };
}

function getTransporter(env: ServerEnv, kind: MailKind): SmtpTransport {
  const credentials = smtpCredentialsForKind(env, kind);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        env.SMTP_HOST,
        env.SMTP_PORT,
        env.SMTP_EHLO_NAME,
        credentials.user,
        credentials.password,
        env.SMTP_POOL_MAX_CONNECTIONS,
        env.SMTP_POOL_MAX_MESSAGES,
        env.SMTP_CONNECTION_TIMEOUT_MS,
        env.SMTP_GREETING_TIMEOUT_MS,
        env.SMTP_SOCKET_TIMEOUT_MS,
      ]),
    )
    .digest("hex");
  const existing = transporters.get(kind);
  if (existing?.fingerprint === fingerprint) return existing.transport;

  existing?.transport.close();
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    name: env.SMTP_EHLO_NAME,
    secure: true,
    pool: true,
    maxConnections: env.SMTP_POOL_MAX_CONNECTIONS,
    maxMessages: env.SMTP_POOL_MAX_MESSAGES,
    connectionTimeout: env.SMTP_CONNECTION_TIMEOUT_MS,
    greetingTimeout: env.SMTP_GREETING_TIMEOUT_MS,
    socketTimeout: env.SMTP_SOCKET_TIMEOUT_MS,
    auth: {
      user: credentials.user,
      pass: credentials.password,
    },
    tls: {
      servername: env.SMTP_HOST,
      rejectUnauthorized: true,
    },
  });
  transporters.set(kind, { fingerprint, transport });
  return transport;
}

export async function verifySmtpTransport(env: ServerEnv): Promise<void> {
  await getTransporter(env, "SECURITY").verify();
  await getTransporter(env, "ROUTINE").verify();
}

export async function closeSmtpTransport(): Promise<void> {
  for (const entry of transporters.values()) entry.transport.close();
  transporters.clear();
}

export async function sendMailViaSmtp(
  env: ServerEnv,
  message: {
    kind: MailKind;
    to: string;
    subject: string;
    text: string;
    html: string;
    messageId?: string;
  },
): Promise<{ providerMessageId: string }> {
  const info = await getTransporter(env, message.kind).sendMail({
    from: { name: "Aiwa Creators", address: senderForKind(env, message.kind) },
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    messageId: message.messageId,
  });

  return { providerMessageId: info.messageId };
}

export async function processMailMessage(
  env: ServerEnv,
  id: string,
  attemptNumber: number,
  maxAttempts: number,
  deliver: typeof sendMailViaSmtp = sendMailViaSmtp,
): Promise<{ sent: boolean; terminal: boolean }> {
  const current = await db.mailMessage.findUnique({ where: { id } });
  if (!current) return { sent: false, terminal: true };
  if (["SENT", "FAILED", "SUPPRESSED"].includes(current.status)) {
    return { sent: current.status === "SENT", terminal: true };
  }

  const claimed = await db.mailMessage.updateMany({
    where: { id, status: { in: ["PENDING", "QUEUED", "RETRY"] } },
    data: {
      status: "SENDING",
      sendingAt: new Date(),
      attemptCount: { increment: 1 },
      lastErrorCode: null,
      lastErrorMessage: null,
    },
  });
  if (claimed.count !== 1) return { sent: false, terminal: false };

  const message = await db.mailMessage.findUniqueOrThrow({ where: { id } });
  const billing = message.template.startsWith("billing.v2.");
  if (billing) {
    if (billingPaused()) {
      await db.mailMessage.update({
        where: { id },
        data: {
          status: "RETRY",
          nextAttemptAt: new Date(Date.now() + 300000),
          sendingAt: null,
          attemptCount: { decrement: 1 },
        },
      });
      return { sent: false, terminal: false };
    }
    if (!(await currentBillingRecipient(id, message.recipient))) {
      await db.$transaction(async (tx) => {
        await tx.mailMessage.update({
          where: { id },
          data: {
            status: "SUPPRESSED",
            sendingAt: null,
            textBody: "[suppressed]",
            htmlBody: "[suppressed]",
          },
        });
        await deliveryAudit(tx, id, "suppressed");
      });
      return { sent: false, terminal: true };
    }
    await deliveryAudit(db, id, "sending");
  }
  let accepted = false;
  try {
    const result = await deliver(env, {
      kind: message.kind,
      to: message.recipient,
      subject: message.subject,
      text: message.textBody,
      html: message.htmlBody,
      messageId: `<mail-${message.id}@creator.aiwamediagroup.com>`,
    });
    accepted = true;
    await db.$transaction(async (tx) => {
      await tx.mailMessage.update({
        where: { id },
        data: {
          status: "SENT",
          providerMessageId: result.providerMessageId,
          sentAt: new Date(),
          nextAttemptAt: null,
          sendingAt: null,
          textBody: message.sensitive
            ? "[redacted after delivery]"
            : message.textBody,
          htmlBody: message.sensitive
            ? "[redacted after delivery]"
            : message.htmlBody,
        },
      });
      if (billing) await deliveryAudit(tx, id, "smtp_accepted");
    });
    return { sent: true, terminal: true };
  } catch (error) {
    const failure = classifySmtpFailure(error);
    const uncertain =
      billing &&
      (accepted ||
        [
          "SMTP_ETIMEDOUT",
          "SMTP_ECONNECTION",
          "SMTP_ECONNRESET",
          "SMTP_ESOCKET",
          "SMTP_TRANSPORT",
        ].includes(failure.code));
    const terminal =
      uncertain || !failure.retryable || attemptNumber >= maxAttempts;
    const highDelays = [30_000, 120_000, 600_000, 1_800_000];
    const normalDelays = [60_000, 300_000, 1_200_000, 3_600_000];
    const delays = message.priority === "HIGH" ? highDelays : normalDelays;
    const delay =
      delays[Math.min(Math.max(attemptNumber - 1, 0), delays.length - 1)] ??
      delays[delays.length - 1]!;
    await db.mailMessage.update({
      where: { id },
      data: {
        status: terminal ? "FAILED" : "RETRY",
        failedAt: terminal ? new Date() : null,
        nextAttemptAt: terminal ? null : new Date(Date.now() + delay),
        sendingAt: null,
        lastErrorCode: uncertain
          ? "DELIVERY_UNCERTAIN"
          : billing
            ? "BILLING_TRANSPORT"
            : failure.code,
        lastErrorMessage: billing
          ? "Billing delivery needs review."
          : failure.message.slice(0, 2000),
      },
    });
    if (billing)
      await deliveryAudit(
        db,
        id,
        uncertain ? "uncertain" : terminal ? "failed" : "retry",
      );
    if (!terminal) throw billing ? new Error("Retry billing delivery") : error;
    return { sent: false, terminal: true };
  }
}

export async function recoverStaleMailDeliveries(
  staleBefore: Date,
): Promise<number> {
  // An interrupted financial email may already have reached SMTP.
  const stale = await db.mailMessage.findMany({
    where: {
      template: { startsWith: "billing.v2." },
      status: "SENDING",
      sendingAt: { lt: staleBefore },
    },
    select: { id: true },
    take: 100,
  });
  for (const { id } of stale)
    await db.$transaction(async (tx) => {
      const claim = await tx.mailMessage.updateMany({
        where: { id, status: "SENDING", sendingAt: { lt: staleBefore } },
        data: {
          status: "FAILED",
          failedAt: new Date(),
          sendingAt: null,
          lastErrorCode: "DELIVERY_UNCERTAIN",
        },
      });
      if (claim.count) await deliveryAudit(tx, id, "uncertain");
    });
  const result = await db.mailMessage.updateMany({
    where: {
      NOT: { template: { startsWith: "billing.v2." } },
      status: "SENDING",
      sendingAt: { lt: staleBefore },
    },
    data: {
      status: "RETRY",
      sendingAt: null,
      nextAttemptAt: new Date(),
      lastErrorCode: "WORKER_INTERRUPTED",
      lastErrorMessage:
        "Mail delivery was interrupted before completion was recorded. Delivery will be retried with the same Message-ID.",
    },
  });
  return result.count;
}

export function classifySmtpFailure(error: unknown): {
  retryable: boolean;
  code: string;
  message: string;
} {
  const message = error instanceof Error ? error.message : "Unknown SMTP error";
  const responseCode =
    typeof error === "object" &&
    error !== null &&
    "responseCode" in error &&
    typeof error.responseCode === "number"
      ? error.responseCode
      : undefined;
  const transportCode =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : undefined;

  if (responseCode && responseCode >= 500) {
    return { retryable: false, code: `SMTP_${responseCode}`, message };
  }

  if (transportCode === "EENVELOPE" && responseCode && responseCode >= 400) {
    return {
      retryable: responseCode < 500,
      code: `SMTP_${responseCode}`,
      message,
    };
  }

  return {
    retryable: true,
    code: responseCode
      ? `SMTP_${responseCode}`
      : transportCode
        ? `SMTP_${transportCode}`
        : "SMTP_TRANSPORT",
    message,
  };
}

import { runBillingPdfs } from "./billing-pdf";
import { reconcilePayments, runPaymentCases } from "@aiwa/payments";
import { publishScheduled, reconcileLearnConversions } from "@aiwa/learn";
import { enqueueTerminalPush, reconcileTerminalPush } from "./web-push";
import { createHash, randomUUID } from "node:crypto";
import { hostPressure } from "./host-pressure";
import { mediaAlerts } from "@aiwa/assets/worker-health";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { workerQueues } from "./roles";
import {
  withMediaCapacity,
  configureMediaCapacityGate,
} from "@aiwa/assets/media-capacity";
import sharp from "sharp";
import {
  withDatabaseMediaCapacity,
  runMediaTask,
  ensureMediaTask,
  reviewExpiredMediaTasks,
} from "./media-tasks";
import { assetJobOptions, retainFailedAssetJob } from "./asset-dispatch";
import { parseServerEnv } from "@aiwa/config";
import { db, type Prisma } from "@aiwa/db";
import {
  failJob,
  processImageJob,
  processVideoPollJob,
  processVideoSubmitJob,
  processVoiceJob,
} from "@aiwa/generation/process";
import {
  createVoiceJob,
  DEFAULT_PRESET_VOICE_KEY,
  failUnconfiguredTextJob,
  processTextJob,
  recoverReservedTextJobs,
  processTranscriptionJob,
  projectTextJobToChat,
  reconcileRecentTextChatProjections,
} from "@aiwa/generation";
import { processProviderToolExecution } from "@aiwa/generation/media-tools";
import { mailJobId, dispatchBillingMail } from "@aiwa/mail";
import {
  closeSmtpTransport,
  processMailMessage,
  recoverStaleMailDeliveries,
} from "@aiwa/mail/transport";
import {
  createBytePlusMediaKitProvider,
  createBytePlusProvider,
} from "@aiwa/providers/byteplus";
import { createNvidiaProvider } from "@aiwa/providers/nvidia";
import { createGroqProvider } from "@aiwa/providers/groq";
import { createGeminiProvider } from "@aiwa/providers/gemini";
import { createCloudflareAiProvider } from "@aiwa/providers/cloudflare";
import {
  DelayedError,
  Queue,
  Worker,
  type Processor,
  type WorkerOptions,
} from "bullmq";
import Redis from "ioredis";
import {
  processAssetDerivatives,
  processAssetMetadata,
  purgeExpiredAssets,
  purgeMediaAttemptOutputs,
} from "./assets";
import { failImageOperation, processImageOperation } from "./image-operations";
import { failVideoRender, processVideoRender } from "./video-renders";
import { processReasoningJob } from "./reasoning";
import { reapExpiredRecoveryJobs } from "./reaper";
import {
  missingSubmissionProvider,
  applyTenantFairness,
  interleaveGenerationWork,
} from "./generation-dispatch";
import {
  acquireProviderLease,
  releaseProviderLease,
  renewProviderLease,
  seedanceConcurrencySpec,
  type ProviderConcurrencySpec,
} from "./provider-concurrency";

configureMediaCapacityGate(withDatabaseMediaCapacity);

function deterministicWorkerUuid(value: string): string {
  const digest = createHash("sha256").update(value).digest("hex");
  const variantNibble = (
    (Number.parseInt(digest[16]!, 16) & 0x3) |
    0x8
  ).toString(16);
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `5${digest.slice(13, 16)}`,
    `${variantNibble}${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join("-");
}

async function ensureTextChatAutoVoice(jobId: string): Promise<void> {
  const job = await db.generationJob.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      status: true,
      organizationId: true,
      projectId: true,
      createdById: true,
      chatThreadId: true,
      requestPayload: true,
      outputPayload: true,
    },
  });
  if (!job || job.status !== "SUCCEEDED" || !job.chatThreadId) return;

  const requestPayload =
    job.requestPayload &&
    typeof job.requestPayload === "object" &&
    !Array.isArray(job.requestPayload)
      ? (job.requestPayload as Record<string, unknown>)
      : {};
  const chatOptions =
    requestPayload.chatOptions &&
    typeof requestPayload.chatOptions === "object" &&
    !Array.isArray(requestPayload.chatOptions)
      ? (requestPayload.chatOptions as Record<string, unknown>)
      : {};
  if (chatOptions.autoVoice !== true) return;

  const outputPayload =
    job.outputPayload &&
    typeof job.outputPayload === "object" &&
    !Array.isArray(job.outputPayload)
      ? (job.outputPayload as Record<string, unknown>)
      : {};
  const content =
    typeof outputPayload.content === "string"
      ? outputPayload.content.trim()
      : "";
  if (!content) return;

  const clientRequestId =
    typeof requestPayload.clientRequestId === "string"
      ? requestPayload.clientRequestId
      : null;
  if (!clientRequestId) return;

  const [thread, assistantMessage] = await Promise.all([
    db.chatThread.findUnique({
      where: { id: job.chatThreadId },
      select: { id: true, organizationId: true, createdById: true },
    }),
    db.chatMessage.findUnique({
      where: {
        threadId_clientRequestId_role: {
          threadId: job.chatThreadId,
          clientRequestId,
          role: "assistant",
        },
      },
    }),
  ]);
  if (
    !thread ||
    thread.organizationId !== job.organizationId ||
    thread.createdById !== job.createdById ||
    !assistantMessage
  )
    return;

  const currentMetadata =
    assistantMessage.metadata &&
    typeof assistantMessage.metadata === "object" &&
    !Array.isArray(assistantMessage.metadata)
      ? (assistantMessage.metadata as Record<string, unknown>)
      : {};
  if (typeof currentMetadata.audioJobId === "string") return;

  const now = new Date();
  const voiceModel = await db.providerModel.findFirst({
    where: {
      mediaKind: "VOICE",
      provider: "BYTEPLUS",
      providerModelId: "seed-tts-2.0",
      enabled: true,
    },
    include: {
      priceVersions: {
        where: {
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        },
        orderBy: { effectiveFrom: "desc" },
        take: 1,
      },
    },
  });
  const price = voiceModel?.priceVersions[0];
  if (!voiceModel || !price) return;

  const voiceKey =
    typeof chatOptions.voiceKey === "string"
      ? chatOptions.voiceKey
      : DEFAULT_PRESET_VOICE_KEY;
  const speechRate =
    typeof chatOptions.speechRate === "number" &&
    chatOptions.speechRate >= 0.5 &&
    chatOptions.speechRate <= 2
      ? chatOptions.speechRate
      : 1;
  const voiceIdempotencyKey = deterministicWorkerUuid(
    [
      "chat-auto-voice-v2",
      job.id,
      voiceModel.id,
      price.id,
      voiceKey,
      String(speechRate),
      content,
    ].join("\u0000"),
  );
  const voiceJob = await createVoiceJob(job.createdById, {
    organizationId: job.organizationId,
    projectId: job.projectId,
    modelId: voiceModel.id,
    priceVersionId: price.id,
    idempotencyKey: voiceIdempotencyKey,
    text: content,
    voiceKey,
    speechRate,
    format: "mp3",
  });

  await db.$transaction(async (tx) => {
    const current = await tx.chatMessage.findUnique({
      where: {
        threadId_clientRequestId_role: {
          threadId: job.chatThreadId!,
          clientRequestId,
          role: "assistant",
        },
      },
    });
    if (!current) return;
    const metadata =
      current.metadata &&
      typeof current.metadata === "object" &&
      !Array.isArray(current.metadata)
        ? (current.metadata as Record<string, unknown>)
        : {};
    if (typeof metadata.audioJobId === "string") return;
    await tx.chatMessage.update({
      where: { id: current.id },
      data: { metadata: { ...metadata, audioJobId: voiceJob.id } },
    });
  });
}

const env = parseServerEnv();
const instanceId = randomUUID();
const PROVIDER_CAPACITY_RETRY_MS = 15_000;
sharp.concurrency(env.MEDIA_THREADS);
sharp.cache({ memory: 32, files: 0, items: 32 });
const selectedQueues = workerQueues(env.WORKER_ROLE);
const owns = (queue: string) => selectedQueues.includes(queue);
let stalledSinceStart = 0;
const workers: Worker[] = [];
const queues: Queue[] = [];
function createWorker(
  name: string,
  processor: Processor<Record<string, unknown>>,
  options: WorkerOptions,
): Worker | undefined {
  if (!owns(name)) return undefined;
  const worker = new Worker<Record<string, unknown>>(name, processor, options);
  workers.push(worker);
  worker.on("error", () =>
    log("error", "Worker connection failed", { queue: name }),
  );
  worker.on("stalled", (jobId) => {
    stalledSinceStart += 1;
    log("error", "Queue lock lost; job stalled", { queue: name, jobId });
  });
  return worker;
}
function createQueue(name: string): Queue | undefined {
  if (!owns(name)) return undefined;
  const queue = new Queue(name, { connection: redis, prefix: "aiwa" });
  queues.push(queue);
  queue.on("error", () =>
    log("error", "Queue connection failed", { queue: name }),
  );
  return queue;
}
const redis = new Redis(env.REDIS_URL, {
  enableReadyCheck: true,
  maxRetriesPerRequest: null,
});

function log(
  level: "info" | "error",
  message: string,
  fields: Readonly<Record<string, unknown>> = {},
): void {
  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    service: "creator-platform-worker",
    version: env.APP_VERSION,
    role: env.WORKER_ROLE,
    instanceId,
    message,
    ...fields,
  });

  if (level === "error") console.error(entry);
  else console.info(entry);
}

const maintenanceWorker = createWorker(
  "maintenance",
  async (job) => {
    log("info", "maintenance job received", {
      jobId: job.id,
      jobName: job.name,
    });
    return { processedAt: new Date().toISOString() };
  },
  { connection: redis, concurrency: 1, prefix: "aiwa" },
);

maintenanceWorker?.on("completed", (job) => {
  log("info", "job completed", { jobId: job.id, queue: job.queueName });
});
maintenanceWorker?.on("failed", (job, error) => {
  log("error", "job failed", {
    jobId: job?.id,
    queue: job?.queueName,
    errorName: error.name,
  });
});

const mailQueue = createQueue("mail");

const mailWorker = createWorker(
  "mail",
  async (job) => {
    if (!env.MAIL_ENABLED) return;
    if (
      typeof job.data.mailId !== "string" ||
      typeof job.data.attemptNumber !== "number"
    ) {
      throw new Error("Invalid mail queue payload");
    }
    await processMailMessage(env, job.data.mailId, job.data.attemptNumber, 5);
  },
  { connection: redis, prefix: "aiwa", concurrency: 3 },
);

mailWorker?.on("error", () => log("error", "Mail queue connection failed"));
mailWorker?.on("failed", (job, error) =>
  log("error", "Mail delivery attempt failed", {
    mailId: job?.data?.mailId,
    attemptsMade: job?.attemptsMade,
    errorName: error.name,
    errorMessage: error.message,
  }),
);

const providerToolQueue = createQueue("provider-tools");
const mediaKitProvider =
  owns("provider-tools") && env.BYTEPLUS_MEDIAKIT_API_KEY
    ? createBytePlusMediaKitProvider({
        apiKey: env.BYTEPLUS_MEDIAKIT_API_KEY,
        baseUrl: env.BYTEPLUS_MEDIAKIT_BASE_URL,
        requestTimeoutMs: env.BYTEPLUS_MEDIAKIT_REQUEST_TIMEOUT_MS,
        idleTimeoutMs: env.BYTEPLUS_MEDIAKIT_IDLE_TIMEOUT_MS,
      })
    : null;

const providerToolWorker = createWorker(
  "provider-tools",
  async (job) => {
    if (
      typeof job.data.executionId !== "string" ||
      job.data.executionId !== job.id
    ) {
      throw new Error("Invalid provider-tool queue payload");
    }
    if (!mediaKitProvider) {
      throw new Error("BytePlus MediaKit provider is not configured");
    }
    await processProviderToolExecution(job.data.executionId, mediaKitProvider);
  },
  { connection: redis, prefix: "aiwa", concurrency: 2 },
);

providerToolWorker?.on("failed", (job, error) =>
  log("error", "Provider-tool delivery failed; database state retained", {
    executionId: job?.data?.executionId,
    errorName: error.name,
  }),
);

const generationQueue = createQueue("generation");
const hasBytePlusVisionCredentials = Boolean(
  env.BYTEPLUS_VISION_ACCESS_KEY_ID && env.BYTEPLUS_VISION_SECRET_ACCESS_KEY,
);
const hasBytePlusCredentials =
  Boolean(env.BYTEPLUS_API_KEY) ||
  Boolean(env.BYTEPLUS_SPEECH_API_KEY) ||
  hasBytePlusVisionCredentials;
const hasBytePlus = owns("generation") && hasBytePlusCredentials;
const bytePlusProvider = hasBytePlus
  ? createBytePlusProvider({
      apiKey: env.BYTEPLUS_API_KEY,
      region: env.BYTEPLUS_REGION,
      modelArkBaseUrl: env.BYTEPLUS_MODELARK_BASE_URL,
      visionAccessKeyId: env.BYTEPLUS_VISION_ACCESS_KEY_ID,
      visionSecretAccessKey: env.BYTEPLUS_VISION_SECRET_ACCESS_KEY,
      visionBaseUrl: env.BYTEPLUS_VISION_BASE_URL,
      speechBaseUrl: env.BYTEPLUS_SPEECH_BASE_URL,
      speechApiKey: env.BYTEPLUS_SPEECH_API_KEY,
      speechAppKey: env.BYTEPLUS_SPEECH_APP_KEY,
      requestTimeoutMs: env.BYTEPLUS_REQUEST_TIMEOUT_MS,
      idleTimeoutMs: env.BYTEPLUS_IDLE_TIMEOUT_MS,
    })
  : null;

const externalProviderRole = owns("generation") || owns("reasoning");
const groqProvider =
  externalProviderRole && env.GROQ_API_KEY
    ? createGroqProvider({
        apiKey: env.GROQ_API_KEY,
        baseUrl: env.GROQ_BASE_URL,
        defaultModel: env.GROQ_DEFAULT_MODEL,
        requestTimeoutMs: env.GROQ_REQUEST_TIMEOUT_MS,
        idleTimeoutMs: env.GROQ_IDLE_TIMEOUT_MS,
      })
    : null;
const geminiProvider =
  externalProviderRole && env.GEMINI_API_KEY
    ? createGeminiProvider({
        apiKey: env.GEMINI_API_KEY,
        baseUrl: env.GEMINI_BASE_URL,
        defaultModel: env.GEMINI_DEFAULT_MODEL,
        requestTimeoutMs: env.GEMINI_REQUEST_TIMEOUT_MS,
        idleTimeoutMs: env.GEMINI_IDLE_TIMEOUT_MS,
      })
    : null;
const nvidiaProvider =
  externalProviderRole && env.NVIDIA_API_KEY
    ? createNvidiaProvider({
        apiKey: env.NVIDIA_API_KEY,
        baseUrl: env.NVIDIA_BASE_URL,
        defaultModel:
          env.NVIDIA_REASONING_MODEL ||
          "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
        requestTimeoutMs: env.NVIDIA_REQUEST_TIMEOUT_MS,
        idleTimeoutMs: env.NVIDIA_IDLE_TIMEOUT_MS,
      })
    : null;
const cloudflareProvider =
  externalProviderRole && env.CLOUDFLARE_API_TOKEN && env.CLOUDFLARE_ACCOUNT_ID
    ? createCloudflareAiProvider({
        apiToken: env.CLOUDFLARE_API_TOKEN,
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        baseUrl: env.CLOUDFLARE_AI_BASE_URL,
        requestTimeoutMs: env.CLOUDFLARE_REQUEST_TIMEOUT_MS,
        idleTimeoutMs: env.CLOUDFLARE_IDLE_TIMEOUT_MS,
      })
    : null;

async function videoProviderLeaseSpec(
  jobId: string,
): Promise<ProviderConcurrencySpec | null> {
  const job = await db.generationJob.findUnique({
    where: { id: jobId },
    select: {
      requestPayload: true,
      providerModel: {
        select: {
          providerModelId: true,
          capabilities: true,
        },
      },
    },
  });
  if (!job) return null;
  return seedanceConcurrencySpec({
    providerModelId: job.providerModel.providerModelId,
    capabilities: job.providerModel.capabilities,
    requestPayload: job.requestPayload,
  });
}

async function releaseVideoLeaseIfTerminal(
  jobId: string,
  spec: ProviderConcurrencySpec | null,
): Promise<void> {
  if (!spec) return;
  const current = await db.generationJob.findUnique({
    where: { id: jobId },
    select: { status: true },
  });
  if (!current || current.status !== "PROCESSING") {
    await releaseProviderLease(redis, spec, jobId);
  }
}

const generationWorker = createWorker(
  "generation",
  async (job, token) => {
    if (typeof job.data.jobId !== "string" || job.data.jobId !== job.id)
      throw new Error("Invalid generation queue payload");
    switch (job.name) {
      case "image":
        if (!bytePlusProvider)
          throw new Error("BytePlus generation provider is not configured");
        await processImageJob(job.data.jobId, bytePlusProvider);
        return;
      case "video-submit": {
        if (!bytePlusProvider)
          throw new Error("BytePlus generation provider is not configured");
        const spec = await videoProviderLeaseSpec(job.data.jobId);
        if (
          spec &&
          !(await acquireProviderLease(redis, spec, job.data.jobId))
        ) {
          if (!token)
            throw new Error("Generation queue lock token is unavailable");
          const retryAt = Date.now() + PROVIDER_CAPACITY_RETRY_MS;
          await job.moveToDelayed(retryAt, token);
          log("info", "Video submission deferred by provider capacity", {
            generationJobId: job.data.jobId,
            providerCapacityKey: spec.key,
            providerOperatingLimit: spec.limit,
            retryAt: new Date(retryAt).toISOString(),
          });
          throw new DelayedError();
        }
        try {
          await processVideoSubmitJob(job.data.jobId, bytePlusProvider);
        } finally {
          await releaseVideoLeaseIfTerminal(job.data.jobId, spec);
        }
        return;
      }
      case "video-poll": {
        if (!bytePlusProvider)
          throw new Error("BytePlus generation provider is not configured");
        const spec = await videoProviderLeaseSpec(job.data.jobId);
        if (spec) await renewProviderLease(redis, spec, job.data.jobId);
        try {
          await processVideoPollJob(job.data.jobId, bytePlusProvider);
        } finally {
          await releaseVideoLeaseIfTerminal(job.data.jobId, spec);
        }
        return;
      }
      case "voice":
        if (!bytePlusProvider)
          throw new Error("BytePlus generation provider is not configured");
        await processVoiceJob(job.data.jobId, bytePlusProvider);
        return;
      case "transcription":
        if (!groqProvider)
          throw new Error("Groq transcription provider is not configured");
        await processTranscriptionJob(job.data.jobId, groqProvider);
        return;
      case "text": {
        const row = await db.generationJob.findUnique({
          where: { id: job.data.jobId },
          select: { providerModel: { select: { provider: true } } },
        });
        if (!row) throw new Error("Generation job was not found");
        switch (row.providerModel.provider) {
          case "BYTEPLUS":
            if (!bytePlusProvider)
              throw new Error("BytePlus text provider is not configured");
            await processTextJob(job.data.jobId, bytePlusProvider);
            break;
          case "NVIDIA":
            if (!nvidiaProvider)
              throw new Error("NVIDIA text provider is not configured");
            await processTextJob(job.data.jobId, nvidiaProvider);
            break;
          case "GROQ":
            if (!groqProvider)
              throw new Error("Groq text provider is not configured");
            await processTextJob(job.data.jobId, groqProvider);
            break;
          case "GEMINI":
            if (!geminiProvider)
              throw new Error("Gemini text provider is not configured");
            await processTextJob(job.data.jobId, geminiProvider);
            break;
          case "CLOUDFLARE":
            if (!cloudflareProvider)
              throw new Error("Cloudflare text provider is not configured");
            await processTextJob(job.data.jobId, cloudflareProvider);
            break;
          default:
            throw new Error(
              "Selected provider does not support text generation",
            );
        }
        // Projection and optional voice are post-settlement side effects.
        // If either transiently fails, BullMQ can retry this worker job; the
        // provider call/financial settlement stay idempotent and are not redone.
        await projectTextJobToChat(job.data.jobId);
        await ensureTextChatAutoVoice(job.data.jobId);
        return;
      }
      default:
        throw new Error("Unknown generation queue job");
    }
  },
  {
    connection: redis,
    prefix: "aiwa",
    concurrency: env.GENERATION_WORKER_CONCURRENCY,
  },
);

generationWorker?.on("completed", (job) => {
  if (typeof job?.data?.jobId !== "string") return;
  void enqueueTerminalPush(job.data.jobId)
    .then(() => reconcileTerminalPush())
    .catch(() => log("error", "Web push notification enqueue failed"));
});

// Durable sweep recovers completion events lost to process crashes. It never
// retries a billable provider request or mutates settlement.
if (generationWorker) {
  const pushSweep = setInterval(() => {
    void reconcileTerminalPush().catch(() =>
      log("error", "Web push reconciliation failed"),
    );
  }, 60_000);
  pushSweep.unref();
  void reconcileTerminalPush().catch(() =>
    log("error", "Initial web push reconciliation failed"),
  );
}

generationWorker?.on("error", () =>
  log("error", "Generation queue connection failed"),
);
generationWorker?.on("failed", (job, error) =>
  log("error", "Generation processing failed; recovery remains queued", {
    jobId: job?.id,
    attemptsMade: job?.attemptsMade,
    errorName: error.name,
    errorMessage: error.message,
  }),
);

const assetQueue = createQueue("asset-ingestion");

const assetWorker = createWorker(
  "asset-ingestion",
  async (job) =>
    withMediaCapacity(async () => {
      retainFailedAssetJob(job);
      if (job.name === "media-task" && typeof job.data.taskId === "string") {
        const task = await db.mediaTask.findUnique({
          where: { id: job.data.taskId },
        });
        if (!task) return;
        await runMediaTask(task.id, async () => {
          if (task.kind === "IMAGE_EDIT")
            await processImageOperation(task.targetId);
          else if (task.kind === "VIDEO_RENDER")
            await processVideoRender(task.targetId);
          else if (task.kind === "METADATA")
            await processAssetMetadata(task.targetId);
          else await processAssetDerivatives(task.targetId, task.kind);
        });
        return;
      }
      // Legacy delivery can precede discovery; import its previous attempts too.
      if (
        job.name === "image-edit" &&
        typeof job.data.operationId === "string"
      ) {
        const operation = await db.imageOperation.findUnique({
          where: { id: job.data.operationId },
        });
        if (!operation) return;
        const task = await ensureMediaTask({
          targetId: operation.id,
          organizationId: operation.organizationId,
          kind: "IMAGE_EDIT",
          legacyAttempts: job.attemptsMade,
        });
        await runMediaTask(task.id, () => processImageOperation(operation.id));
        return;
      }
      if (
        job.name === "video-render" &&
        typeof job.data.renderId === "string"
      ) {
        const render = await db.videoRender.findUnique({
          where: { id: job.data.renderId },
        });
        if (!render) return;
        const task = await ensureMediaTask({
          targetId: render.id,
          organizationId: render.organizationId,
          kind: "VIDEO_RENDER",
          legacyAttempts: job.attemptsMade,
        });
        await runMediaTask(task.id, () => processVideoRender(render.id));
        return;
      }
      if (job.name === "derive" && typeof job.data.assetId === "string") {
        const asset = await db.asset.findUnique({
          where: { id: job.data.assetId },
          include: { variants: true },
        });
        if (!asset) return;
        if (needsAssetMetadata(asset)) {
          const metadataTask = await ensureMediaTask({
            targetId: asset.id,
            organizationId: asset.organizationId,
            kind: "METADATA",
            legacyAttempts: job.attemptsMade,
          });
          await runMediaTask(metadataTask.id, () =>
            processAssetMetadata(asset.id),
          );
        }
        for (const kind of derivativeKinds(asset.mediaKind)) {
          if (asset.variants.some((variant) => variant.kind === kind)) continue;
          const task = await ensureMediaTask({
            targetId: asset.id,
            organizationId: asset.organizationId,
            kind,
            legacyAttempts: job.attemptsMade,
          });
          await runMediaTask(task.id, () =>
            processAssetDerivatives(asset.id, kind),
          );
        }
        return;
      }
      throw new Error("Invalid media queue payload");
    }),
  { connection: redis, prefix: "aiwa", concurrency: 1, autorun: false },
);

assetWorker?.on("error", () =>
  log("error", "Asset ingestion queue connection failed"),
);
assetWorker?.on("failed", (job) => {
  log("error", "Media delivery failed; durable state retained", {
    jobId: job?.id,
  });
});
function needsAssetMetadata(asset: {
  mediaKind: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
}): boolean {
  if (asset.mediaKind === "IMAGE") {
    return asset.width === null || asset.height === null;
  }
  if (asset.mediaKind === "VIDEO") {
    return (
      asset.width === null || asset.height === null || asset.durationMs === null
    );
  }
  return asset.mediaKind === "AUDIO" && asset.durationMs === null;
}

function derivativeKinds(
  kind: string,
): ("THUMBNAIL" | "PREVIEW" | "POSTER" | "STORYBOARD" | "WAVEFORM")[] {
  return kind === "IMAGE"
    ? ["THUMBNAIL", "PREVIEW"]
    : kind === "VIDEO"
      ? ["POSTER", "STORYBOARD"]
      : kind === "AUDIO"
        ? ["WAVEFORM"]
        : [];
}
async function importTask(
  targetId: string,
  organizationId: string,
  kind: Parameters<typeof ensureMediaTask>[0]["kind"],
  legacyId: string,
) {
  if (!assetQueue) throw new Error("Media role required");
  const legacy = await assetQueue.getJob(legacyId);
  return ensureMediaTask({
    targetId,
    organizationId,
    kind,
    legacyAttempts: legacy?.attemptsMade,
    legacyFailed: legacy ? (await legacy.getState()) === "failed" : false,
  });
}

let mediaReady = false;
async function startMediaWorker(): Promise<void> {
  if (!assetQueue || !assetWorker) return;
  await assetQueue.setGlobalConcurrency(1);
  if (isShuttingDown) return;
  if (!env.MEDIA_PROCESSING_ENABLED) {
    await assetQueue.pause();
    log("info", "Media processing paused; queued tasks retained");
    return;
  }
  await assetQueue.resume();
  mediaReady = true;
  void assetWorker.run().catch(() => {
    mediaReady = false;
    log("error", "Media worker stopped; queued tasks retained");
  });
}
void startMediaWorker().catch(() =>
  log("error", "Media worker startup failed; queued tasks retained"),
);

let gcDispatching = false;
async function dispatchGarbageCollection() {
  if (isShuttingDown || gcDispatching) return;
  gcDispatching = true;
  try {
    await purgeMediaAttemptOutputs().catch((error: unknown) => {
      log("error", "Media attempt cleanup failed; retries remain eligible", {
        errorName: error instanceof Error ? error.name : "UnknownError",
        errorMessage: error instanceof Error ? error.message : "Unknown",
      });
    });
    await purgeExpiredAssets().catch((error: unknown) => {
      log("error", "Asset purge failed; retries remain eligible", {
        errorName: error instanceof Error ? error.name : "UnknownError",
        errorMessage: error instanceof Error ? error.message : "Unknown",
      });
    });
  } finally {
    gcDispatching = false;
  }
}

let operationScanCursor: string | undefined;
let renderScanCursor: string | undefined;
let cleanupScanCursor: string | undefined;
let assetScanCursor: string | undefined;
let assetDispatching = false;
async function dispatchAssets() {
  if (isShuttingDown || assetDispatching || !mediaReady || !assetQueue) return;
  assetDispatching = true;
  try {
    await reviewExpiredMediaTasks();
    const operations = await db.imageOperation.findMany({
      where: {
        ...(operationScanCursor ? { id: { gt: operationScanCursor } } : {}),
        OR: [
          { status: "PENDING" },
          {
            status: "PROCESSING",
            processingAt: { lt: new Date(Date.now() - 5 * 60_000) },
          },
        ],
      },
      select: { id: true, organizationId: true },
      orderBy: { id: "asc" },
      take: 50,
    });
    operationScanCursor =
      operations.length === 50
        ? operations[operations.length - 1]!.id
        : undefined;
    for (const operation of operations)
      await importTask(
        operation.id,
        operation.organizationId,
        "IMAGE_EDIT",
        `image-edit-${operation.id}`,
      );
    const renders = await db.videoRender.findMany({
      where: {
        ...(renderScanCursor ? { id: { gt: renderScanCursor } } : {}),
        OR: [
          { status: "PENDING" },
          {
            status: "PROCESSING",
            processingAt: { lt: new Date(Date.now() - 6 * 60_000) },
          },
        ],
      },
      select: { id: true, organizationId: true },
      orderBy: { id: "asc" },
      take: 20,
    });
    renderScanCursor =
      renders.length === 20 ? renders[renders.length - 1]!.id : undefined;
    for (const render of renders)
      await importTask(
        render.id,
        render.organizationId,
        "VIDEO_RENDER",
        `video-render-${render.id}`,
      );
    const assets = await db.asset.findMany({
      where: {
        status: "READY",
        ...(assetScanCursor ? { id: { gt: assetScanCursor } } : {}),
        OR: [
          {
            mediaKind: "IMAGE",
            OR: [
              { width: null },
              { height: null },
              { variants: { none: { kind: "PREVIEW" } } },
              { variants: { none: { kind: "THUMBNAIL" } } },
            ],
          },
          {
            mediaKind: "VIDEO",
            OR: [
              { width: null },
              { height: null },
              { durationMs: null },
              { variants: { none: { kind: "POSTER" } } },
              { variants: { none: { kind: "STORYBOARD" } } },
            ],
          },
          {
            mediaKind: "AUDIO",
            OR: [
              { durationMs: null },
              { variants: { none: { kind: "WAVEFORM" } } },
            ],
          },
        ],
      },
      include: { variants: true },
      orderBy: { id: "asc" },
      take: 100,
    });
    assetScanCursor =
      assets.length === 100 ? assets[assets.length - 1]!.id : undefined;
    for (const asset of assets) {
      if (needsAssetMetadata(asset)) {
        await importTask(asset.id, asset.organizationId, "METADATA", asset.id);
      }
      for (const kind of derivativeKinds(asset.mediaKind)) {
        if (asset.variants.some((variant) => variant.kind === kind)) continue;
        await importTask(asset.id, asset.organizationId, kind, asset.id);
      }
    }
    const tasks = await db.mediaTask.findMany({
      where: {
        status: { in: ["PENDING", "RETRY_WAIT"] },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: 100,
    });
    for (const task of tasks) {
      const jobId = `media-${task.id}-${task.cycle}-${task.attemptCount}`;
      const wakeup = await assetQueue.getJob(jobId);
      if (wakeup) {
        const state = await wakeup.getState();
        if (!["completed", "failed"].includes(state)) continue;
        await wakeup.remove();
      }
      await assetQueue.add(
        "media-task",
        { taskId: task.id },
        { ...assetJobOptions, jobId, attempts: 1 },
      );
    }
    const failed = await db.mediaTask.findMany({
      where: {
        status: "FAILED",
        kind: { in: ["IMAGE_EDIT", "VIDEO_RENDER"] },
        ...(cleanupScanCursor ? { id: { gt: cleanupScanCursor } } : {}),
      },
      orderBy: { id: "asc" },
      take: 100,
    });
    cleanupScanCursor =
      failed.length === 100 ? failed[failed.length - 1]!.id : undefined;
    for (const task of failed) {
      if (task.kind === "IMAGE_EDIT") await failImageOperation(task.targetId);
      else await failVideoRender(task.targetId);
    }
  } catch (error) {
    log("error", "Asset derivative dispatch unavailable", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  } finally {
    assetDispatching = false;
  }
}

const reasoningQueue = createQueue("reasoning");

const reasoningProviders = {
  NVIDIA: nvidiaProvider ?? undefined,
  GROQ: groqProvider ?? undefined,
  GEMINI: geminiProvider ?? undefined,
  CLOUDFLARE: cloudflareProvider ?? undefined,
};
const reasoningWorker = createWorker(
  "reasoning",
  async (job) => {
    // Let the processor record a definitive configuration failure on the
    // durable job even if the last reasoning credential was removed.
    await processReasoningJob(job, reasoningProviders);
  },
  { connection: redis, prefix: "aiwa", concurrency: 2 },
);

reasoningWorker?.on("error", () =>
  log("error", "Reasoning queue connection failed"),
);
reasoningWorker?.on("failed", (job, error) =>
  log("error", "Reasoning job failed", {
    jobId: job?.id,
    attemptsMade: job?.attemptsMade,
    errorName: error.name,
    errorMessage: error.message,
  }),
);

let isShuttingDown = false;
let mailDispatching = false;
async function dispatchMail() {
  if (isShuttingDown || mailDispatching || !env.MAIL_ENABLED || !mailQueue)
    return;
  mailDispatching = true;
  try {
    const now = new Date();
    const recovered = await recoverStaleMailDeliveries(
      new Date(now.getTime() - 10 * 60 * 1000),
    );
    if (recovered > 0) {
      log("error", "Recovered stale interrupted mail deliveries", {
        recovered,
      });
    }

    try {
      await dispatchBillingMail(env.APP_URL);
    } catch {
      log("error", "Billing notices deferred");
    }
    const rows = await db.mailMessage.findMany({
      where: {
        OR: [
          { status: "PENDING" },
          { status: "QUEUED" },
          { status: "RETRY", nextAttemptAt: { lte: now } },
        ],
      },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
      take: 100,
    });

    for (const row of rows) {
      if (isShuttingDown) break;
      const jobId = mailJobId(row.id);
      const existing = await mailQueue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (["failed", "completed"].includes(state)) {
          await existing.remove();
        } else {
          if (row.status !== "QUEUED") {
            await db.mailMessage.updateMany({
              where: {
                id: row.id,
                status: row.status,
                attemptCount: row.attemptCount,
              },
              data: { status: "QUEUED", queuedAt: new Date() },
            });
          }
          continue;
        }
      }
      await mailQueue.add(
        "deliver",
        { mailId: row.id, attemptNumber: row.attemptCount + 1 },
        {
          jobId,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: 100,
        },
      );
      await db.mailMessage.updateMany({
        where: {
          id: row.id,
          status: row.status,
          attemptCount: row.attemptCount,
        },
        data: { status: "QUEUED", queuedAt: new Date() },
      });
    }
  } catch (error) {
    log("error", "Mail dispatch unavailable; outbox rows retained", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      errorMessage: error instanceof Error ? error.message : "Unknown",
    });
  } finally {
    mailDispatching = false;
  }
}

let providerToolDispatching = false;
async function dispatchProviderTools() {
  if (
    isShuttingDown ||
    providerToolDispatching ||
    !providerToolQueue ||
    !mediaKitProvider
  )
    return;

  providerToolDispatching = true;
  try {
    const now = new Date();
    const staleSubmittingBefore = new Date(now.getTime() - 60_000);
    const rows = await db.providerToolExecution.findMany({
      where: {
        OR: [
          {
            status: "QUEUED",
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
          },
          {
            status: "SUBMITTING",
            updatedAt: { lt: staleSubmittingBefore },
          },
          {
            status: "PROCESSING",
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
          },
        ],
      },
      select: { id: true, organizationId: true, status: true },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: 100,
    });

    for (const execution of applyTenantFairness(rows)) {
      if (isShuttingDown) break;
      const existing = await providerToolQueue.getJob(execution.id);
      if (existing) {
        const state = await existing.getState();
        if (["failed", "completed"].includes(state)) await existing.remove();
        else continue;
      }
      await providerToolQueue.add(
        execution.status === "PROCESSING" ? "poll" : "submit",
        { executionId: execution.id },
        {
          jobId: execution.id,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: 100,
        },
      );
    }
  } catch (error) {
    log(
      "error",
      "Provider-tool dispatch unavailable; database executions retained",
      {
        errorName: error instanceof Error ? error.name : "UnknownError",
      },
    );
  } finally {
    providerToolDispatching = false;
  }
}

let generationDispatching = false;
let lastChatProjectionRepairAt = 0;
let generationSubmitCursor: string | null = null;
let generationPollCursor: string | null = null;
const GENERATION_BATCH_SIZE = 100;

async function dispatchGeneration() {
  if (isShuttingDown || generationDispatching || !generationQueue) return;
  generationDispatching = true;
  try {
    await reapExpiredRecoveryJobs();
    await recoverReservedTextJobs();
    if (Date.now() - lastChatProjectionRepairAt >= 60_000) {
      lastChatProjectionRepairAt = Date.now();
      try {
        await reconcileRecentTextChatProjections(100);
      } catch (error) {
        log("error", "Character-chat projection repair deferred", {
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }

    // 1. Fetch new submissions with keyset cursor rotation
    const submitWhere: Prisma.GenerationJobWhereInput = {
      status: "QUEUED",
      OR: [
        { providerModel: { enabled: true } },
        { providerModel: { mediaKind: "TEXT" } },
        { providerModel: { mediaKind: "VIDEO" } },
      ],
    };
    if (generationSubmitCursor) {
      submitWhere.id = { gt: generationSubmitCursor };
    }

    let queuedRows = await db.generationJob.findMany({
      where: submitWhere,
      select: {
        id: true,
        status: true,
        organizationId: true,
        requestPayload: true,
        providerModel: {
          select: { mediaKind: true, provider: true, providerModelId: true },
        },
      },
      orderBy: { id: "asc" },
      take: GENERATION_BATCH_SIZE,
    });

    if (queuedRows.length < GENERATION_BATCH_SIZE) {
      if (generationSubmitCursor && queuedRows.length === 0) {
        generationSubmitCursor = null;
        queuedRows = await db.generationJob.findMany({
          where: {
            status: "QUEUED",
            OR: [
              { providerModel: { enabled: true } },
              { providerModel: { mediaKind: "TEXT" } },
              { providerModel: { mediaKind: "VIDEO" } },
            ],
          },
          select: {
            id: true,
            status: true,
            organizationId: true,
            requestPayload: true,
            providerModel: {
              select: {
                mediaKind: true,
                provider: true,
                providerModelId: true,
              },
            },
          },
          orderBy: { id: "asc" },
          take: GENERATION_BATCH_SIZE,
        });
      } else {
        generationSubmitCursor = null;
      }
    }
    if (queuedRows.length > 0) {
      generationSubmitCursor = queuedRows[queuedRows.length - 1]!.id;
    }

    // 2. Fetch provider polling jobs with separate keyset cursor rotation
    const retryBefore = new Date(Date.now() - 60 * 1000);
    const pollWhere: {
      status: "PROCESSING";
      OR: [
        { errorCode: null },
        { errorCode: { not: null }; updatedAt: { lt: Date } },
      ];
      id?: { gt: string };
    } = {
      status: "PROCESSING",
      OR: [
        { errorCode: null },
        { errorCode: { not: null }, updatedAt: { lt: retryBefore } },
      ],
    };
    if (generationPollCursor) {
      pollWhere.id = { gt: generationPollCursor };
    }

    let pollRows = await db.generationJob.findMany({
      where: pollWhere,
      select: {
        id: true,
        status: true,
        organizationId: true,
        requestPayload: true,
        providerModel: {
          select: { mediaKind: true, provider: true, providerModelId: true },
        },
      },
      orderBy: { id: "asc" },
      take: GENERATION_BATCH_SIZE,
    });

    if (pollRows.length < GENERATION_BATCH_SIZE) {
      if (generationPollCursor && pollRows.length === 0) {
        generationPollCursor = null;
        pollRows = await db.generationJob.findMany({
          where: {
            status: "PROCESSING",
            OR: [
              { errorCode: null },
              { errorCode: { not: null }, updatedAt: { lt: retryBefore } },
            ],
          },
          select: {
            id: true,
            status: true,
            organizationId: true,
            requestPayload: true,
            providerModel: {
              select: {
                mediaKind: true,
                provider: true,
                providerModelId: true,
              },
            },
          },
          orderBy: { id: "asc" },
          take: GENERATION_BATCH_SIZE,
        });
      } else {
        generationPollCursor = null;
      }
    }
    if (pollRows.length > 0) {
      generationPollCursor = pollRows[pollRows.length - 1]!.id;
    }

    // Interleave submissions and polling with tenant fairness
    const fairQueued = applyTenantFairness(queuedRows);
    const fairPoll = applyTenantFairness(pollRows);
    const jobs = interleaveGenerationWork(fairQueued, fairPoll);

    for (const job of jobs) {
      if (isShuttingDown) break;
      const queued = await generationQueue.getJob(job.id);
      if (queued) {
        const state = await queued.getState();
        if (["failed", "completed"].includes(state)) await queued.remove();
        else continue;
      }
      const mediaKind = job.providerModel.mediaKind;
      // A missing adapter cannot consume a new job. Use the existing row-locked
      // failure paths, which recheck QUEUED and preserve any in-flight charge.
      if (missingSubmissionProvider(job)) {
        if (mediaKind === "TEXT") await failUnconfiguredTextJob(job.id);
        else
          await failJob(
            job.id,
            "Generation provider is unavailable. Credits released.",
            "QUEUED",
            "PROVIDER_NOT_CONFIGURED",
          );
        continue;
      }
      let jobName: string;
      if (mediaKind === "VIDEO") {
        jobName = job.status === "QUEUED" ? "video-submit" : "video-poll";
      } else if (mediaKind === "VOICE") {
        const payload =
          job.requestPayload &&
          typeof job.requestPayload === "object" &&
          !Array.isArray(job.requestPayload)
            ? (job.requestPayload as Record<string, unknown>)
            : {};
        jobName = payload.task === "transcription" ? "transcription" : "voice";
      } else if (mediaKind === "TEXT") {
        if (job.status !== "QUEUED") continue;
        jobName = "text";
      } else {
        jobName = "image";
      }
      await generationQueue.add(
        jobName,
        { jobId: job.id },
        {
          jobId: job.id,
          attempts:
            mediaKind === "VIDEO" ||
            mediaKind === "VOICE" ||
            mediaKind === "TEXT"
              ? 1
              : 3,
          backoff: { type: "exponential", delay: 10_000 },
          removeOnComplete: true,
          removeOnFail: 100,
        },
      );
    }
  } catch (error) {
    log("error", "Generation dispatch unavailable; database jobs retained", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  } finally {
    generationDispatching = false;
  }
}

let reasoningDispatching = false;
async function dispatchReasoning() {
  if (isShuttingDown || reasoningDispatching || !reasoningQueue) return;
  reasoningDispatching = true;
  try {
    // A PROCESSING row left behind by a worker crash has an unknown provider
    // outcome. Never replay it automatically because the hosted API has no
    // request-status reconciliation endpoint.
    await db.reasoningJob.updateMany({
      where: {
        status: "PROCESSING",
        updatedAt: { lt: new Date(Date.now() - 5 * 60 * 1000) },
      },
      data: {
        status: "FAILED",
        errorCode: "WORKER_INTERRUPTED",
        errorMessage:
          "Prompt enhancement was interrupted. Retry from Studio if needed.",
        completedAt: new Date(),
      },
    });

    const jobs = await db.reasoningJob.findMany({
      where: { status: "QUEUED", providerModel: { enabled: true } },
      select: { id: true, organizationId: true },
      orderBy: { id: "asc" },
      take: 100,
    });

    for (const job of jobs) {
      if (isShuttingDown) break;
      const queued = await reasoningQueue.getJob(job.id);
      if (queued) {
        const state = await queued.getState();
        if (["failed", "completed"].includes(state)) await queued.remove();
        else continue;
      }

      await reasoningQueue.add(
        "prompt-enhancement",
        { jobId: job.id },
        {
          jobId: job.id,
          attempts: 2,
          backoff: { type: "exponential", delay: 2_000 },
          removeOnComplete: true,
          removeOnFail: 100,
        },
      );
    }
  } catch (error) {
    log("error", "Reasoning dispatch unavailable; database jobs retained", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  } finally {
    reasoningDispatching = false;
  }
}

const timers: NodeJS.Timeout[] = [];
const dispatches = new Set<Promise<void>>();
function schedule(
  queue: string,
  dispatch: () => Promise<void>,
  interval: number,
) {
  if (!owns(queue)) return;
  const run = () => {
    const pending = dispatch();
    dispatches.add(pending);
    void pending.finally(() => dispatches.delete(pending));
  };
  timers.push(setInterval(run, interval));
  run();
}
schedule("mail", dispatchMail, 5_000);
let billingBusy = false;
schedule(
  "maintenance",
  async () => {
    if (billingBusy || isShuttingDown) return;
    billingBusy = true;
    try {
      await runBillingPdfs(() => isShuttingDown);
    } catch {
      log("error", "Receipt rendering deferred");
    } finally {
      billingBusy = false;
    }
  },
  15000,
);
let checkingCases = false;
schedule(
  "maintenance",
  async () => {
    if (checkingCases || isShuttingDown) return;
    checkingCases = true;
    try {
      await runPaymentCases(() => isShuttingDown);
    } catch {
      log("error", "Financial case reconciliation deferred");
    } finally {
      checkingCases = false;
    }
  },
  30000,
);
let checkingPayments = false;
schedule(
  "maintenance",
  async () => {
    if (isShuttingDown || checkingPayments) return;
    checkingPayments = true;
    try {
      await reconcilePayments(() => isShuttingDown);
    } catch {
      log("error", "Payment reconciliation deferred");
    } finally {
      checkingPayments = false;
    }
  },
  30_000,
);
let publishingLearn = false;
schedule(
  "mail",
  async () => {
    if (publishingLearn || isShuttingDown) return;
    publishingLearn = true;
    try {
      await publishScheduled();
      await reconcileLearnConversions();
    } catch {
      log("error", "Learn scheduled publishing unavailable");
    } finally {
      publishingLearn = false;
    }
  },
  30_000,
);
schedule("generation", dispatchGeneration, 10_000);
schedule("provider-tools", dispatchProviderTools, 5_000);
schedule("reasoning", dispatchReasoning, 2_000);
schedule("asset-ingestion", dispatchAssets, 15_000);
schedule("asset-ingestion", dispatchGarbageCollection, 60_000);
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
const healthRedis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  commandTimeout: 5000,
  enableOfflineQueue: false,
});
healthRedis.on("error", () =>
  log("error", "Worker telemetry connection unavailable"),
);
const healthKey = `aiwa:worker-health:${env.WORKER_ROLE}:${instanceId}`;
let reportingHealth = false;
async function reportHealth() {
  if (reportingHealth || isShuttingDown) return;
  reportingHealth = true;
  try {
    const health = {
      instanceId,
      role: env.WORKER_ROLE,
      sampledAt: new Date().toISOString(),
      rssBytes: process.memoryUsage().rss,
      eventLoopP99Ms: Math.round(loopDelay.percentile(99) / 1e6),
      eventLoopMaxMs: Math.round(loopDelay.max / 1e6),
      stalledSinceStart,
      mediaEnabled: env.MEDIA_PROCESSING_ENABLED,
      host: await hostPressure(),
    };
    loopDelay.reset();
    log("info", "Worker health", { ...health, queues: selectedQueues });
    const alerts = mediaAlerts({
      workers: [health],
      oldestQueueAgeSeconds: 0,
      reviewCount: 0,
      failedCount: 0,
      capacityExpired: false,
      telemetryAvailable: false,
    }).filter(
      (alert) =>
        !["TELEMETRY_UNAVAILABLE", "MEDIA_PAUSED"].includes(alert.code),
    );
    if (alerts.length) log("error", "Worker resource alert", { alerts });
    await healthRedis.set(healthKey, JSON.stringify(health), "EX", 90);
  } catch {
    log("error", "Worker health publication unavailable");
  } finally {
    reportingHealth = false;
  }
}
timers.push(setInterval(() => void reportHealth(), 30_000));
healthRedis.once("ready", () => void reportHealth());

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  log("info", "worker shutting down", { signal });
  isShuttingDown = true;
  for (const timer of timers) clearInterval(timer);
  loopDelay.disable();
  await Promise.allSettled(workers.map((worker) => worker.pause(true)));

  // Cover the configured provider request deadline, a worst-case 120s media
  // transfer, and 30s for persistence/queue cleanup. Server env validation caps
  // provider request timeouts at 600s, so systemd's stop deadline can cover the
  // maximum valid configuration as well as today's defaults.
  const providerDeadlineMs = Math.max(
    env.BYTEPLUS_REQUEST_TIMEOUT_MS ?? 180_000,
    env.BYTEPLUS_MEDIAKIT_REQUEST_TIMEOUT_MS ?? 180_000,
    env.NVIDIA_REQUEST_TIMEOUT_MS ?? 60_000,
    env.GROQ_REQUEST_TIMEOUT_MS ?? 45_000,
    env.GEMINI_REQUEST_TIMEOUT_MS ?? 45_000,
    env.CLOUDFLARE_REQUEST_TIMEOUT_MS ?? 45_000,
  );
  const drainTimeoutMs = providerDeadlineMs + 120_000 + 30_000;
  const drainPromise = Promise.all([
    ...workers.map((worker) => worker.close()),
    Promise.allSettled([...dispatches]).then(() =>
      Promise.all(queues.map((queue) => queue.close())),
    ),
    ...(owns("mail") ? [closeSmtpTransport()] : []),
  ]);

  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(
      () =>
        reject(
          new Error(
            `Worker drain exceeded bounded deadline of ${drainTimeoutMs}ms`,
          ),
        ),
      drainTimeoutMs,
    );
  });

  try {
    await Promise.race([drainPromise, timeoutPromise]);
    log("info", "all worker jobs drained successfully");
  } catch (error) {
    log("error", "worker drain timed out or failed; forcing closure", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      errorMessage: error instanceof Error ? error.message : "Unknown",
    });
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }

  await healthRedis.del(healthKey).catch(() => {});
  healthRedis.disconnect();
  await db.$disconnect();
  await redis.quit();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal)
      .catch((error: unknown) => {
        log("error", "worker shutdown failed", {
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
        process.exitCode = 1;
      })
      .finally(() => process.exit());
  });
}

log("info", "worker started", {
  queues: selectedQueues,
  environment: env.APP_ENV,
  bytePlusConfigured: Boolean(bytePlusProvider),
  mediaKitConfigured: Boolean(mediaKitProvider),
  nvidiaConfigured: Boolean(nvidiaProvider),
  mailEnabled: env.MAIL_ENABLED,
  mediaEnabled: env.MEDIA_PROCESSING_ENABLED,
  mediaConcurrency: 1,
  mediaThreads: env.MEDIA_THREADS,
});

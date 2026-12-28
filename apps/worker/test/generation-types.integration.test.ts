import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalAssetStorage } from "@aiwa/assets/storage";
import { db, type Prisma } from "@aiwa/db";
import {
  createImageJob,
  createTextJob,
  createTranscriptionJob,
  createVideoJob,
  createVoiceJob,
  estimateAuthorizedGeneration,
  issueGenerationQuote,
  processTextJob,
  processTranscriptionJob,
  quoteParameters,
} from "@aiwa/generation";
import {
  processImageJob,
  processVideoPollJob,
  processVideoSubmitJob,
  processVoiceJob,
} from "@aiwa/generation/process";
import type * as Storage from "@aiwa/generation/storage";
import { createBytePlusProvider } from "@aiwa/providers/byteplus";
import { VERIFIED_ALL_MODELS } from "@aiwa/providers/catalog";
import { createGroqProvider } from "@aiwa/providers/groq";
import { quoteRequestSchema } from "@aiwa/validation";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Runs every customer generation type through quote, admission, the real
 * provider adapter, storage and settlement. Only the network is simulated, and
 * its responses follow the providers' published API references.
 */
const enabled = process.env.GENERATION_INTEGRATION_TEST === "true";
const media = vi.hoisted(() => ({
  png: Buffer.alloc(0) as Buffer,
  jpeg: Buffer.alloc(0) as Buffer,
  mp4: Buffer.alloc(0) as Buffer,
}));
vi.mock("@aiwa/generation/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof Storage>()),
  downloadImage: async (_url: string, format: "png" | "jpeg" = "png") =>
    media[format],
  downloadVideo: async () => media.mp4,
}));

const newId = () => `c${randomUUID().replaceAll("-", "").slice(0, 24)}`;
const id = newId();
const orgId = newId();
const userId = newId();
const root = mkdtempSync(join(tmpdir(), "creator-types-"));
const storage = new LocalAssetStorage(root);
const CDN = "https://media.tos-ap-southeast-1.bytepluses.com";
const previous: Array<{ id: string; enabled: boolean }> = [];
const created: string[] = [];
const environment = {
  root: process.env.ASSET_STORAGE_ROOT,
  url: process.env.APP_URL,
};
let mp3: Buffer;

type Model = { id: string; priceId: string };
const models = new Map<string, Model>();
const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

function ffmpeg(name: string, ...args: string[]): Buffer {
  const path = join(root, name);
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args, path]);
  return readFileSync(path);
}

const reply = (body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body));

const network = (async (input: string | URL, init: RequestInit = {}) => {
  const url = String(input);
  const body =
    typeof init.body === "string"
      ? (JSON.parse(init.body) as Record<string, unknown>)
      : {};
  if (init.method === "POST") requests.push({ url, body });
  if (url.endsWith("/images/generations")) {
    const batch = body.sequential_image_generation_options as
      { max_images: number } | undefined;
    return reply({
      model: body.model,
      created: 1,
      data: Array.from({ length: batch?.max_images ?? 1 }, (_, index) => ({
        url: `${CDN}/${index}`,
        size: body.size,
      })),
      usage: { generated_images: batch?.max_images ?? 1 },
    });
  }
  if (url.endsWith("/contents/generations/tasks"))
    return reply({ id: `cgt-${randomUUID()}` });
  if (url.includes("/contents/generations/tasks/"))
    return reply({
      id: url.split("/").at(-1),
      model: "seedance",
      status: "succeeded",
      error: null,
      content: { video_url: `${CDN}/v`, last_frame_url: `${CDN}/f` },
      usage: { completion_tokens: 1000, total_tokens: 1000 },
    });
  if (url.includes("Action=CVSubmitTask"))
    return reply({ code: 10000, data: { task_id: "7392616336519610409" } });
  if (url.includes("Action=CVGetResult"))
    return reply({
      code: 10000,
      data: {
        status: "done",
        resp_data: JSON.stringify({ video_url: `${CDN}/v` }),
      },
    });
  if (url.endsWith("/tts/unidirectional"))
    return reply(
      [
        { code: 0, message: "", data: mp3.toString("base64") },
        { code: 20000000, message: "ok", data: null },
      ]
        .map((frame) => JSON.stringify(frame))
        .join("\n"),
    );
  if (url.endsWith("/tts/create"))
    return reply({
      code: 0,
      audio: mp3.toString("base64"),
      duration: 1,
      original_duration: 1,
    });
  if (url.endsWith("/audio/transcriptions")) {
    const file = (init.body as FormData).get("file") as File;
    if (!/\.(flac|mp3|mp4|mpeg|mpga|m4a|ogg|wav|webm)$/.test(file.name))
      return new Response('{"error":{"type":"invalid_request_error"}}', {
        status: 400,
      });
    return reply({
      text: "Hello",
      language: "english",
      duration: 1,
      segments: [{ id: 0, seek: 0, start: 0, end: 1, text: "Hello" }],
    });
  }
  if (url.endsWith("/chat/completions"))
    return reply({
      id: "chat-1",
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: "Hello from the model" },
        },
      ],
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
    });
  throw new Error(`Unexpected provider request: ${url}`);
}) as typeof fetch;

const byteplus = createBytePlusProvider({
  apiKey: "test",
  region: "ap-southeast-1",
  speechApiKey: "test",
  visionAccessKeyId: "test",
  visionSecretAccessKey: "test",
  fetch: network,
});
const groq = createGroqProvider({
  apiKey: "test",
  baseUrl: "https://api.groq.com/openai/v1",
  fetch: network,
});

const RATES = ["480p", "720p", "1080p", "4K"].flatMap((resolution) =>
  ["GENERATE", "VIDEO_INPUT"].map((workflow) => ({
    resolution,
    workflow,
    microUsdPerThousandTokens: "1000",
  })),
);

async function asset(
  name: string,
  bytes: Buffer,
  data: {
    mediaKind: "IMAGE" | "VIDEO" | "AUDIO";
    mimeType: string;
    width?: number;
    height?: number;
    durationMs?: number;
  },
): Promise<string> {
  const stored = await storage.put(`${id}-${name}`, bytes);
  const row = await db.asset.create({
    data: {
      id: newId(),
      organizationId: orgId,
      storageOwnerUserId: userId,
      createdById: userId,
      sourceType: "GENERATED",
      storageProvider: "LOCAL",
      status: "READY",
      name,
      objectKey: `${id}-${name}`,
      byteSize: stored.byteSize,
      sha256: stored.sha256,
      ...data,
    },
  });
  return row.id;
}

/** Quote exactly as the browser does, so token binding is covered too. */
async function quoted(providerModelId: string, input: Record<string, unknown>) {
  const model = models.get(providerModelId)!;
  const parsed = quoteRequestSchema.parse({
    organizationId: orgId,
    modelId: model.id,
    ...input,
  });
  const row = await db.providerModel.findUniqueOrThrow({
    where: { id: model.id },
    include: { priceVersions: { where: { id: model.priceId } } },
  });
  const estimate = await estimateAuthorizedGeneration(
    row,
    row.priceVersions[0]!,
    parsed,
    orgId,
    userId,
  );
  return {
    organizationId: orgId,
    modelId: model.id,
    priceVersionId: model.priceId,
    idempotencyKey: randomUUID(),
    quoteToken: issueGenerationQuote(
      {
        organizationId: orgId,
        userId,
        modelId: model.id,
        priceVersionId: model.priceId,
        parameters: quoteParameters(row.mediaKind, parsed),
      },
      estimate.reservation.customerCredits,
    ).quoteToken,
  };
}

const unquoted = (providerModelId: string) => ({
  organizationId: orgId,
  modelId: models.get(providerModelId)!.id,
  priceVersionId: models.get(providerModelId)!.priceId,
  idempotencyKey: randomUUID(),
});

async function settled(jobId: string) {
  const job = await db.generationJob.findUniqueOrThrow({
    where: { id: jobId },
    include: { assets: true },
  });
  expect(job, job.errorMessage ?? undefined).toMatchObject({
    status: "SUCCEEDED",
    errorCode: null,
  });
  expect(job.chargedCredits).toBeGreaterThan(0n);
  for (const output of job.assets) {
    expect(output.status).toBe("READY");
    expect((await storage.stat(output.objectKey)).byteSize).toBe(
      output.byteSize,
    );
  }
  // Keep the rolling per-minute admission limit out of this matrix.
  await db.generationJob.update({
    where: { id: jobId },
    data: { createdAt: new Date(Date.now() - 120_000) },
  });
  return job;
}

async function video(modelId: string, input: Record<string, unknown>) {
  const request = { schemaVersion: 2, ...input };
  const quote = await quoted(modelId, request);
  const job = await createVideoJob(userId, {
    ...quote,
    ...request,
    prompt: "A calm sea at dawn",
  });
  requests.length = 0;
  await processVideoSubmitJob(job.id, byteplus);
  await processVideoPollJob(job.id, byteplus);
  return { job: await settled(job.id), body: requests[0]!.body };
}

describe.skipIf(!enabled)("every generation type, end to end", () => {
  const sources: Record<string, string> = {};

  beforeAll(async () => {
    process.env.ASSET_STORAGE_ROOT = root;
    process.env.APP_URL = "https://creator.example.com";
    const canvas = sharp({
      create: { width: 64, height: 64, channels: 3, background: "teal" },
    });
    media.png = await canvas.clone().png().toBuffer();
    media.jpeg = await canvas.clone().jpeg().toBuffer();
    const tone = ["-f", "lavfi", "-i", "sine=duration=1"];
    mp3 = ffmpeg("tone.mp3", ...tone, "-b:a", "128k");
    media.mp4 = ffmpeg(
      "clip.mp4",
      ...["-f", "lavfi", "-i", "color=teal:s=64x64:d=1"],
      ...["-pix_fmt", "yuv420p"],
    );

    await db.user.create({
      data: {
        id: userId,
        email: `${id}@example.invalid`,
        name: "Types",
        emailVerified: true,
      },
    });
    await db.organization.create({
      data: {
        id: orgId,
        name: "Types",
        slug: id,
        ownerUserId: userId,
        memberships: { create: { userId, role: "ORGANIZATION_OWNER" } },
        wallet: { create: { balanceCache: 1_000_000_000n } },
      },
    });

    for (const descriptor of VERIFIED_ALL_MODELS) {
      if (!["byteplus", "groq"].includes(descriptor.provider)) continue;
      const provider = descriptor.provider.toUpperCase() as "BYTEPLUS";
      const where = {
        provider_providerModelId: { provider, providerModelId: descriptor.id },
      };
      const existing = await db.providerModel.findUnique({ where });
      const row = await db.providerModel.upsert({
        where,
        update: { enabled: true },
        create: {
          provider,
          providerModelId: descriptor.id,
          mediaKind: descriptor.mediaKind.toUpperCase() as "IMAGE",
          displayName: descriptor.displayName,
          description: descriptor.description,
          capabilities: descriptor.capabilities as Prisma.InputJsonObject,
          enabled: true,
        },
      });
      if (existing) previous.push({ id: row.id, enabled: existing.enabled });
      else created.push(row.id);
      const kind = descriptor.mediaKind;
      const token =
        kind === "text" || descriptor.id.startsWith("dreamina-seedance-");
      const price = await db.modelPriceVersion.create({
        data: {
          id: `${id}-${row.id}`.slice(-190),
          providerModelId: row.id,
          providerCostMicroUsd: 1000n,
          customerCredits: 1n,
          pricingDimension: token
            ? "TOKEN"
            : descriptor.id === "omnihuman-1.5" ||
                descriptor.id === "seed-audio-1.0"
              ? "SECOND"
              : "REQUEST",
          unitQuantity: token ? 1000 : 1,
          ...(token
            ? {
                usageRates:
                  kind === "text"
                    ? {
                        estimator:
                          descriptor.provider === "byteplus"
                            ? "byteplus-text-v1"
                            : "text-token-v1",
                        tiers: [
                          {
                            maxPromptTokens: 262144,
                            inputMicroUsdPerMillionTokens: "500000",
                            outputMicroUsdPerMillionTokens: "2500000",
                          },
                        ],
                      }
                    : { estimator: "byteplus-video-v2", rates: RATES },
              }
            : {}),
          fxBaisaNumerator: 769n,
          fxBaisaDenominator: 2n,
          targetMarginBps: 2500,
          creditsPerBaisa: 1n,
          effectiveFrom: new Date(Date.now() - 1000),
          createdById: userId,
        },
      });
      models.set(descriptor.id, { id: row.id, priceId: price.id });
    }

    sources.image = await asset("ref.png", media.png, {
      mediaKind: "IMAGE",
      mimeType: "image/png",
      width: 1024,
      height: 1024,
    });
    sources.last = await asset("last.png", media.png, {
      mediaKind: "IMAGE",
      mimeType: "image/png",
      width: 1024,
      height: 1024,
    });
    sources.video = await asset("ref.mp4", media.mp4, {
      mediaKind: "VIDEO",
      mimeType: "video/mp4",
      width: 1280,
      height: 720,
      durationMs: 5000,
    });
    sources.audio = await asset("ref.mp3", mp3, {
      mediaKind: "AUDIO",
      mimeType: "audio/mpeg",
      durationMs: 5000,
    });
  }, 60_000);

  afterAll(async () => {
    const owned = { organizationId: orgId };
    await db.auditEvent.deleteMany({ where: owned });
    await db.mailMessage.deleteMany({ where: owned });
    await db.seedAudioSegment.deleteMany({ where: { generationJob: owned } });
    await db.generationInputAsset.deleteMany({
      where: { generationJob: owned },
    });
    await db.asset.updateMany({ where: owned, data: { sourceAssetId: null } });
    await db.asset.deleteMany({ where: owned });
    const wallet = { wallet: owned };
    await db.ledgerEntry.deleteMany({
      where: { ...wallet, reversalOfId: { not: null } },
    });
    await db.ledgerEntry.deleteMany({ where: wallet });
    await db.generationJob.deleteMany({ where: owned });
    await db.modelPriceVersion.deleteMany({ where: { createdById: userId } });
    for (const row of previous)
      await db.providerModel.update({
        where: { id: row.id },
        data: { enabled: row.enabled },
      });
    await db.providerModel.deleteMany({ where: { id: { in: created } } });
    await db.wallet.deleteMany({ where: owned });
    await db.membership.deleteMany({ where: owned });
    await db.organization.deleteMany({ where: { id: orgId } });
    await db.user.deleteMany({ where: { id: userId } });
    await rm(root, { recursive: true, force: true });
    process.env.ASSET_STORAGE_ROOT = environment.root;
    process.env.APP_URL = environment.url;
    await db.$disconnect();
  });

  const imageCases = VERIFIED_ALL_MODELS.filter(
    (model) => model.mediaKind === "image",
  ).flatMap((model) => [
    ...Object.keys(model.capabilities)
      .filter((key) => key.startsWith("resolution:"))
      .map((key) => [model.id, key.slice(11), 1, false] as const),
    [model.id, "2K", 1, true] as const,
    ...(model.capabilities.sequentialImages === true
      ? ([[model.id, "2K", 4, false]] as const)
      : []),
  ]);

  it.each(imageCases)(
    "image: %s at %s, %i output(s), reference: %s",
    async (modelId, resolution, count, reference) => {
      const referenceAssetIds = reference ? [sources.image!] : [];
      const settings = { resolution, aspectRatio: "16:9", referenceAssetIds };
      const job = await createImageJob(userId, {
        ...(await quoted(modelId, { ...settings, units: count })),
        ...settings,
        outputCount: count,
        prompt: "A quiet harbour",
      });
      await processImageJob(job.id, byteplus);
      const done = await settled(job.id);
      expect(done.assets).toHaveLength(count);
    },
  );

  const seedance = VERIFIED_ALL_MODELS.filter((model) =>
    model.id.startsWith("dreamina-seedance-"),
  ).map((model) => model.id);
  const workflows = [
    ["GENERATE", "16:9", 5, []],
    ["FRAME_TO_VIDEO", "adaptive", 5, [["image", "FIRST_FRAME"]]],
    [
      "FIRST_LAST_FRAME",
      "adaptive",
      5,
      [
        ["image", "FIRST_FRAME"],
        ["last", "LAST_FRAME"],
      ],
    ],
    [
      "REFERENCE",
      "9:16",
      5,
      [
        ["image", "REFERENCE_IMAGE"],
        ["video", "REFERENCE_VIDEO"],
        ["audio", "REFERENCE_AUDIO"],
      ],
    ],
    ["EDIT", "adaptive", -1, [["video", "SOURCE_VIDEO"]]],
    ["EXTEND", "adaptive", 5, [["video", "SOURCE_VIDEO"]]],
  ] as const;

  it.each(
    seedance.flatMap((model) =>
      workflows.map((workflow) => [model, ...workflow] as const),
    ),
  )("video: %s %s", async (model, workflow, aspectRatio, seconds, inputs) => {
    const { job, body } = await video(model, {
      workflow,
      aspectRatio,
      durationSeconds: seconds,
      resolution: "720p",
      generateAudio: true,
      returnLastFrame: true,
      outputFormat: "mp4",
      sources: inputs.map(([key, role], position) => ({
        assetId: sources[key]!,
        role,
        position,
      })),
    });
    expect(job.assets.map((output) => output.mediaKind).sort()).toEqual([
      "IMAGE",
      "VIDEO",
    ]);
    expect(body.content).toHaveLength(1 + inputs.length);
    expect(body.ratio).toBe(aspectRatio);
  });

  it("video: Seedance 2.5 draft, then its final render as MOV", async () => {
    const model = "dreamina-seedance-2-5-260628";
    const shared = { returnLastFrame: false, sources: [] };
    const draft = await video(model, {
      ...shared,
      workflow: "DRAFT",
      aspectRatio: "16:9",
      durationSeconds: 5,
      resolution: "480p",
      outputFormat: "mp4",
    });
    expect(draft.body.draft).toBe(true);
    const final = await video(model, {
      ...shared,
      workflow: "DRAFT_FINAL",
      aspectRatio: "16:9",
      durationSeconds: 5,
      resolution: "1080p",
      outputFormat: "mov",
      sourceDraftJobId: draft.job.id,
    });
    expect(final.body.content).toEqual([
      { type: "draft_task", draft_task: { id: draft.job.providerRequestId } },
    ]);
    expect(final.job.assets[0]).toMatchObject({ mimeType: "video/quicktime" });
  });

  it("video: OmniHuman talking avatar", async () => {
    const { job } = await video("omnihuman-1.5", {
      workflow: "TALKING_AVATAR",
      aspectRatio: "adaptive",
      durationSeconds: -1,
      resolution: "720p",
      generateAudio: false,
      returnLastFrame: false,
      outputFormat: "mp4",
      sources: [
        { assetId: sources.image!, role: "AVATAR_IMAGE", position: 0 },
        { assetId: sources.audio!, role: "DRIVING_AUDIO", position: 1 },
      ],
    });
    expect(job.assets[0]).toMatchObject({ durationMs: 5000 });
  });

  it("voice: Seed Speech narration", async () => {
    const text = "Welcome to Muscat.";
    const job = await createVoiceJob(userId, {
      ...(await quoted("seed-tts-2.0", { text })),
      text,
      voiceKey: "russell",
      format: "mp3",
    });
    await processVoiceJob(job.id, byteplus);
    const done = await settled(job.id);
    expect(await storage.read(done.assets[0]!.objectKey)).toEqual(mp3);
  });

  it.each([
    ["native", false, 30, []],
    ["reference audio", false, 30, ["audio"]],
    ["stitched long form", true, 200, []],
  ] as const)(
    "audio: Seed Audio %s",
    async (_name, longForm, seconds, refs) => {
      const text = longForm
        ? "The dunes glow at sunrise and the wind settles. ".repeat(40).trim()
        : "Soft waves on a beach";
      const input = {
        task: "seed-audio",
        longForm,
        estimatedDurationSeconds: seconds,
        referenceAudioAssetIds: refs.map((key) => sources[key]!),
      };
      const job = await createVoiceJob(userId, {
        ...(await quoted("seed-audio-1.0", { ...input, text })),
        ...input,
        textPrompt: text,
      });
      await processVoiceJob(job.id, byteplus);
      await settled(job.id);
    },
  );

  it.each([
    ["generated audio", "audio"],
    ["generated video", "video"],
  ])("transcription: %s", async (_name, key) => {
    const job = await createTranscriptionJob(userId, {
      ...unquoted("whisper-large-v3-turbo"),
      sourceAssetId: sources[key]!,
    });
    await processTranscriptionJob(job.id, groq);
    expect((await settled(job.id)).assets).toHaveLength(3);
  });

  it.each(
    VERIFIED_ALL_MODELS.filter(
      (model) =>
        model.mediaKind === "text" &&
        ["byteplus", "groq"].includes(model.provider) &&
        !model.id.startsWith("seed-1-"),
    ).map((model) => [model.provider, model.id] as const),
  )("text: %s %s", async (provider, modelId) => {
    // Groq and NVIDIA share an upstream ID; this matrix registers only Groq's.
    const job = await createTextJob(userId, {
      ...unquoted(modelId),
      messages: [{ role: "user", content: "Write a tagline" }],
      maxTokens: 1024,
    });
    await processTextJob(job.id, provider === "groq" ? groq : byteplus);
    expect((await settled(job.id)).outputPayload).toMatchObject({
      content: "Hello from the model",
    });
  });
});

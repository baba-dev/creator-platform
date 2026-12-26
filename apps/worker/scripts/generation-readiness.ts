import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { parseServerEnv } from "@aiwa/config";
import { PrismaClient } from "@aiwa/db";
import { STUDIO_TASKS } from "@aiwa/providers";
import { VERIFIED_ALL_MODELS } from "@aiwa/providers/catalog";
import { BYTEPLUS_MEDIAKIT_TOOLS } from "@aiwa/providers/byteplus";
import Redis from "ioredis";
import { inspectModel } from "../src/generation-readiness";

async function main() {
  const env = parseServerEnv();
  const db = new PrismaClient({ log: [] });
  const checks: string[] = [];
  if (!env.MEDIA_PROCESSING_ENABLED) checks.push("MEDIA_PAUSED");
  const origin = new URL(env.APP_URL);
  if (
    origin.protocol !== "https:" ||
    ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
  )
    checks.push("PUBLIC_HTTPS_REQUIRED");
  for (const binary of ["ffmpeg", "ffprobe"])
    if (
      spawnSync(binary, ["-version"], { timeout: 5000, stdio: "ignore" })
        .status !== 0
    )
      checks.push(binary + "_UNAVAILABLE");
  try {
    if (!(await stat(env.ASSET_STORAGE_ROOT)).isDirectory()) throw new Error();
    await access(
      env.ASSET_STORAGE_ROOT,
      constants.R_OK | constants.W_OK | constants.X_OK,
    );
  } catch {
    checks.push("ASSET_DIRECTORY_UNAVAILABLE");
  }
  const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 3000,
    commandTimeout: 3000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  redis.on("error", () => {
    /* Report only a fixed code. */
  });
  try {
    await redis.connect();
    if ((await redis.ping()) !== "PONG") checks.push("REDIS_UNAVAILABLE");
  } catch {
    checks.push("REDIS_UNAVAILABLE");
  } finally {
    redis.disconnect();
  }
  const now = new Date();
  const active = {
    where: {
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
    take: 2,
  };
  try {
    const [models, tools] = await Promise.all([
      db.providerModel.findMany({ include: { priceVersions: active } }),
      db.providerTool.findMany({ include: { priceVersions: active } }),
    ]);
    const report = VERIFIED_ALL_MODELS.map((d) =>
      inspectModel(
        d,
        models.find(
          (row) =>
            row.provider === d.provider.toUpperCase() &&
            row.providerModelId === d.id,
        ),
        process.env,
      ),
    );
    const required = [
      ...STUDIO_TASKS,
      "seed-audio",
      "long-form-audio",
      "talking-avatar",
      "reference-image",
      "multi-image",
      ...[
        "firstFrame",
        "lastFrame",
        "referenceImages",
        "referenceVideo",
        "referenceAudio",
        "editVideo",
        "extendVideo",
        "draftMode",
        "generateAudio",
        "returnLastFrame",
      ].map((c) => "video:" + c),
    ];
    const uncovered = required.filter(
      (task) => !report.some((r) => r.tasks.includes(task)),
    );
    const mediaKit = BYTEPLUS_MEDIAKIT_TOOLS.map((d) => {
      const tool = tools.find(
        (t) => t.provider === "BYTEPLUS" && t.providerToolId === d.id,
      );
      const price = tool?.priceVersions[0];
      const issues: string[] = [];
      if (!env.BYTEPLUS_MEDIAKIT_API_KEY?.trim())
        issues.push("PROVIDER_UNAVAILABLE");
      if (!tool) issues.push("NOT_SYNCED");
      else {
        if (!tool.enabled) issues.push("DISABLED");
        if (
          tool.pricingMetric !== d.pricingMetric ||
          tool.executionMode !== d.executionMode.toUpperCase()
        )
          issues.push("TOOL_MISMATCH");
        if (
          !price ||
          tool.priceVersions.length !== 1 ||
          price.pricingMetric !== d.pricingMetric ||
          price.providerCostMicroUsd <= 0n ||
          price.unitQuantity < 1 ||
          price.creditsPerBaisa <= 0n ||
          (d.capabilities.variableBilling === "output-presence" &&
            (price.providerCostNoOutputMicroUsd == null ||
              price.providerCostNoOutputMicroUsd > price.providerCostMicroUsd))
        )
          issues.push("CHECK_PRICE");
      }
      return { id: d.id, issues };
    });
    const unverifiedEnabledModels = models.filter(
      (m) =>
        m.enabled &&
        !VERIFIED_ALL_MODELS.some(
          (d) =>
            d.provider.toUpperCase() === m.provider &&
            d.id === m.providerModelId,
        ),
    ).length;
    const unavailableEnabledModels = report.filter(
      (r) =>
        r.issues.length &&
        !r.issues.includes("DISABLED") &&
        !r.issues.includes("NOT_SYNCED"),
    ).length;
    const blocked = Boolean(
      checks.length ||
      uncovered.length ||
      mediaKit.some((t) => t.issues.length) ||
      unverifiedEnabledModels ||
      unavailableEnabledModels,
    );
    console.log(
      JSON.stringify(
        {
          status: blocked ? "BLOCKED" : "LOCAL_CHECKS_PASSED",
          checkedAt: now.toISOString(),
          checks,
          uncovered,
          unverifiedEnabledModels,
          unavailableEnabledModels,
          models: report,
          mediaKit,
        },
        null,
        2,
      ),
    );
    if (blocked) process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}
void main().catch(() => {
  console.error(
    JSON.stringify({
      status: "ERROR",
      reason:
        "Check server environment and database connectivity or migrations.",
    }),
  );
  process.exitCode = 2;
});

import { expect, it } from "vitest";
import { VERIFIED_ALL_MODELS } from "@aiwa/providers/catalog";
import { STUDIO_TASKS } from "@aiwa/providers";
import { inspectModel } from "../src/generation-readiness";
import { missingSubmissionProvider } from "../src/generation-dispatch";

const env = {
  BYTEPLUS_API_KEY: "fixture",
  BYTEPLUS_SPEECH_API_KEY: "fixture",
  BYTEPLUS_VISION_ACCESS_KEY_ID: "fixture",
  BYTEPLUS_VISION_SECRET_ACCESS_KEY: "fixture",
  GROQ_API_KEY: "fixture",
  GEMINI_API_KEY: "fixture",
  NVIDIA_API_KEY: "fixture",
  NVIDIA_COMMERCIAL_USE_ENABLED: "true",
  CLOUDFLARE_API_TOKEN: "fixture",
  CLOUDFLARE_ACCOUNT_ID: "fixture",
};
const price = {
  providerCostMicroUsd: 1000n,
  unitQuantity: 1,
  pricingDimension: "REQUEST",
  targetMarginBps: 2500,
  creditsPerBaisa: 1n,
  fxBaisaNumerator: 769n,
  fxBaisaDenominator: 2n,
};
function snapshot(
  id: string,
  descriptor = VERIFIED_ALL_MODELS.find((d) => d.id === id)!,
) {
  const row = {
    enabled: true,
    provider: descriptor.provider.toUpperCase(),
    mediaKind: descriptor.mediaKind.toUpperCase(),
    providerModelId: id,
    capabilities: descriptor.capabilities,
    priceVersions: [price],
  };
  return { descriptor, row };
}
const RETIRED = new Set([
  "seed-1-8-251228",
  "seed-1-6-250915",
  "seed-1-6-flash-250715",
]);
it("checks every registered provider and has task coverage for the launch catalog", () => {
  const coverage = new Set<string>();
  for (const d of VERIFIED_ALL_MODELS) {
    const { row } = snapshot(d.id, d);
    expect(
      missingSubmissionProvider({ status: "QUEUED", providerModel: row }, env),
      d.id,
    ).toBe(RETIRED.has(d.id));
    expect(
      missingSubmissionProvider({ status: "QUEUED", providerModel: row }, {}),
      d.id,
    ).toBe(true);
    for (const status of ["PROCESSING", "SUBMITTED", "MANUAL_REVIEW"])
      expect(
        missingSubmissionProvider({ status, providerModel: row }, {}),
      ).toBe(false);
    const pricingDimension =
      d.mediaKind === "text"
        ? "TOKEN"
        : d.mediaKind === "video" || d.id === "seed-audio-1.0"
          ? "SECOND"
          : "REQUEST";
    const published = d.id.startsWith("dreamina-seedance-")
      ? {
          ...price,
          pricingDimension: "TOKEN",
          usageRates: {
            estimator: "byteplus-video-v2",
            rates: Object.keys(d.capabilities)
              .filter(
                (k) =>
                  k.startsWith("resolution:") && d.capabilities[k] === true,
              )
              .flatMap((k) =>
                ["GENERATE", "VIDEO_INPUT"].map((workflow) => ({
                  resolution: k.slice(11),
                  workflow,
                  microUsdPerThousandTokens: "1000",
                })),
              ),
          },
        }
      : { ...price, pricingDimension };
    const result = inspectModel(d, { ...row, priceVersions: [published] }, env);
    if (RETIRED.has(d.id)) {
      expect(result, d.id).toMatchObject({
        issues: ["MODEL_RETIRED"],
        tasks: [],
      });
      continue;
    }
    expect(result.issues, d.id).toEqual([]);
    for (const task of result.tasks) coverage.add(task);
  }
  for (const task of [
    ...STUDIO_TASKS,
    "seed-audio",
    "talking-avatar",
    "long-form-audio",
  ])
    expect(coverage.has(task), task).toBe(true);
});
it("rejects missing, disabled, overlapping and incorrectly priced models", () => {
  const { row, descriptor } = snapshot("seed-audio-1.0");
  expect(inspectModel(descriptor, undefined, env).issues).toContain(
    "NOT_SYNCED",
  );
  expect(
    inspectModel(descriptor, { ...row, enabled: false, priceVersions: [] }, env)
      .issues,
  ).toEqual(["DISABLED", "NO_ACTIVE_PRICE"]);
  expect(
    inspectModel(descriptor, { ...row, priceVersions: [price, price] }, env)
      .issues,
  ).toContain("OVERLAPPING_PRICES");
  expect(inspectModel(descriptor, row, env).tasks).toEqual([]);
});
it("tests reference input prices as well as ordinary Seedance generation", () => {
  const { row, descriptor } = snapshot("dreamina-seedance-2-5-260628");
  const rates = Object.keys(row.capabilities)
    .filter((key) => key.startsWith("resolution:"))
    .map((key) => ({
      resolution: key.split(":")[1],
      workflow: "GENERATE",
      microUsdPerThousandTokens: "1000",
    }));
  const token = {
    ...price,
    pricingDimension: "TOKEN",
    usageRates: { estimator: "byteplus-video-v2", rates },
  };
  const fixture = { ...row, priceVersions: [token] };
  expect(inspectModel(descriptor, fixture, env).issues).toContain(
    "INVALID_ESTIMATOR_OR_RATES",
  );
  rates.push(...rates.map((r) => ({ ...r, workflow: "VIDEO_INPUT" })));
  expect(inspectModel(descriptor, fixture, env).tasks).toContain(
    "video:editVideo",
  );
});

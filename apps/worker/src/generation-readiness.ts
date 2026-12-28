import {
  estimateGeneration,
  parseTextUsageRatesForProvider,
  type PriceSnapshot,
} from "@aiwa/credits";
import {
  getProviderRuntimeReadiness,
  listStudioTasksForModel,
  supportsSpeechPrice,
  type ProviderEnvironment,
  type ProviderModelDescriptor,
} from "@aiwa/providers";

export type ModelSnapshot = {
  enabled: boolean;
  mediaKind: string;
  provider: string;
  providerModelId: string;
  capabilities: unknown;
  priceVersions: PriceSnapshot[];
};

// Exercise the real estimator for the published dimensions, including
// reference video rates. This never admits a job or calls a provider.
function checkPrice(
  row: ModelSnapshot,
  price: PriceSnapshot,
  caps: Record<string, unknown>,
) {
  const { mediaKind, providerModelId } = row;
  if (
    price.unitQuantity < 1 ||
    price.providerCostMicroUsd <= 0n ||
    price.creditsPerBaisa <= 0n ||
    price.fxBaisaNumerator <= 0n ||
    price.fxBaisaDenominator <= 0n ||
    price.targetMarginBps < 0 ||
    price.targetMarginBps >= 10000
  )
    return false;
  const dimension = price.pricingDimension;
  if (mediaKind === "TEXT" || mediaKind === "REASONING") {
    if (dimension === "REQUEST") return true;
    if (dimension !== "TOKEN") return false;
    if (price.usageRates != null)
      parseTextUsageRatesForProvider(price.usageRates, row.provider);
    return true;
  }
  if (mediaKind === "VOICE") {
    if (caps.transcription === true)
      return (
        row.provider === "GROQ" && ["REQUEST", "SECOND"].includes(dimension)
      );
    if (providerModelId === "seed-audio-1.0")
      return dimension === "SECOND" && caps.audioGeneration === true;
    return supportsSpeechPrice(providerModelId, dimension);
  }
  const resolutions = Object.keys(caps)
    .filter((k) => k.startsWith("resolution:") && caps[k] === true)
    .map((k) => k.slice("resolution:".length));
  if (
    !resolutions.length ||
    !Object.keys(caps).some(
      (k) => k.startsWith("aspectRatio:") && caps[k] === true,
    )
  )
    return false;
  if (mediaKind === "IMAGE" && dimension !== "REQUEST") return false;
  if (
    mediaKind === "VIDEO" &&
    (providerModelId === "omnihuman-1.5"
      ? dimension !== "SECOND"
      : !["SECOND", "REQUEST", "TOKEN"].includes(dimension))
  )
    return false;
  for (const resolution of resolutions) {
    const input = {
      mediaKind,
      providerModelId,
      price,
      resolution,
      units: 1,
      durationSeconds: 5,
      aspectRatio: "16:9",
    };
    estimateGeneration(input);
    if (
      mediaKind === "VIDEO" &&
      (caps.referenceVideo === true ||
        caps.editVideo === true ||
        caps.extendVideo === true)
    )
      estimateGeneration({ ...input, totalInputVideoDurationMs: 5000 });
  }
  return true;
}

export function inspectModel(
  descriptor: ProviderModelDescriptor,
  row: ModelSnapshot | undefined,
  env: ProviderEnvironment,
) {
  const issues: string[] = [];
  const id = descriptor.id;
  const provider = descriptor.provider;
  if (!row) return { provider, id, issues: ["NOT_SYNCED"], tasks: [] };
  if (!row.enabled) issues.push("DISABLED");
  if (
    row.mediaKind !== descriptor.mediaKind.toUpperCase() ||
    row.provider !== descriptor.provider.toUpperCase() ||
    row.providerModelId !== id
  )
    issues.push("MODEL_MISMATCH");
  const runtime = getProviderRuntimeReadiness(row, env);
  if (!runtime.configured)
    issues.push(
      runtime.reason === "MODEL_RETIRED"
        ? "MODEL_RETIRED"
        : "PROVIDER_UNAVAILABLE",
    );
  const caps = (
    row.capabilities &&
    typeof row.capabilities === "object" &&
    !Array.isArray(row.capabilities)
      ? row.capabilities
      : {}
  ) as Record<string, string | number | boolean>;
  const price = row.priceVersions[0];
  if (!price) issues.push("NO_ACTIVE_PRICE");
  if (row.priceVersions.length > 1) issues.push("OVERLAPPING_PRICES");
  if (price) {
    try {
      if (!checkPrice(row, price, caps))
        issues.push("INVALID_PRICE_OR_CAPABILITIES");
    } catch {
      issues.push("INVALID_ESTIMATOR_OR_RATES");
    }
  }
  const tasks: string[] = listStudioTasksForModel({
    ...descriptor,
    capabilities: caps,
  }).filter((task) => {
    if (task === "prompt-enhancement")
      return (
        row.provider !== "BYTEPLUS" &&
        (price?.pricingDimension === "REQUEST" ||
          (price?.pricingDimension === "TOKEN" && price.usageRates != null))
      );
    if (row.mediaKind === "TEXT") return price?.pricingDimension === "TOKEN";
    if (task === "video-generation") return id !== "omnihuman-1.5";
    return true;
  });
  if (
    id === "omnihuman-1.5" &&
    caps.talkingAvatar === true &&
    caps.avatarImage === true &&
    caps.audioInput === true
  )
    tasks.push("talking-avatar");
  if (id === "seed-audio-1.0" && caps.audioGeneration === true) {
    tasks.push("seed-audio");
    if (caps.longFormVoiceover === true) tasks.push("long-form-audio");
  }
  if (tasks.includes("image-generation") && caps.referenceImages === true)
    tasks.push("reference-image");
  if (tasks.includes("image-generation") && caps.sequentialImages === true)
    tasks.push("multi-image");
  if (tasks.includes("video-generation")) {
    for (const capability of [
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
    ]) {
      if (caps[capability] === true) tasks.push("video:" + capability);
    }
  }
  if (!tasks.length) issues.push("NO_COMPATIBLE_TASK");
  return { provider, id, issues, tasks: issues.length ? [] : tasks };
}

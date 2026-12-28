export type ProviderRuntimeReadiness = {
  configured: boolean;
  reason: "READY" | "MISSING_CREDENTIALS" | "MODEL_RETIRED";
};

export type ProviderEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * BytePlus deactivated these IDs on 11 November 2026. Rows and history stay,
 * but no surface may offer or submit them.
 * https://docs.byteplus.com/en/docs/ModelArk/model-deprecation-notice
 */
const RETIRED_BYTEPLUS_MODEL_IDS: ReadonlySet<string> = new Set([
  "seed-1-8-251228",
  "seed-1-6-250915",
  "seed-1-6-flash-250715",
]);

type ReadinessInput = {
  provider: string;
  mediaKind: string;
  providerModelId: string;
};

function configured(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

export function getProviderRuntimeReadiness(
  input: ReadinessInput,
  environment: ProviderEnvironment = process.env,
): ProviderRuntimeReadiness {
  const provider = input.provider.toUpperCase();
  const mediaKind = input.mediaKind.toUpperCase();

  if (
    provider === "BYTEPLUS" &&
    RETIRED_BYTEPLUS_MODEL_IDS.has(input.providerModelId)
  )
    return { configured: false, reason: "MODEL_RETIRED" };

  let ready = false;
  switch (provider) {
    case "BYTEPLUS":
      if (mediaKind === "VOICE") {
        ready = configured(environment.BYTEPLUS_SPEECH_API_KEY);
      } else if (
        mediaKind === "VIDEO" &&
        input.providerModelId === "omnihuman-1.5"
      ) {
        ready =
          configured(environment.BYTEPLUS_VISION_ACCESS_KEY_ID) &&
          configured(environment.BYTEPLUS_VISION_SECRET_ACCESS_KEY);
      } else {
        ready = configured(environment.BYTEPLUS_API_KEY);
      }
      break;
    case "NVIDIA":
      ready =
        configured(environment.NVIDIA_API_KEY) &&
        (mediaKind !== "TEXT" ||
          environment.NVIDIA_COMMERCIAL_USE_ENABLED === "true");
      break;
    case "GROQ":
      ready = configured(environment.GROQ_API_KEY);
      break;
    case "GEMINI":
      ready = configured(environment.GEMINI_API_KEY);
      break;
    case "CLOUDFLARE":
      ready =
        configured(environment.CLOUDFLARE_API_TOKEN) &&
        configured(environment.CLOUDFLARE_ACCOUNT_ID);
      break;
    default:
      ready = false;
  }

  return {
    configured: ready,
    reason: ready ? "READY" : "MISSING_CREDENTIALS",
  };
}

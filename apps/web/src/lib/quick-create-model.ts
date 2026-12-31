import { SPEECH_MODEL_ID } from "@aiwa/providers";
export type QuickCreateMediaKind = "IMAGE" | "VIDEO" | "VOICE";

type QuickCreateModelLike = {
  providerModelId: string;
  capabilities?: Record<string, unknown> | null;
};

export const QUICK_CREATE_PREFERRED_PROVIDER_MODEL_IDS = {
  IMAGE: [
    "seedream-5-0-260128",
    "seedream-4-5-251128",
    "dola-seedream-5-0-pro-260628",
    "seedream-4-0-250828",
  ],
  VIDEO: [
    "dreamina-seedance-2-0-fast-260128",
    "dreamina-seedance-2-0-mini-260615",
    "dreamina-seedance-2-0-260128",
    "dreamina-seedance-2-5-260628",
  ],
  VOICE: [SPEECH_MODEL_ID],
} as const satisfies Record<QuickCreateMediaKind, readonly string[]>;

function isQuickCreateCompatible(
  model: QuickCreateModelLike,
  mediaKind: QuickCreateMediaKind,
): boolean {
  if (mediaKind === "VOICE") return model.providerModelId === SPEECH_MODEL_ID;
  if (mediaKind !== "VIDEO") return true;

  // Quick Create has no source-upload controls, so source-only talking-avatar
  // models must never become its implicit video default.
  return model.capabilities?.talkingAvatar !== true;
}

export function selectQuickCreateModel<T extends QuickCreateModelLike>(
  models: readonly T[],
  mediaKind: QuickCreateMediaKind,
): T | undefined {
  const compatibleModels = models.filter((model) =>
    isQuickCreateCompatible(model, mediaKind),
  );

  for (const providerModelId of QUICK_CREATE_PREFERRED_PROVIDER_MODEL_IDS[
    mediaKind
  ]) {
    const preferred = compatibleModels.find(
      (model) => model.providerModelId === providerModelId,
    );
    if (preferred) return preferred;
  }

  return compatibleModels[0];
}

export const STUDIO_DEFAULT_VIDEO_PROVIDER_MODEL_ID =
  "dreamina-seedance-2-5-260628";

/**
 * Model a full Studio page starts on. Catalog order is alphabetical, so Video
 * would otherwise open on a talking-avatar model that needs a portrait and an
 * audio track. Customers can still choose any listed model.
 */
export function selectStudioDefaultModel<T extends QuickCreateModelLike>(
  models: readonly T[],
  mediaKind: QuickCreateMediaKind,
): T | undefined {
  if (mediaKind !== "VIDEO") return models[0];
  return (
    models.find(
      (model) =>
        model.providerModelId === STUDIO_DEFAULT_VIDEO_PROVIDER_MODEL_ID,
    ) ??
    models.find((model) => isQuickCreateCompatible(model, mediaKind)) ??
    models[0]
  );
}

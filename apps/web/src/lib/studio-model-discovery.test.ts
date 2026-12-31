import { describe, expect, it } from "vitest";

import {
  selectDiscoverableStudioModels,
  selectStudioModelBySelection,
  StudioModelUnavailableError,
  type StudioModelRow,
} from "./studio-model-discovery";

const bytePlusPrice = {
  id: "price-1",
  pricingDimension: "TOKEN" as const,
  unitQuantity: 1000,
  usageRates: {
    estimator: "byteplus-text-v1",
    tiers: [
      {
        maxPromptTokens: 262144,
        inputMicroUsdPerMillionTokens: "500000",
        outputMicroUsdPerMillionTokens: "2500000",
      },
    ],
  },
};

const externalPrice = {
  id: "price-1",
  pricingDimension: "TOKEN" as const,
  unitQuantity: 1000,
  usageRates: {
    estimator: "text-token-v1",
    tiers: [
      {
        maxPromptTokens: 1048576,
        inputMicroUsdPerMillionTokens: "1000000",
        outputMicroUsdPerMillionTokens: "2000000",
      },
    ],
  },
};

function row(
  overrides: Partial<StudioModelRow> &
    Pick<StudioModelRow, "id" | "providerModelId">,
): StudioModelRow {
  const provider = overrides.provider ?? "BYTEPLUS";
  return {
    provider,
    displayName: overrides.providerModelId,
    description: "Test model",
    mediaKind: "TEXT",
    enabled: true,
    capabilities: { chat: true },
    priceVersions: [provider === "BYTEPLUS" ? bytePlusPrice : externalPrice],
    ...overrides,
    id: overrides.id,
    providerModelId: overrides.providerModelId,
  };
}

describe("Studio model discovery", () => {
  it("requires enabled, priced, task-compatible and configured models", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "good",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-20b",
          capabilities: { chat: true, characterChat: true },
        }),
        row({
          id: "disabled",
          provider: "GROQ",
          providerModelId: "disabled",
          enabled: false,
          capabilities: { characterChat: true },
        }),
        row({
          id: "unpriced",
          provider: "GROQ",
          providerModelId: "unpriced",
          priceVersions: [],
          capabilities: { characterChat: true },
        }),
        row({
          id: "wrong-task",
          provider: "GROQ",
          providerModelId: "wrong-task",
          capabilities: { scriptwriting: true },
        }),
      ],
      "character-chat",
      { GROQ_API_KEY: "groq" },
    );

    expect(result.models.map((model) => model.id)).toEqual(["good"]);
  });

  it("keeps legacy TOKEN snapshots without usageRates discoverable", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "legacy-groq",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-20b",
          capabilities: { characterChat: true },
          priceVersions: [
            {
              id: "legacy-price",
              pricingDimension: "TOKEN",
              unitQuantity: 1000,
              usageRates: null,
            },
          ],
        }),
      ],
      "character-chat",
      { GROQ_API_KEY: "groq" },
    );
    expect(result.models.map((model) => model.id)).toEqual(["legacy-groq"]);
  });

  it("hides otherwise valid models when provider credentials are absent", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "groq",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-20b",
          capabilities: { characterChat: true },
        }),
      ],
      "character-chat",
      {},
    );
    expect(result.models).toEqual([]);
    expect(result.defaultModelId).toBeNull();
  });

  it("preserves the current Character Chat default deterministically", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "groq",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-20b",
          displayName: "AAA Groq",
          capabilities: { characterChat: true },
        }),
        row({
          id: "seed-character-record",
          providerModelId: "doubao-seed-character-260628",
          displayName: "Seed Character",
          capabilities: { characterChat: true },
        }),
      ],
      "character-chat",
      {
        GROQ_API_KEY: "groq",
        BYTEPLUS_API_KEY: "byteplus",
      },
    );

    expect(result.defaultModelId).toBe("seed-character-record");
    expect(result.models[0]?.id).toBe("seed-character-record");
  });

  it("returns only safe public pricing metadata", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "model-record",
          providerModelId: "doubao-seed-character-260628",
          capabilities: {
            characterChat: true,
            contextWindow: 131072,
            maxTokens: 4096,
          },
        }),
      ],
      "character-chat",
      { BYTEPLUS_API_KEY: "byteplus" },
    );

    expect(result.models[0]).toMatchObject({
      id: "model-record",
      contextWindow: 131072,
      maxTokens: 4096,
      pricing: {
        priceVersionId: "price-1",
        dimension: "TOKEN",
        unitQuantity: 1000,
      },
    });
    expect(result.models[0]).not.toHaveProperty("providerCostMicroUsd");
    expect(result.models[0]).not.toHaveProperty("customerCredits");
  });
});

describe("Studio model selection compatibility", () => {
  const discovery = {
    task: "character-chat" as const,
    defaultModelId: "byteplus-record",
    models: [
      {
        id: "byteplus-record",
        provider: "BYTEPLUS",
        providerModelId: "doubao-seed-character-260628",
        name: "Seed Character",
        description: "Character model",
        mediaKind: "TEXT",
        contextWindow: 32768,
        maxTokens: null,
        flags: { reasoning: false, fast: false },
        tasks: ["character-chat" as const],
        pricing: {
          priceVersionId: "price-1",
          dimension: "TOKEN" as const,
          unitQuantity: 1000,
        },
      },
      {
        id: "groq-record",
        provider: "GROQ",
        providerModelId: "openai/gpt-oss-20b",
        name: "GPT-OSS 20B",
        description: "Groq character model",
        mediaKind: "TEXT",
        contextWindow: 131072,
        maxTokens: null,
        flags: { reasoning: false, fast: true },
        tasks: ["character-chat" as const],
        pricing: {
          priceVersionId: "price-2",
          dimension: "TOKEN" as const,
          unitQuantity: 1000,
        },
      },
    ],
  };

  it("prefers canonical ProviderModel ids and accepts unique legacy ids", () => {
    expect(selectStudioModelBySelection(discovery, "groq-record").id).toBe(
      "groq-record",
    );
    expect(
      selectStudioModelBySelection(discovery, "openai/gpt-oss-20b").id,
    ).toBe("groq-record");
  });

  it("fails closed for stale selections", () => {
    expect(() =>
      selectStudioModelBySelection(discovery, "retired-model"),
    ).toThrow(StudioModelUnavailableError);
  });

  it("rejects ambiguous legacy upstream ids", () => {
    expect(() =>
      selectStudioModelBySelection(
        {
          ...discovery,
          models: [
            ...discovery.models,
            { ...discovery.models[1]!, id: "duplicate-record" },
          ],
        },
        "openai/gpt-oss-20b",
      ),
    ).toThrow(/ambiguous/i);
  });
});

describe("dynamic text Studio discovery", () => {
  it("discovers configured scriptwriting models across supported providers", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "seed-lite-record",
          provider: "BYTEPLUS",
          providerModelId: "seed-2-0-lite-260428",
          displayName: "Seed 2.0 Lite",
          capabilities: { scriptwriting: true },
        }),
        row({
          id: "groq-record",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-20b",
          displayName: "GPT-OSS 20B",
          capabilities: { scriptwriting: true, fast: true },
        }),
        row({
          id: "gemini-record",
          provider: "GEMINI",
          providerModelId: "gemini-3.5-flash-lite",
          displayName: "Gemini Flash-Lite",
          capabilities: { scriptwriting: true, fast: true },
        }),
        row({
          id: "cloudflare-record",
          provider: "CLOUDFLARE",
          providerModelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          displayName: "Llama 3.3 70B",
          capabilities: { scriptwriting: true },
        }),
      ],
      "scriptwriting",
      {
        BYTEPLUS_API_KEY: "byteplus",
        GROQ_API_KEY: "groq",
        GEMINI_API_KEY: "gemini",
        CLOUDFLARE_API_TOKEN: "cloudflare",
        CLOUDFLARE_ACCOUNT_ID: "account",
      },
    );

    expect(result.defaultModelId).toBe("seed-lite-record");
    expect(new Set(result.models.map((model) => model.provider))).toEqual(
      new Set(["BYTEPLUS", "GROQ", "GEMINI", "CLOUDFLARE"]),
    );
  });

  it("admits Cloudflare Creative Director TEXT while excluding reasoning rows", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "cloudflare-director",
          provider: "CLOUDFLARE",
          providerModelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          capabilities: { creativeDirector: true },
        }),
        row({
          id: "groq-reasoning",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-120b",
          mediaKind: "REASONING",
          capabilities: { creativeDirector: true, reasoning: true },
        }),
      ],
      "creative-director",
      {
        CLOUDFLARE_API_TOKEN: "cloudflare",
        CLOUDFLARE_ACCOUNT_ID: "account",
        GROQ_API_KEY: "groq",
      },
    );

    expect(result.models.map((model) => model.id)).toEqual([
      "cloudflare-director",
    ]);
  });
});

describe("VOICE task pricing discovery", () => {
  const requestPrice = {
    id: "voice-request-price",
    pricingDimension: "REQUEST" as const,
    unitQuantity: 1,
    usageRates: null,
  };
  const characterPrice = {
    id: "voice-character-price",
    pricingDimension: "CHARACTER" as const,
    unitQuantity: 1000,
    usageRates: null,
  };
  const secondPrice = {
    id: "voice-second-price",
    pricingDimension: "SECOND" as const,
    unitQuantity: 60,
    usageRates: null,
  };

  it("shows transcription only with SECOND or REQUEST pricing", () => {
    const whisper = (priceVersions: StudioModelRow["priceVersions"]) =>
      row({
        id: "whisper",
        provider: "GROQ",
        providerModelId: "whisper-large-v3-turbo",
        mediaKind: "VOICE",
        capabilities: { transcription: true },
        priceVersions,
      });

    expect(
      selectDiscoverableStudioModels(
        [whisper([secondPrice])],
        "transcription",
        { GROQ_API_KEY: "groq" },
      ).models.map((model) => model.id),
    ).toEqual(["whisper"]);
    expect(
      selectDiscoverableStudioModels(
        [whisper([requestPrice])],
        "transcription",
        { GROQ_API_KEY: "groq" },
      ).models.map((model) => model.id),
    ).toEqual(["whisper"]);
    expect(
      selectDiscoverableStudioModels(
        [whisper([characterPrice])],
        "transcription",
        { GROQ_API_KEY: "groq" },
      ).models,
    ).toEqual([]);
  });

  it("shows speech synthesis only with CHARACTER or REQUEST pricing", () => {
    const tts = (priceVersions: StudioModelRow["priceVersions"]) =>
      row({
        id: "tts",
        provider: "BYTEPLUS",
        providerModelId: "seed-tts-2.0",
        mediaKind: "VOICE",
        capabilities: { speechSynthesis: true },
        priceVersions,
      });

    expect(
      selectDiscoverableStudioModels(
        [tts([characterPrice])],
        "speech-synthesis",
        { BYTEPLUS_SPEECH_API_KEY: "speech" },
      ).models.map((model) => model.id),
    ).toEqual(["tts"]);
    expect(
      selectDiscoverableStudioModels(
        [tts([requestPrice])],
        "speech-synthesis",
        { BYTEPLUS_SPEECH_API_KEY: "speech" },
      ).models.map((model) => model.id),
    ).toEqual(["tts"]);
    expect(
      selectDiscoverableStudioModels([tts([secondPrice])], "speech-synthesis", {
        BYTEPLUS_SPEECH_API_KEY: "speech",
      }).models,
    ).toEqual([]);
  });
});

describe("dual-use reasoning commercialization", () => {
  it("keeps REQUEST-priced dual-use models in Prompt Enhance but out of paid TEXT Studios", () => {
    const requestPrice = {
      id: "reasoning-request-price",
      pricingDimension: "REQUEST" as const,
      unitQuantity: 1,
      usageRates: null,
    };
    const dualUse = row({
      id: "groq-120b",
      provider: "GROQ",
      providerModelId: "openai/gpt-oss-120b",
      mediaKind: "TEXT",
      capabilities: {
        reasoning: true,
        creativeDirector: true,
        storyPlanning: true,
        "task:prompt-enhancement": true,
      },
      priceVersions: [requestPrice],
    });

    expect(
      selectDiscoverableStudioModels([dualUse], "prompt-enhancement", {
        GROQ_API_KEY: "groq",
      }).models.map((model) => model.id),
    ).toEqual(["groq-120b"]);
    expect(
      selectDiscoverableStudioModels([dualUse], "creative-director", {
        GROQ_API_KEY: "groq",
      }).models,
    ).toEqual([]);
    expect(
      selectDiscoverableStudioModels([dualUse], "story-planning", {
        GROQ_API_KEY: "groq",
      }).models,
    ).toEqual([]);
  });

  it("exposes dual-use Groq and Gemini models to paid creative tasks only with valid external token rates", () => {
    const rows = [
      row({
        id: "groq-120b",
        provider: "GROQ",
        providerModelId: "openai/gpt-oss-120b",
        mediaKind: "TEXT",
        capabilities: {
          reasoning: true,
          creativeDirector: true,
          storyPlanning: true,
          "task:prompt-enhancement": true,
        },
      }),
      row({
        id: "gemini-38",
        provider: "GEMINI",
        providerModelId: "gemini-3.8-flash",
        mediaKind: "TEXT",
        capabilities: {
          reasoning: true,
          creativeDirector: true,
          storyPlanning: true,
          "task:prompt-enhancement": true,
        },
      }),
    ];

    const env = { GROQ_API_KEY: "groq", GEMINI_API_KEY: "gemini" };
    expect(
      new Set(
        selectDiscoverableStudioModels(
          rows,
          "creative-director",
          env,
        ).models.map((model) => model.id),
      ),
    ).toEqual(new Set(["groq-120b", "gemini-38"]));
    expect(
      new Set(
        selectDiscoverableStudioModels(rows, "story-planning", env).models.map(
          (model) => model.id,
        ),
      ),
    ).toEqual(new Set(["groq-120b", "gemini-38"]));
    expect(
      new Set(
        selectDiscoverableStudioModels(
          rows,
          "prompt-enhancement",
          env,
        ).models.map((model) => model.id),
      ),
    ).toEqual(new Set(["groq-120b", "gemini-38"]));
  });

  it("offers Brand Voice on token-priced Gemini models only", () => {
    const flash = row({
      id: "gemini-38",
      provider: "GEMINI",
      providerModelId: "gemini-3.8-flash",
      displayName: "Gemini 3.8 Flash",
      capabilities: { creativeDirector: true },
    });
    const lite = row({
      id: "gemini-35-lite",
      provider: "GEMINI",
      providerModelId: "gemini-3.5-flash-lite",
      displayName: "Gemini 3.5 Flash-Lite",
      capabilities: { chat: true },
    });
    const env = { GEMINI_API_KEY: "gemini" };
    const ids = (rows: StudioModelRow[]) =>
      selectDiscoverableStudioModels(rows, "brand-strategy", env).models.map(
        (model) => model.id,
      );

    expect(ids([flash, lite])).toEqual(["gemini-35-lite", "gemini-38"]);
    const flatPriced = {
      ...flash,
      priceVersions: [
        {
          ...flash.priceVersions[0]!,
          pricingDimension: "REQUEST" as const,
          usageRates: null,
        },
      ],
    };
    expect(ids([flatPriced, lite])).toEqual(["gemini-35-lite"]);
  });

  it("hides externally-priced text models when the estimator belongs to the wrong provider class", () => {
    const bad = row({
      id: "groq-bad-price",
      provider: "GROQ",
      providerModelId: "openai/gpt-oss-120b",
      capabilities: { creativeDirector: true },
      priceVersions: [bytePlusPrice],
    });
    expect(
      selectDiscoverableStudioModels([bad], "creative-director", {
        GROQ_API_KEY: "groq",
      }).models,
    ).toEqual([]);
  });
});

describe("prompt enhancement model discovery", () => {
  it("discovers configured NVIDIA, Groq, Gemini, and explicit Cloudflare models", () => {
    const result = selectDiscoverableStudioModels(
      [
        row({
          id: "nvidia-reasoning",
          provider: "NVIDIA",
          providerModelId: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
          displayName: "Nemotron",
          mediaKind: "REASONING",
          capabilities: {
            reasoning: true,
            "task:prompt-enhancement": true,
          },
        }),
        row({
          id: "groq-reasoning",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-120b",
          displayName: "GPT-OSS 120B",
          mediaKind: "REASONING",
          capabilities: {
            reasoning: true,
            "task:prompt-enhancement": true,
          },
        }),
        row({
          id: "gemini-reasoning",
          provider: "GEMINI",
          providerModelId: "gemini-3.8-flash",
          displayName: "Gemini 3.8 Flash",
          mediaKind: "REASONING",
          capabilities: {
            reasoning: true,
            "task:prompt-enhancement": true,
          },
        }),
        row({
          id: "cloudflare-text",
          provider: "CLOUDFLARE",
          providerModelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          displayName: "Llama 3.3 70B",
          mediaKind: "TEXT",
          capabilities: { "task:prompt-enhancement": true },
        }),
        row({
          id: "generic-text",
          provider: "GROQ",
          providerModelId: "openai/gpt-oss-20b",
          mediaKind: "TEXT",
          capabilities: { chat: true },
        }),
      ],
      "prompt-enhancement",
      {
        NVIDIA_API_KEY: "nvidia",
        GROQ_API_KEY: "groq",
        GEMINI_API_KEY: "gemini",
        CLOUDFLARE_API_TOKEN: "cloudflare",
        CLOUDFLARE_ACCOUNT_ID: "account",
      },
    );

    expect(result.defaultModelId).toBe("nvidia-reasoning");
    expect(result.models.map((model) => model.id)).toEqual([
      "nvidia-reasoning",
      "gemini-reasoning",
      "groq-reasoning",
      "cloudflare-text",
    ]);
    expect(result.models.some((model) => model.id === "generic-text")).toBe(
      false,
    );
  });
});

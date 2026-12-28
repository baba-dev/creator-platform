import { describe, expect, it, vi } from "vitest";

import { getProviderRuntimeReadiness, ProviderRequestError } from "../src";
import {
  createBytePlusMediaKitProvider,
  createBytePlusProvider,
  mapBytePlusError,
} from "../src/byteplus";
import { createGeminiProvider } from "../src/gemini";
import { mapGroqError } from "../src/groq";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function byteplus(...responses: Response[]) {
  const fetch = vi.fn();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  return {
    fetch,
    provider: createBytePlusProvider({
      apiKey: "key",
      region: "ap-southeast-1",
      visionAccessKeyId: "ak",
      visionSecretAccessKey: "sk",
      fetch: fetch as unknown as typeof globalThis.fetch,
    }),
    body: () =>
      JSON.parse((fetch.mock.calls[0]![1] as RequestInit).body as string),
  };
}

const VIDEO_URL = "https://ark-content.tos-ap-southeast-1.bytepluses.com/a.mp4";
const IMAGE_URL = "https://ark-content.tos-ap-southeast-1.bytepluses.com/a.png";

// These fixtures follow the documented ModelArk responses rather than the
// adapter's own expectations.
describe("ModelArk video task responses", () => {
  it("accepts the documented `error: null` on a succeeded task", async () => {
    const { provider } = byteplus(
      json({
        id: "cgt-1",
        model: "dreamina-seedance-2-0-260128",
        status: "succeeded",
        error: null,
        content: { video_url: VIDEO_URL },
        usage: { completion_tokens: 10, total_tokens: 10 },
      }),
    );
    await expect(provider.getJob("cgt-1")).resolves.toMatchObject({
      status: "succeeded",
      outputUrls: [VIDEO_URL],
    });
  });

  it("accepts null content and usage while a task is running", async () => {
    const { provider } = byteplus(
      json({
        id: "cgt-1",
        status: "running",
        error: null,
        content: null,
        usage: null,
      }),
    );
    await expect(provider.getJob("cgt-1")).resolves.toMatchObject({
      status: "processing",
    });
  });
});

describe("Seedance request parameters", () => {
  const submit = async (
    modelId: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const context = byteplus(json({ id: "cgt-1" }));
    await context.provider.submit({
      idempotencyKey: "k",
      modelId,
      mediaKind: "video",
      input,
    });
    return context.body();
  };
  const source = [
    { role: "SOURCE_VIDEO", url: "https://creator.example.com/v.mp4" },
  ];

  it.each([
    "dreamina-seedance-2-0-mini-260615",
    "dreamina-seedance-2-0-fast-260128",
    "dreamina-seedance-2-0-260128",
  ])("omits parameters that only Seedance 2.5 accepts for %s", async (id) => {
    const body = await submit(id, {
      workflow: "EDIT",
      prompt: "Replace the sky",
      sources: source,
      aspectRatio: "adaptive",
      durationSeconds: -1,
    });
    expect(body).not.toHaveProperty("omni_reference_task_type");
    expect(body).not.toHaveProperty("output_format");
  });

  it("keeps the explicit task type and format for Seedance 2.5", async () => {
    const body = await submit("dreamina-seedance-2-5-260628", {
      workflow: "EDIT",
      prompt: "Replace the sky",
      sources: source,
      aspectRatio: "adaptive",
      durationSeconds: -1,
      outputFormat: "mov",
    });
    expect(body).toMatchObject({
      omni_reference_task_type: "edit",
      output_format: "mov",
    });
  });

  it.each([
    ["BEFORE", /extend .*backward/i],
    ["AFTER", /extend .*forward/i],
  ] as const)(
    "tells the model to extend %s the source",
    async (extensionDirection, expected) => {
      const body = await submit("dreamina-seedance-2-5-260628", {
        workflow: "EXTEND",
        extensionDirection,
        prompt: "The car keeps driving",
        sources: source,
        aspectRatio: "adaptive",
        durationSeconds: 5,
      });
      const [text] = body.content as Array<{ text: string }>;
      expect(text!.text).toMatch(expected);
      expect(text!.text).toContain("The car keeps driving");
    },
  );
});

describe("Seedream batches", () => {
  const image = {
    idempotencyKey: "k",
    modelId: "seedream-5-0-260128",
    mediaKind: "image" as const,
  };

  it("keeps the successful images when one image in a batch fails", async () => {
    const { provider } = byteplus(
      json({
        model: "seedream-5-0-260128",
        created: 1,
        data: [
          { url: IMAGE_URL, size: "2048x2048" },
          {
            error: {
              code: "OutputImageSensitiveContentDetected",
              message: "blocked",
            },
          },
        ],
        usage: { generated_images: 1 },
      }),
    );
    await expect(
      provider.submit({ ...image, input: { prompt: "cats", outputCount: 2 } }),
    ).resolves.toMatchObject({ status: "succeeded", outputUrls: [IMAGE_URL] });
  });

  it("reports a definite rejection when every image fails", async () => {
    const { provider } = byteplus(
      json({
        data: [
          { error: { code: "OutputImageSensitiveContentDetected" } },
          { error: { code: "OutputImageSensitiveContentDetected" } },
        ],
      }),
    );
    await expect(
      provider.submit({ ...image, input: { prompt: "cats", outputCount: 2 } }),
    ).rejects.toMatchObject({
      retryable: false,
      code: "OutputImageSensitiveContentDetected",
    });
  });

  it("states the requested count, which the model otherwise infers", async () => {
    const many = byteplus(json({ data: [{ url: IMAGE_URL }] }));
    await many.provider.submit({
      ...image,
      input: { prompt: "A red shoe", outputCount: 4 },
    });
    expect(many.body().prompt).toMatch(/^A red shoe[\s\S]*4 images/);

    const one = byteplus(json({ data: [{ url: IMAGE_URL }] }));
    await one.provider.submit({ ...image, input: { prompt: "A red shoe" } });
    expect(one.body().prompt).toBe("A red shoe");
  });
});

describe("text output budgets", () => {
  const completion = {
    id: "chat-1",
    choices: [{ message: { role: "assistant", content: "Hi" } }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
  };
  const text = {
    idempotencyKey: "k",
    mediaKind: "text" as const,
    input: { messages: [{ role: "user", content: "Hi" }], maxTokens: 1024 },
  };

  // max_tokens excludes chain-of-thought, while billing includes it. Default
  // thinking therefore spends more than the reservation priced from max_tokens.
  it.each([
    "dola-seed-2-1-turbo-260628",
    "seed-2-0-pro-260328",
    "seed-2-0-lite-260428",
    "seed-2-0-mini-260428",
    "seed-2-0-code-preview-260328",
  ])("disables unpriced thinking for %s", async (modelId) => {
    const { provider, body } = byteplus(json(completion));
    await provider.submit({ ...text, modelId });
    expect(body()).toMatchObject({
      max_tokens: 1024,
      thinking: { type: "disabled" },
    });
  });

  it("does not send thinking controls to the character model", async () => {
    const { provider, body } = byteplus(json(completion));
    await provider.submit({ ...text, modelId: "doubao-seed-character-260628" });
    expect(body()).not.toHaveProperty("thinking");
  });

  it("limits Gemini thinking and bills it as output", async () => {
    const fetch = vi.fn().mockResolvedValue(
      json({
        choices: [{ message: { role: "assistant", content: "Hi" } }],
        // Gemini reports thinking only through total_tokens.
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 115 },
      }),
    );
    const gemini = createGeminiProvider({
      apiKey: "key",
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const result = await gemini.chat({
      idempotencyKey: "k",
      modelId: "gemini-3.8-flash",
      messages: [{ role: "user", content: "Hi" }],
      maxTokens: 1024,
    });
    expect(
      JSON.parse((fetch.mock.calls[0]![1] as RequestInit).body as string),
    ).toMatchObject({ reasoning_effort: "low" });
    expect(result.usage).toEqual({
      promptTokens: 10,
      completionTokens: 105,
      totalTokens: 115,
    });
  });
});

describe("definite provider rejections", () => {
  it("marks only rate limiting as rejected before acceptance", () => {
    expect(mapBytePlusError(429, "")).toMatchObject({
      retryable: true,
      rateLimited: true,
    });
    expect(mapGroqError(429, "")).toMatchObject({ rateLimited: true });
    expect(mapBytePlusError(503, "").rateLimited).toBe(false);
    expect(new ProviderRequestError("x", true).rateLimited).toBe(false);
  });

  it("reports an OmniHuman moderation failure as a failed task", async () => {
    const { provider } = byteplus(
      json({ code: 50511, message: "Post Img Risk Not Pass", data: null }, 400),
    );
    await expect(
      provider.getJob("vision:omnihuman:task-1"),
    ).resolves.toMatchObject({ status: "failed", errorCode: "VISION_50511" });
  });

  it("keeps an OmniHuman credential error out of the task outcome", async () => {
    const { provider } = byteplus(
      json({ code: 50400, message: "Access Denied", data: null }, 400),
    );
    await expect(
      provider.getJob("vision:omnihuman:task-1"),
    ).rejects.toBeInstanceOf(ProviderRequestError);
  });
});

describe("retired provider models", () => {
  const env = { BYTEPLUS_API_KEY: "key" };
  const readiness = (providerModelId: string) =>
    getProviderRuntimeReadiness(
      { provider: "BYTEPLUS", mediaKind: "TEXT", providerModelId },
      env,
    );

  it.each(["seed-1-8-251228", "seed-1-6-250915", "seed-1-6-flash-250715"])(
    "does not offer %s after its shutdown",
    (id) => {
      expect(readiness(id)).toEqual({
        configured: false,
        reason: "MODEL_RETIRED",
      });
    },
  );

  it("still offers its replacement", () => {
    expect(readiness("seed-2-0-lite-260428").configured).toBe(true);
  });
});

it("accepts null result and error fields from a running MediaKit task", async () => {
  const mediakit = createBytePlusMediaKitProvider({
    apiKey: "key",
    fetch: vi.fn().mockResolvedValue(
      json({
        success: true,
        task_id: "t1",
        status: "running",
        result: null,
        error: null,
      }),
    ) as unknown as typeof globalThis.fetch,
  });
  await expect(mediakit.getTask("t1")).resolves.toMatchObject({
    status: "processing",
  });
});

import { afterEach, expect, it, vi } from "vitest";

const updateMany = vi.hoisted(() => vi.fn());
vi.mock("@aiwa/db", () => ({ db: { chatThread: { updateMany } } }));
import { generateConversationTitle } from "./title-generator";

afterEach(() => vi.unstubAllGlobals());

it("asks for the JSON that the reasoning adapter parses", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "key");
  const fetch = vi.fn().mockImplementation(async (_url, init: RequestInit) => {
    const system = JSON.parse(String(init.body)).messages[0].content as string;
    // The model does as told: JSON only when the prompt asks for JSON.
    const title = "Omani Desert Product Shoot";
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: /JSON/.test(system) ? JSON.stringify({ title }) : title,
            },
          },
        ],
      }),
    );
  });
  vi.stubGlobal("fetch", fetch);

  await expect(
    generateConversationTitle({
      conversationId: "c1",
      initialPrompt: "Create a photograph of perfume on a dune",
    }),
  ).resolves.toBe("Omani Desert Product Shoot");
});

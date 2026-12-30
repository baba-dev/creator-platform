import { readFileSync } from "node:fs";
import { loadBillingAssets } from "./src/billing-assets";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "media-ops": "scripts/media-ops.ts",
    "generation-readiness": "scripts/generation-readiness.ts",
    "paymob-acceptance": "scripts/paymob-acceptance.ts",
    "byteplus-smoke": "scripts/byteplus-smoke.ts",
  },
  bundle: true,
  define: { __BILLING_ASSETS__: JSON.stringify(loadBillingAssets()) },
  banner: {
    js: ["manrope", "bricolage-grotesque", "noto-sans-arabic"]
      .map(
        (name) =>
          "/*! " +
          name +
          "\n" +
          readFileSync(
            "node_modules/@fontsource/" + name + "/LICENSE",
            "utf8",
          ) +
          " */",
      )
      .join("\n"),
  },
  clean: true,
  format: ["esm"],
  noExternal: [/^(?!@prisma\/|\.prisma\/|sharp$).*/],
  external: ["@prisma/client", "sharp"],
  platform: "node",
  sourcemap: true,
  target: "node24",
});

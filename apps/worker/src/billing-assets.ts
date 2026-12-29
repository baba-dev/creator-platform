import { readFileSync } from "node:fs";

// tsup embeds all four assets. Development and tests read the same local files.
export function loadBillingAssets() {
  const read = (file: string) => readFileSync(file).toString("base64");
  const font = (name: string, subset: string, weight: string) =>
    read(
      "node_modules/@fontsource/" +
        name +
        "/files/" +
        name +
        "-" +
        subset +
        "-" +
        weight +
        "-normal.woff",
    );
  return {
    body: font("manrope", "latin", "500"),
    display: font("bricolage-grotesque", "latin", "700"),
    arabic: font("noto-sans-arabic", "arabic", "500"),
    logo: read(
      "../web/public/brand/logos/creators-horizontal-black-transparent.webp",
    ),
  };
}

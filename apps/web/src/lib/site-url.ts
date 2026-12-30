const productionOrigin = "https://creator.aiwamediagroup.com";

/**
 * Origin for public metadata. Release artifacts are built in CI with a loopback
 * APP_URL, which must never be baked into prerendered pages.
 */
export function siteOrigin(
  env: Record<string, string | undefined> = process.env,
): string {
  if (!env.APP_URL) return productionOrigin;
  const url = new URL(env.APP_URL);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return loopback && env.NEXT_PHASE === "phase-production-build"
    ? productionOrigin
    : url.origin;
}

/** Raster artwork: most link-preview crawlers ignore SVG images. */
export const socialPreviewImage = {
  url: "/brand/social/creators-social-preview-1200x630.png",
  width: 1200,
  height: 630,
  alt: "Aiwa Creators: one AI workspace for image, video and voice",
};

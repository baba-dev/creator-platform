import type { PaymobConfig } from "./paymob";

// Apply these restrictions to new writes only. Historical evidence and callback
// processing must retain every configured integration, including paused methods.
const capabilities = [
  "card",
  "omannet",
  "card-refund",
  "card-void",
  "omannet-refund",
] as const;
type Capability = (typeof capabilities)[number];
const split = (s: string | undefined) =>
  s?.trim() ? s.split(",").map((x) => x.trim()) : [];
export function livePolicy(env: NodeJS.ProcessEnv = process.env) {
  const audience = env.PAYMOB_LIVE_AUDIENCE ?? "off";
  const enabled = split(env.PAYMOB_LIVE_CAPABILITIES);
  const ids = split(env.PAYMOB_LIVE_PILOT_ORGANIZATIONS);
  const invalid =
    !["off", "pilot", "all"].includes(audience) ||
    (audience === "pilot" && !ids.length) ||
    (audience === "all" && ids.length > 0) ||
    ids.some((id) => !/^c[a-z0-9]{24}$/.test(id)) ||
    enabled.some((c) => !capabilities.some((k) => k === c)) ||
    (audience !== "off" && !enabled.length);
  const scope = invalid ? "invalid" : audience;
  return {
    scope,
    allows: (key: Capability, organizationId: string) =>
      enabled.includes(key) &&
      (scope === "all" || (scope === "pilot" && ids.includes(organizationId))),
    configured: (key: Capability) =>
      (scope === "all" || scope === "pilot") && enabled.includes(key),
  };
}

export function checkoutOffer(
  config: PaymobConfig,
  organizationId: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (config.checkoutPaused) return null;
  const policy = livePolicy(env);
  const ids = config.integrationIds.filter(
    (id) =>
      config.mode === "test" ||
      policy.allows(
        String(id) === config.omanNetId ? "omannet" : "card",
        organizationId,
      ),
  );
  if (!ids.length) return null;
  return {
    pilot: config.mode === "live" && policy.scope === "pilot",
    config: {
      ...config,
      integrationIds: ids,
      omanNetId: ids.some((id) => String(id) === config.omanNetId)
        ? config.omanNetId
        : undefined,
    },
  };
}

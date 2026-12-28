/** Owner-only, observational quota data; does not grant permission to run a turn. */
export type QuotaWindow = { usedPercent: number; windowDurationMins: number; resetsAt: number };
export type QuotaObservation = { status: "unknown" | "unsupported" | "stale" | "available" | "exhausted";
  observedAt?: number; primary?: QuotaWindow; secondary?: QuotaWindow };
const MAX_AGE_MS = 60_000;
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function window(value: unknown): QuotaWindow | undefined {
  const w = record(value);
  const p = w?.usedPercent, d = w?.windowDurationMins, r = w?.resetsAt;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 100 ||
      typeof d !== "number" || !Number.isSafeInteger(d) || d <= 0 ||
      typeof r !== "number" || !Number.isSafeInteger(r) || r <= 0 || r > 8_640_000_000_000) return undefined;
  return {usedPercent: p, windowDurationMins: d, resetsAt: r};
}
/** Accept only the Codex bucket; never retain account identity, credit details or provider extensions. */
export function parseQuota(value: unknown, observedAt: number): QuotaObservation {
  const outer = record(value), byId = record(outer?.rateLimitsByLimitId);
  const rate = record(byId ? byId.codex : outer?.rateLimits);
  if (!rate || rate.limitId !== "codex") return {status:"unknown"};
  const primary = window(rate.primary), secondary = window(rate.secondary);
  if ((!primary && !secondary) ||
      (rate.primary != null && !primary) || (rate.secondary != null && !secondary))
    return {status:"unknown"};
  return {status: (primary?.usedPercent === 100 || secondary?.usedPercent === 100 ||
      (typeof rate.rateLimitReachedType === "string" && rate.rateLimitReachedType.length > 0)) ? "exhausted" : "available",
    observedAt, ...(primary ? {primary} : {}), ...(secondary ? {secondary} : {})};
}
export function quotaAt(observation: QuotaObservation, now: number): QuotaObservation {
  const q = structuredClone(observation);
  if ((q.status === "available" || q.status === "exhausted") &&
      (q.observedAt === undefined || now < q.observedAt || now - q.observedAt > MAX_AGE_MS ||
       [q.primary,q.secondary].some(w => w && w.resetsAt * 1000 <= now))) q.status = "stale";
  return q;
}

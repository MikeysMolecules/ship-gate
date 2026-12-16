// Outbound safety: target guard and safe GET with redirect re-check. Moved unchanged from gate.ts.
import type { FetchFn } from "./types.ts";

// Must match permissions.external.fetch.backend in manifest.yml.
export const ALLOWED_HOSTS = [
  "example.com", "www.example.com", "www.atlassian.com", "github.com",
  "intergalacticunlimited.com", "www.intergalacticunlimited.com",
];
const UA = "ShipGate/1.0 (+https://github.com/MikeysMolecules/ship-gate)";
const MAX_REQUESTS = 12, MAX_HOPS = 3, TIMEOUT_MS = 8000, MAX_BODY = 1_000_000;

export class GateError extends Error {}

// ---------- outbound safety ----------
export function validateTarget(raw: unknown, allowed: string[] = ALLOWED_HOSTS): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return { ok: false, reason: "URL missing or too long" };
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return { ok: false, reason: "Not a valid URL" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "Only https URLs are allowed" };
  if (u.username || u.password) return { ok: false, reason: "URLs with credentials are not allowed" };
  if (u.port && u.port !== "443") return { ok: false, reason: "Only port 443 is allowed" };
  const h = u.hostname.toLowerCase();
  if (/^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return { ok: false, reason: "IP address targets are not allowed" };
  if (h === "localhost" || /\.(local|internal|localhost)$/.test(h)) return { ok: false, reason: "Private hostnames are not allowed" };
  if (!allowed.includes(h)) return { ok: false, reason: "Host " + h + " is not on the egress allowlist" };
  u.hash = "";
  return { ok: true, url: u };
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new GateError("Request timed out")), ms); })]);
  } finally { clearTimeout(t); }
}

export async function safeGet(fetchFn: FetchFn, raw: string, budget: { used: number }, allowed: string[]) {
  let url = raw;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const v = validateTarget(url, allowed);
    if (!v.ok) throw new GateError(v.reason);
    if (budget.used >= MAX_REQUESTS) throw new GateError("Request budget for this run is used up");
    budget.used++;
    const res = await withTimeout(fetchFn(v.url.toString(), { method: "GET", redirect: "manual", headers: { "User-Agent": UA, Accept: "text/html,text/css,*/*;q=0.5" } }), TIMEOUT_MS);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return { res, finalUrl: v.url.toString(), body: "" };
      url = new URL(loc, v.url).toString();
      continue;
    }
    const body = (await withTimeout(res.text(), TIMEOUT_MS)).slice(0, MAX_BODY);
    return { res, finalUrl: v.url.toString(), body };
  }
  throw new GateError("Too many redirects");
}

export const MAX_SHEETS = 8;
export const clip = (s: string, n = 120) => (s.length > n ? s.slice(0, n) + "..." : s);

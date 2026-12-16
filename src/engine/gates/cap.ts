// Per project hourly run cap, stored in Forge KVS. No Forge imports here: the store is injected so tests can mock it.
// Key: cap:<project>:<UTC hour bucket>, e.g. cap:SG:2026-12-16T14. Config override: config:<project>.hourlyRunCap.

export interface KvsLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, options?: { keyPolicy?: "OVERRIDE" | "FAIL_IF_EXISTS" }): Promise<void>;
}

export const DEFAULT_HOURLY_CAP = 20;
const MAX_CAP = 1000;
const PROJECT_RE = /^[A-Z][A-Z0-9_]{0,9}$/;
const ISSUE_KEY_RE = /^([A-Z][A-Z0-9_]{0,9})-\d{1,9}$/;

export type CapErrorCode = "HOURLY_CAP_EXCEEDED" | "CAP_STORE_UNAVAILABLE" | "BAD_PROJECT";
export interface CapError { ok: false; error: { code: CapErrorCode; message: string; project: string | null; cap?: number; used?: number; resetsAt?: string }; }
export interface CapAllowed { ok: true; project: string; cap: number; used: number; remaining: number; resetsAt: string; }
export type CapResult = CapAllowed | CapError;

export function projectOf(issueKey: unknown): string | null {
  const m = typeof issueKey === "string" ? ISSUE_KEY_RE.exec(issueKey.trim().toUpperCase()) : null;
  return m ? m[1] : null;
}

export function hourBucket(now: Date): string {
  return now.toISOString().slice(0, 13); // YYYY-MM-DDTHH, UTC
}

export function nextHourStart(now: Date): string {
  const t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours() + 1);
  return new Date(t).toISOString();
}

export const capKey = (project: string, bucket: string) => "cap:" + project + ":" + bucket;
export const configKey = (project: string) => "config:" + project;

function validCap(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_CAP ? v : null;
}

export async function resolveCap(store: KvsLike, project: string): Promise<number> {
  const cfg = await store.get(configKey(project));
  if (cfg && typeof cfg === "object") {
    const c = validCap((cfg as Record<string, unknown>).hourlyRunCap);
    if (c !== null) return c;
  }
  return DEFAULT_HOURLY_CAP;
}

function isConflict(e: unknown): boolean {
  const s = String((e as any)?.code ?? "") + " " + String((e as any)?.message ?? e ?? "");
  return /CONFLICT|already exists|FAIL_IF_EXISTS/i.test(s);
}

// Counts this run if the project is under its cap for the current UTC hour. Fails closed on store errors.
export async function takeRunSlot(store: KvsLike, project: string | null, now: Date = new Date()): Promise<CapResult> {
  if (!project || !PROJECT_RE.test(project)) {
    return { ok: false, error: { code: "BAD_PROJECT", message: "No valid Jira project for this run, so Ship Gate did not run.", project: null } };
  }
  const bucket = hourBucket(now);
  const resetsAt = nextHourStart(now);
  const key = capKey(project, bucket);
  try {
    const cap = await resolveCap(store, project);
    const raw = await store.get(key);
    const used = typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : raw === undefined || raw === null ? 0 : NaN;
    if (Number.isNaN(used)) throw new Error("Bad counter value");
    if (used >= cap) {
      return { ok: false, error: { code: "HOURLY_CAP_EXCEEDED", message: "Hourly run cap reached for project " + project + ": " + used + " of " + cap + " runs used this hour. No checks were run. Try again after " + resetsAt + ".", project, cap, used, resetsAt } };
    }
    if (used === 0) {
      // First run of the hour: create the key only if nobody else created it first.
      try { await store.set(key, 1, { keyPolicy: "FAIL_IF_EXISTS" }); }
      catch (e) {
        if (!isConflict(e)) throw e;
        const again = await store.get(key);
        const n = typeof again === "number" && Number.isInteger(again) && again >= 0 ? again : 1;
        if (n >= cap) return { ok: false, error: { code: "HOURLY_CAP_EXCEEDED", message: "Hourly run cap reached for project " + project + ": " + n + " of " + cap + " runs used this hour. No checks were run. Try again after " + resetsAt + ".", project, cap, used: n, resetsAt } };
        await store.set(key, n + 1);
        return { ok: true, project, cap, used: n + 1, remaining: cap - n - 1, resetsAt };
      }
    } else {
      await store.set(key, used + 1);
    }
    return { ok: true, project, cap, used: used + 1, remaining: cap - used - 1, resetsAt };
  } catch {
    return { ok: false, error: { code: "CAP_STORE_UNAVAILABLE", message: "Ship Gate could not check the hourly run cap for project " + project + ", so it did not run. Try again later.", project } };
  }
}

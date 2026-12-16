// Gate 3, deploy check. Builds on gate.ts (validateTarget, safeGet, headerChecks); nothing there is changed.
// Every probe is a read-only GET through safeGet, so the existing SSRF guard checks each URL and each redirect hop.
import { createHash, randomBytes } from "node:crypto";
import { validateTarget, safeGet, ALLOWED_HOSTS, GateError } from "../ssrf.ts";
import { headerChecks } from "./probes.ts";
import { canonicalJson } from "../gate.ts";
import type { FetchFn, CheckResult } from "../types.ts";
import type { KvsLike } from "./cap.ts";

export interface RollbackRecord { target: string; recordedAt: string; by?: string; }
export interface DeployReport {
  gate: "gate3-deploy"; project: string; target: string; startedAt: string; verdict: "SHIP" | "HOLD";
  checks: CheckResult[]; reasons: string[]; warnings: string[]; requests: number; proofHash: string;
}
export interface DeployConfig { privatePaths?: string[]; allowed?: string[]; now?: Date; randomPath?: string; }

const PROJECT_RE = /^[A-Z][A-Z0-9_]{0,9}$/;
const MAX_PRIVATE_PATHS = 8;
const clip = (s: string, n = 120) => (s.length > n ? s.slice(0, n) + "..." : s);

export const rollbackKey = (project: string) => "rollback:" + project;

// Writes rollback:<project> with the time it was recorded. Call it before the deploy.
export async function recordRollbackTarget(store: KvsLike, project: string, target: string, now: Date = new Date(), by?: string): Promise<{ ok: true; key: string; record: RollbackRecord } | { ok: false; error: string }> {
  const p = String(project ?? "").trim().toUpperCase();
  if (!PROJECT_RE.test(p)) return { ok: false, error: "Project key missing or not valid" };
  if (typeof target !== "string" || !target.trim() || target.length > 500) return { ok: false, error: "Rollback target missing or too long" };
  const record: RollbackRecord = { target: target.trim(), recordedAt: now.toISOString(), ...(by ? { by: clip(by, 80) } : {}) };
  await store.set(rollbackKey(p), record);
  return { ok: true, key: rollbackKey(p), record };
}

function rollbackCheck(raw: unknown, started: Date): CheckResult {
  const base = { id: "SG-DEP-001", name: "Rollback target recorded before the run", severity: "high" as const };
  if (raw === undefined || raw === null) return { ...base, pass: false, evidence: "No rollback target recorded for this project" };
  const rec = raw as Partial<RollbackRecord>;
  const t = typeof rec.recordedAt === "string" ? Date.parse(rec.recordedAt) : NaN;
  if (typeof rec.target !== "string" || !rec.target.trim() || Number.isNaN(t)) return { ...base, pass: false, evidence: "Rollback record is incomplete or has no valid recorded time" };
  if (!(t < started.getTime())) return { ...base, pass: false, evidence: "Rollback target " + clip(rec.target, 80) + " was recorded at " + rec.recordedAt + ", not before the run start " + started.toISOString() };
  return { ...base, pass: true, evidence: "Rollback target " + clip(rec.target, 80) + " recorded at " + rec.recordedAt + ", before the run start" };
}

function onTarget(path: string, base: URL): string {
  return new URL(path, base.origin + "/").toString();
}

export async function runDeployCheck(fetchFn: FetchFn, store: KvsLike, project: string, rawUrl: unknown, cfg: DeployConfig = {}): Promise<DeployReport> {
  const allowed = cfg.allowed ?? ALLOWED_HOSTS;
  const started = cfg.now ?? new Date();
  const startedAt = started.toISOString();
  const p = String(project ?? "").trim().toUpperCase();
  const checks: CheckResult[] = [];
  const budget = { used: 0 };
  const target = typeof rawUrl === "string" ? clip(rawUrl.trim(), 300) : "";
  const finish = (): DeployReport => {
    const verdict: "SHIP" | "HOLD" = checks.length > 0 && !checks.some((c) => !c.pass && c.severity !== "low") ? "SHIP" : "HOLD"; // low severity failures are warnings
    const reasons = checks.filter((c) => !c.pass && c.severity !== "low").map((c) => c.id + " " + c.name + ": " + c.evidence);
    const warnings = checks.filter((c) => !c.pass && c.severity === "low").map((c) => "WARN " + c.id + " " + c.name + ": " + c.evidence);
    const core = { gate: "gate3-deploy" as const, project: p, target, startedAt, verdict, checks, reasons, warnings, requests: budget.used };
    return { ...core, proofHash: createHash("sha256").update(canonicalJson(core)).digest("hex").slice(0, 16) };
  };

  // 1. Rollback target
  if (!PROJECT_RE.test(p)) checks.push({ id: "SG-DEP-001", name: "Rollback target recorded before the run", pass: false, severity: "high", evidence: "Project key missing or not valid" });
  else {
    try { checks.push(rollbackCheck(await store.get(rollbackKey(p)), started)); }
    catch { checks.push({ id: "SG-DEP-001", name: "Rollback target recorded before the run", pass: false, severity: "high", evidence: "Could not read the rollback record from storage" }); }
  }

  // 2. Target guard
  const v = validateTarget(rawUrl, allowed);
  if (!v.ok) { checks.push({ id: "SG-URL-001", name: "Target allowed", pass: false, severity: "high", evidence: v.reason }); return finish(); }

  // 3. Home page 200, then response headers
  let home;
  try { home = await safeGet(fetchFn, v.url.toString(), budget, allowed); }
  catch (e) { checks.push({ id: "SG-DEP-002", name: "Home page returns 200", pass: false, severity: "high", evidence: e instanceof GateError ? e.message : "Request failed" }); }
  if (home) {
    checks.push({ id: "SG-DEP-002", name: "Home page returns 200", pass: home.res.status === 200, severity: "high", evidence: "HTTP " + home.res.status + " at " + clip(home.finalUrl) });
    checks.push(...headerChecks(home.res.headers));
  }

  // 4. Random path must be 404 (a 200 here is a soft 404)
  const rnd = cfg.randomPath ?? "/ship-gate-missing-" + randomBytes(8).toString("hex");
  try {
    const r = await safeGet(fetchFn, onTarget(rnd, v.url), budget, allowed);
    const soft = r.res.status === 200;
    checks.push({ id: "SG-DEP-003", name: "Random path returns 404", pass: r.res.status === 404, severity: "high", evidence: "HTTP " + r.res.status + " at " + clip(r.finalUrl) + (soft ? " (soft 404: a missing path returns 200)" : "") });
  } catch (e) {
    checks.push({ id: "SG-DEP-003", name: "Random path returns 404", pass: false, severity: "high", evidence: e instanceof GateError ? e.message : "Request failed" });
  }

  // 5. Configured private paths must refuse anonymous GET with 401 or 403
  const priv = Array.isArray(cfg.privatePaths) ? cfg.privatePaths.filter((x) => typeof x === "string" && x.trim()) : [];
  if (priv.length > MAX_PRIVATE_PATHS) checks.push({ id: "SG-DEP-004", name: "Private paths refuse anonymous access", pass: false, severity: "high", evidence: priv.length + " private paths configured, more than the limit of " + MAX_PRIVATE_PATHS });
  for (const path of priv.slice(0, MAX_PRIVATE_PATHS)) {
    const id = "SG-DEP-004";
    const name = "Private path refuses anonymous access: " + clip(path, 60);
    try {
      const u = new URL(path, v.url.origin + "/");
      if (u.origin !== v.url.origin) { checks.push({ id, name, pass: false, severity: "high", evidence: "Private path is on another origin, not checked" }); continue; }
      const r = await safeGet(fetchFn, u.toString(), budget, allowed);
      const pass = r.res.status === 401 || r.res.status === 403;
      checks.push({ id, name, pass, severity: "high", evidence: "HTTP " + r.res.status + (r.res.status === 200 ? " (private path is open to anonymous visitors)" : pass ? "" : " (expected 401 or 403)") });
    } catch (e) {
      checks.push({ id, name, pass: false, severity: "high", evidence: e instanceof GateError ? e.message : "Request failed" });
    }
  }
  return finish();
}

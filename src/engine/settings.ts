// Project settings and rollback recording, pure logic with the KVS store injected. No Forge imports.
import { validateTarget, ALLOWED_HOSTS } from "./ssrf";
import { configKey, takeRunSlot, DEFAULT_HOURLY_CAP } from "./gates/cap";
import type { KvsLike } from "./gates/cap";
import { recordRollbackTarget, rollbackKey, type RollbackRecord } from "./gates/deploy";
import { DEMO_PALETTE } from "./gates/tokens";
import type { PaletteConfig } from "./types";
import type { GateName } from "./index";

export const PROJECT_RE = /^[A-Z][A-Z0-9_]{0,9}$/;
const MAX_TARGETS = 5, MAX_PRIVATE_PATHS = 8, MAX_FRESHNESS = 168;
const PRIVATE_PATH_RE = /^\/[A-Za-z0-9._~\-/]{0,200}$/;
const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export interface Attestation { attested: true; userId: string; at: string; }
export interface ProjectConfig {
  targets: string[];
  privatePaths: string[];
  hourlyRunCap: number;
  gates: { existing: boolean; deploy: boolean };
  tokenPreset: "demo" | "custom";
  tokens: string[];
  freshnessHours: number;
  ownerAttestation: Attestation | null;
  updatedAt?: string;
}

// Demo config uses the good fixture's values. The target is the fixture host https://example.com/.
// Demo defaults; point these at your own site when you install.
export const DEMO_CONFIG: ProjectConfig = {
  targets: ["https://example.com/"],
  privatePaths: ["/admin"],
  hourlyRunCap: DEFAULT_HOURLY_CAP,
  gates: { existing: true, deploy: true },
  tokenPreset: "demo",
  tokens: [],
  freshnessHours: 4,
  ownerAttestation: null,
};
export const DEMO_ROLLBACK_TARGET = "v1.2.3";

export function normProject(p: unknown): string | null {
  const s = typeof p === "string" ? p.trim().toUpperCase() : "";
  return PROJECT_RE.test(s) ? s : null;
}

// Project comes only from Forge context, never from action inputs or the UI payload.
export function projectFromContext(context: any): string | null {
  const direct = normProject(context?.extension?.project?.key) ?? normProject(context?.jira?.projectKey) ?? normProject(context?.projectKey);
  if (direct) return direct;
  const issue = context?.extension?.issue?.key ?? context?.jira?.issueKey ?? context?.issueKey;
  const m = typeof issue === "string" ? /^([A-Z][A-Z0-9_]{0,9})-\d{1,9}$/.exec(issue.trim().toUpperCase()) : null;
  return m ? m[1] : null;
}

const strList = (v: unknown): string[] => Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean) : typeof v === "string" ? v.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) : [];

export function validateConfigInput(input: any, allowed: string[] = ALLOWED_HOSTS): { ok: true; config: Omit<ProjectConfig, "ownerAttestation"> } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const targets = strList(input?.targets ?? input?.targetUrls);
  if (!targets.length) errors.push("Add at least one target URL.");
  if (targets.length > MAX_TARGETS) errors.push("At most " + MAX_TARGETS + " target URLs.");
  for (const t of targets) {
    const v = validateTarget(t, allowed);
    if (!v.ok) errors.push("Target " + t.slice(0, 80) + ": " + v.reason + ".");
  }
  const privatePaths = strList(input?.privatePaths);
  if (privatePaths.length > MAX_PRIVATE_PATHS) errors.push("At most " + MAX_PRIVATE_PATHS + " private paths.");
  for (const p of privatePaths) if (!PRIVATE_PATH_RE.test(p) || p.includes("//")) errors.push("Private path " + p.slice(0, 60) + " must be a path on the target, starting with /.");
  let hourlyRunCap = DEFAULT_HOURLY_CAP;
  if (input?.hourlyRunCap !== undefined && input?.hourlyRunCap !== null && input?.hourlyRunCap !== "") {
    const n = Number(input.hourlyRunCap);
    if (!Number.isInteger(n) || n < 0 || n > 1000) errors.push("Hourly run cap must be a whole number from 0 to 1000.");
    else hourlyRunCap = n;
  }
  const g = input?.gates ?? {};
  const gates = { existing: g.existing !== false, deploy: g.deploy !== false };
  if (!gates.existing && !gates.deploy) errors.push("Turn on at least one gate.");
  const tokenPreset: "demo" | "custom" = input?.tokenPreset === "custom" ? "custom" : "demo";
  const tokens = strList(input?.tokens).map((t) => t.toLowerCase());
  if (tokenPreset === "custom") {
    if (!tokens.length) errors.push("Paste at least one token color, or pick the demo preset.");
    for (const t of tokens) if (!HEX_RE.test(t)) errors.push("Token " + t.slice(0, 20) + " is not a hex color.");
  }
  let freshnessHours = 4;
  if (input?.freshnessHours !== undefined && input?.freshnessHours !== null && input?.freshnessHours !== "") {
    const n = Number(input.freshnessHours);
    if (!Number.isInteger(n) || n < 1 || n > MAX_FRESHNESS) errors.push("Freshness hours must be a whole number from 1 to " + MAX_FRESHNESS + ".");
    else freshnessHours = n;
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, config: { targets, privatePaths, hourlyRunCap, gates, tokenPreset, tokens: tokenPreset === "custom" ? tokens : [], freshnessHours } };
}

export async function readConfig(store: KvsLike, project: string): Promise<ProjectConfig | null> {
  const raw = (await store.get(configKey(project))) as any;
  if (!raw || typeof raw !== "object") return null;
  return { ...DEMO_CONFIG, ...raw, gates: { ...DEMO_CONFIG.gates, ...(raw.gates ?? {}) } };
}

export async function readRollback(store: KvsLike, project: string): Promise<RollbackRecord | null> {
  const raw = await store.get(rollbackKey(project));
  return raw && typeof raw === "object" ? (raw as RollbackRecord) : null;
}

export function isAttested(cfg: ProjectConfig | null): boolean {
  const a = cfg?.ownerAttestation;
  return !!a && a.attested === true && typeof a.userId === "string" && !!a.userId && typeof a.at === "string" && !Number.isNaN(Date.parse(a.at));
}

export function paletteOf(cfg: ProjectConfig | null): PaletteConfig {
  if (cfg?.tokenPreset === "custom" && Array.isArray(cfg.tokens) && cfg.tokens.length) return { tokens: cfg.tokens, bases: [], allow: [] };
  return DEMO_PALETTE;
}

export function enabledGates(cfg: ProjectConfig | null): GateName[] {
  const out: GateName[] = [];
  if (cfg?.gates?.existing !== false) out.push("existing");
  if (cfg?.gates?.deploy !== false) out.push("deploy");
  return out;
}

export type SaveResult = { ok: true; config: ProjectConfig; rollback: RollbackRecord | null } | { ok: false; errors: string[] };

// Saves config:<project>. Attestation is kept only while the target list is unchanged; a changed target needs a new tick.
export async function saveSettings(store: KvsLike, project: string | null, input: any, userId: string | null, now: Date = new Date()): Promise<SaveResult> {
  if (!project) return { ok: false, errors: ["No project in context."] };
  const v = validateConfigInput(input);
  if (!v.ok) return v;
  const prev = await readConfig(store, project);
  const sameTargets = !!prev && JSON.stringify(prev.targets) === JSON.stringify(v.config.targets);
  let att: Attestation | null = sameTargets && isAttested(prev) ? prev!.ownerAttestation : null;
  if (input?.attest === true) {
    if (!userId) return { ok: false, errors: ["Could not read your user id from context, so the attestation was not saved."] };
    att = { attested: true, userId, at: now.toISOString() };
  } else if (input?.attest === false) att = null;
  const config: ProjectConfig = { ...v.config, ownerAttestation: att, updatedAt: now.toISOString() };
  await store.set(configKey(project), config);
  let rollback = await readRollback(store, project);
  const rb = typeof input?.rollbackTarget === "string" ? input.rollbackTarget.trim() : "";
  if (rb && rb !== rollback?.target) {
    const w = await recordRollbackTarget(store, project, rb, now, userId ?? undefined);
    if (!w.ok) return { ok: false, errors: [w.error] };
    rollback = w.record;
  }
  return { ok: true, config, rollback };
}

export type RecordResult = { ok: true; project: string; key: string; record: RollbackRecord } | { ok: false; error: { code: string; message: string; project: string | null } };

// record-rollback-target: cap check first (shared hourly count), then the existing recordRollbackTarget.
export async function recordRollbackForProject(store: KvsLike, project: string | null, target: unknown, now: Date = new Date(), by?: string): Promise<RecordResult> {
  const slot = await takeRunSlot(store, project, now);
  if (!slot.ok) return { ok: false, error: slot.error };
  const w = await recordRollbackTarget(store, slot.project, typeof target === "string" ? target : "", now, by);
  if (!w.ok) return { ok: false, error: { code: "BAD_ROLLBACK_TARGET", message: w.error, project: slot.project } };
  return { ok: true, project: slot.project, key: w.key, record: w.record };
}

export type PermissionResponse = { ok: boolean; status?: number; json(): Promise<any> };
export type PermissionCheckResult =
  | { ok: true; project: string }
  | { ok: false; error: { code: "NO_PROJECT_CONTEXT" | "FORBIDDEN" | "ADMIN_CHECK_FAILED"; message: string; project: string | null } };

// SG-01: Verify caller has ADMINISTER_PROJECTS via Jira mypermissions (asUser) and fail closed on any error or non-admin.
export async function checkProjectAdmin(
  project: string | null,
  fetchPermissions: (projectKey: string) => Promise<PermissionResponse>,
): Promise<PermissionCheckResult> {
  if (!project) return { ok: false, error: { code: "NO_PROJECT_CONTEXT", message: "No project in context.", project: null } };
  let res: PermissionResponse;
  try {
    res = await fetchPermissions(project);
  } catch {
    return { ok: false, error: { code: "ADMIN_CHECK_FAILED", message: "Ship Gate could not verify project administrator permissions.", project } };
  }
  if (!res || !res.ok) {
    return { ok: false, error: { code: "ADMIN_CHECK_FAILED", message: "Ship Gate could not verify project administrator permissions.", project } };
  }
  let data: any;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: { code: "ADMIN_CHECK_FAILED", message: "Ship Gate could not verify project administrator permissions.", project } };
  }
  if (data?.permissions?.ADMINISTER_PROJECTS?.havePermission !== true) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Only a project administrator can view or change Ship Gate project settings.", project } };
  }
  return { ok: true, project };
}

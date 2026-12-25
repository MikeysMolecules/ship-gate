import Resolver from "@forge/resolver";
import api, { route } from "@forge/api";
import { kvs } from "@forge/kvs";
import { reportToAdf, summarize, ALLOWED_HOSTS, type FetchFn, type GateReport } from "./engine/gate";
import { takeRunSlot, projectOf, type KvsLike, type CapError } from "./engine/gates/cap";
import { runEngine, type EngineReport } from "./engine/index";
import { commentChecks } from "./engine/report";
import { projectFromContext, checkProjectAdmin, readConfig, readRollback, isAttested, paletteOf, enabledGates, saveSettings, recordRollbackForProject, DEMO_CONFIG, DEMO_ROLLBACK_TARGET } from "./engine/settings";

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,9}-\d{1,9}$/;
const PROP = "ship-gate-last-run";
const forgeFetch: FetchFn = (url, init) => api.fetch(url, init as any) as any;
const JSON_HEADERS = { Accept: "application/json", "Content-Type": "application/json" };

function stored(r: GateReport | EngineReport) {
  return { verdict: r.verdict, target: r.target, startedAt: r.startedAt, proofHash: r.proofHash, checks: r.checks, paletteFindings: ("paletteFindings" in r ? r.paletteFindings : r.gates.existing?.paletteFindings ?? []).slice(0, 10), ...( "warnings" in r ? { warnings: r.warnings.slice(0, 10), reasons: r.reasons.slice(0, 10) } : {}) };
}


// Order: hourly cap first (a blocked run makes no outbound probe), then the existing gates, then Gate 3.
export type AttestError = { ok: false; error: { code: "NOT_ATTESTED" | "CONFIG_UNAVAILABLE"; message: string; project: string | null } };

export async function gateAndLog(issueKey: string, url: unknown, source: string, store: KvsLike = kvs as unknown as KvsLike, fetchFn: FetchFn = forgeFetch, now: Date = new Date(), trace?: string[]): Promise<{ report: EngineReport; logged: boolean } | CapError | AttestError> {
  trace?.push("cap");
  const project = projectOf(issueKey);
  const slot = await takeRunSlot(store, project, now);
  if (!slot.ok) return slot;
  // Owner attestation from the settings page is required before any probe.
  let cfg;
  try { cfg = project ? await readConfig(store, project) : null; }
  catch { return { ok: false, error: { code: "CONFIG_UNAVAILABLE", message: "Ship Gate could not read the project settings, so it did not run.", project } }; }
  if (!isAttested(cfg)) return { ok: false, error: { code: "NOT_ATTESTED", message: "Ship Gate will not probe this target until a project admin ticks \"I own or may test this target\" on the Ship Gate project settings page. No checks were run.", project } };
  trace?.push("attested");
  const report = await runEngine(fetchFn, store, url, { project: project ?? "", privatePaths: cfg?.privatePaths ?? [], enabled: enabledGates(cfg), palette: paletteOf(cfg), now, trace });
  const c = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ body: reportToAdf(asGateReport(report), source) }) });
  const p = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${PROP}`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(stored(report)) });
  if (!c.ok || !p.ok) console.warn("ship-gate log status", c.status, p.status);
  return { report, logged: c.ok && p.ok };
}

// The Jira comment lists every check from both gates. Low severity failures already appear as their own FAIL line,
// so warnings are not repeated as a "PASS SG-WARN ... WARN ..." wrapper.
export function asGateReport(r: EngineReport): GateReport {
  const checks = commentChecks(r);
  return { target: r.target, startedAt: r.startedAt, verdict: r.verdict, checks, paletteFindings: r.gates.existing?.paletteFindings ?? [], requests: r.requests, proofHash: r.proofHash };
}

const resolver = new Resolver();
resolver.define("runGate", async (req: any) => {
  const key = req?.context?.extension?.issue?.key;
  if (typeof key !== "string" || !ISSUE_KEY_RE.test(key)) return { error: "No issue in context." };
  const g = await gateAndLog(key, req?.payload?.url, "panel");
  if ("ok" in g) return { error: g.error.message, capError: g.error };
  return { report: stored(g.report), logged: g.logged };
});
resolver.define("lastRun", async (req: any) => {
  const key = req?.context?.extension?.issue?.key;
  if (typeof key !== "string" || !ISSUE_KEY_RE.test(key)) return null;
  const r = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/properties/${PROP}`, { headers: { Accept: "application/json" } });
  return r.ok ? ((await r.json()) as any).value : null;
});
resolver.define("allowedHosts", async () => ALLOWED_HOSTS);
const fetchProjectAdminPermissions = (projectKey: string) =>
  api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS`, { headers: { Accept: "application/json" } });

// Project settings page. The project comes from the Forge context only, and caller must hold ADMINISTER_PROJECTS.
resolver.define("getSettings", async (req: any) => {
  const project = projectFromContext(req?.context);
  const authz = await checkProjectAdmin(project, fetchProjectAdminPermissions);
  if (!authz.ok) return { error: authz.error.message, authError: authz.error };
  const store = kvs as unknown as KvsLike;
  return { project: authz.project, config: await readConfig(store, authz.project), rollback: await readRollback(store, authz.project), demo: { ...DEMO_CONFIG, rollbackTarget: DEMO_ROLLBACK_TARGET } };
});
resolver.define("saveSettings", async (req: any) => {
  const project = projectFromContext(req?.context);
  const authz = await checkProjectAdmin(project, fetchProjectAdminPermissions);
  if (!authz.ok) return { ok: false, errors: [authz.error.message], error: authz.error };
  const userId = typeof req?.context?.accountId === "string" ? req.context.accountId : null;
  return saveSettings(kvs as unknown as KvsLike, authz.project, req?.payload ?? {}, userId);
});
export const handler = resolver.getDefinitions();

// Rovo action: record the rollback target for the project in context before a deploy.
export async function recordRollbackTargetAction(payload: any, context?: any) {
  const project = projectFromContext(context) ?? projectFromContext(payload?.context);
  if (!project) return { ok: false, error: { code: "NO_PROJECT_CONTEXT", message: "Ship Gate could not tell which project this is from the context, so nothing was recorded.", project: null } };
  const target = payload?.rollbackTarget ?? payload?.target;
  const by = typeof (context?.accountId ?? payload?.context?.accountId) === "string" ? (context?.accountId ?? payload?.context?.accountId) : undefined;
  const r = await recordRollbackForProject(kvs as unknown as KvsLike, project, target, new Date(), by);
  if (!r.ok) return r;
  return { ok: true, project: r.project, rollbackTarget: r.record.target, recordedAt: r.record.recordedAt, message: "Recorded rollback target " + r.record.target + " for project " + r.project + " at " + r.record.recordedAt + "." };
}

// Rovo action. The user must be able to see the issue before the app writes to it.
export async function runGateAction(payload: any) {
  const key = String(payload?.issueKey ?? payload?.context?.jira?.issueKey ?? "").trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) return "Give me a Jira issue key like SG-1.";
  const seen = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary`, { headers: { Accept: "application/json" } });
  if (!seen.ok) return "I cannot see issue " + key + " as you, so I will not gate it.";
  const g = await gateAndLog(key, payload?.targetUrl, "rovo");
  if ("ok" in g) return g;
  const { report, logged } = g;
  return summarize(asGateReport(report)) + (logged ? " Logged on " + key + "." : " Logging to " + key + " failed.");
}

// Trigger: an issue created with a summary like "gate: https://example.com/" is gated at once.
export async function onIssueCreated(event: any) {
  const key = event?.issue?.key;
  console.log("ship-gate trigger", typeof key === "string" ? key.slice(0, 20) : "no-key");
  const m = /^\s*gate:\s*(https:\/\/\S+)/i.exec(String(event?.issue?.fields?.summary ?? ""));
  if (!m || typeof key !== "string" || !ISSUE_KEY_RE.test(key)) return;
  const g = await gateAndLog(key, m[1], "trigger");
  if ("ok" in g) console.warn("ship-gate trigger blocked", g.error.code);
}

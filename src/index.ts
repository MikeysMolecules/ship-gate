import Resolver from "@forge/resolver";
import api, { route } from "@forge/api";
import { runGate, reportToAdf, summarize, ALLOWED_HOSTS, type FetchFn, type GateReport } from "./engine/gate";

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,9}-\d{1,9}$/;
const PROP = "ship-gate-last-run";
const forgeFetch: FetchFn = (url, init) => api.fetch(url, init as any) as any;
const JSON_HEADERS = { Accept: "application/json", "Content-Type": "application/json" };

function stored(r: GateReport) {
  return { verdict: r.verdict, target: r.target, startedAt: r.startedAt, proofHash: r.proofHash, checks: r.checks, paletteFindings: r.paletteFindings.slice(0, 10) };
}

async function gateAndLog(issueKey: string, url: unknown, source: string) {
  const report = await runGate(forgeFetch, url);
  const c = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ body: reportToAdf(report, source) }) });
  const p = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${PROP}`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(stored(report)) });
  if (!c.ok || !p.ok) console.warn("ship-gate log status", c.status, p.status);
  return { report, logged: c.ok && p.ok };
}

const resolver = new Resolver();
resolver.define("runGate", async (req: any) => {
  const key = req?.context?.extension?.issue?.key;
  if (typeof key !== "string" || !ISSUE_KEY_RE.test(key)) return { error: "No issue in context." };
  const { report, logged } = await gateAndLog(key, req?.payload?.url, "panel");
  return { report: stored(report), logged };
});
resolver.define("lastRun", async (req: any) => {
  const key = req?.context?.extension?.issue?.key;
  if (typeof key !== "string" || !ISSUE_KEY_RE.test(key)) return null;
  const r = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/properties/${PROP}`, { headers: { Accept: "application/json" } });
  return r.ok ? ((await r.json()) as any).value : null;
});
resolver.define("allowedHosts", async () => ALLOWED_HOSTS);
export const handler = resolver.getDefinitions();

// Rovo action. The user must be able to see the issue before the app writes to it.
export async function runGateAction(payload: any) {
  const key = String(payload?.issueKey ?? payload?.context?.jira?.issueKey ?? "").trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) return "Give me a Jira issue key like SG-1.";
  const seen = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary`, { headers: { Accept: "application/json" } });
  if (!seen.ok) return "I cannot see issue " + key + " as you, so I will not gate it.";
  const { report, logged } = await gateAndLog(key, payload?.targetUrl, "rovo");
  return summarize(report) + (logged ? " Logged on " + key + "." : " Logging to " + key + " failed.");
}

// Trigger: an issue created with a summary like "gate: https://example.com/" is gated at once.
export async function onIssueCreated(event: any) {
  const key = event?.issue?.key;
  console.log("ship-gate trigger", typeof key === "string" ? key.slice(0, 20) : "no-key");
  const m = /^\s*gate:\s*(https:\/\/\S+)/i.exec(String(event?.issue?.fields?.summary ?? ""));
  if (!m || typeof key !== "string" || !ISSUE_KEY_RE.test(key)) return;
  await gateAndLog(key, m[1], "trigger");
}

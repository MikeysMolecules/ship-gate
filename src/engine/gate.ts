// Ship Gate engine: pure logic, no Forge imports. Fetch is injected so tests can fake it.
// Step 3 split: guards live in ssrf.ts, headers in gates/probes.ts, palette in gates/tokens.ts.
// Legal compliance checks live in gates/legal.ts and run on the page this function already fetched.
// This file keeps runGate and the Jira output, and re-exports the moved names.
import { createHash } from "node:crypto";
import type { CheckResult, Finding, GateReport, FetchFn, PaletteConfig } from "./types";
import { ALLOWED_HOSTS, validateTarget, safeGet, clip, GateError } from "./ssrf";
import { headerChecks } from "./gates/probes";
import { DEMO_PALETTE, scanCss, cssFromHtml, stylesheetLinks } from "./gates/tokens";
import { legalChecks } from "./gates/legal";

export type { Severity, CheckResult, Finding, GateReport, MiniResponse, FetchFn, PaletteConfig } from "./types";
export { ALLOWED_HOSTS, validateTarget, safeGet, GateError } from "./ssrf";
export { headerChecks } from "./gates/probes";
export { DEMO_PALETTE, parseHex, parseFunc, parseColor, stripComments, scanCss, cssFromHtml, stylesheetLinks } from "./gates/tokens";
export { legalChecks, LEGAL_RULES } from "./gates/legal";

// ---------- the gate ----------
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson((v as Record<string, unknown>)[k])).join(",") + "}";
  return JSON.stringify(v);
}

export async function runGate(fetchFn: FetchFn, rawUrl: unknown, opts: { allowed?: string[]; palette?: PaletteConfig; now?: Date } = {}): Promise<GateReport> {
  const allowed = opts.allowed ?? ALLOWED_HOSTS, palette = opts.palette ?? DEMO_PALETTE;
  const startedAt = (opts.now ?? new Date()).toISOString();
  const checks: CheckResult[] = [], findings: Finding[] = [], budget = { used: 0 };
  const target = typeof rawUrl === "string" ? clip(rawUrl.trim(), 300) : "";
  const finish = (): GateReport => {
    const verdict = checks.some((c) => !c.pass && c.severity !== "low") ? "HOLD" : "SHIP";
    const paletteFindings = findings.filter((f) => !f.allowed).slice(0, 25).map((f) => f.file + ":" + f.line + ":" + f.value + " [" + f.kind + "]");
    const core = { target, startedAt, verdict, checks, paletteFindings, requests: budget.used };
    return { ...core, proofHash: createHash("sha256").update(canonicalJson(core)).digest("hex").slice(0, 16) } as GateReport;
  };
  const v = validateTarget(rawUrl, allowed);
  if (!v.ok) { checks.push({ id: "SG-URL-001", name: "Target allowed", pass: false, severity: "high", evidence: v.reason }); return finish(); }
  let page;
  try { page = await safeGet(fetchFn, v.url.toString(), budget, allowed); }
  catch (e) { checks.push({ id: "SG-HTTP-001", name: "Page returns 200", pass: false, severity: "high", evidence: e instanceof GateError ? e.message : "Request failed" }); return finish(); }
  const ct = (page.res.headers.get("content-type") || "").toLowerCase();
  checks.push({ id: "SG-HTTP-001", name: "Page returns 200", pass: page.res.status === 200, severity: "high", evidence: "HTTP " + page.res.status + " at " + clip(page.finalUrl) });
  const isHtml = ct.includes("text/html");
  checks.push({ id: "SG-HTTP-002", name: "Renders as HTML", pass: isHtml && /<(body|title)\b/i.test(page.body), severity: "high", evidence: "content-type " + clip(ct || "missing", 60) + ", " + page.body.length + " bytes" });
  checks.push(...headerChecks(page.res.headers));
  let sources = 0;
  const cssBodies: string[] = [];
  if (isHtml) {
    for (const piece of cssFromHtml(page.body)) { sources++; cssBodies.push(piece.css); findings.push(...scanCss(piece.css, "page", piece.line, palette)); }
    const host = new URL(page.finalUrl).hostname;
    for (const sheet of stylesheetLinks(page.body, page.finalUrl)) {
      try {
        const r = await safeGet(fetchFn, sheet, budget, [host]);
        if (r.res.status === 200) { sources++; cssBodies.push(r.body); findings.push(...scanCss(r.body, new URL(sheet).pathname.split("/").pop() || "sheet", 1, palette)); }
      } catch { /* a sheet we cannot read is reported by count, not fatal */ }
    }
  }
  const bad = findings.filter((f) => !f.allowed);
  checks.push({ id: "SG-PAL-001", name: "Brand palette", pass: bad.length === 0, severity: "medium", evidence: bad.length + " off palette colors in " + sources + " CSS sources" + (bad[0] ? ", first " + clip(bad[0].value, 40) + " [" + bad[0].kind + "]" : "") });
  if (isHtml) checks.push(...legalChecks(page.body, cssBodies));
  return finish();
}

// ---------- Jira output ----------
export function reportToAdf(r: GateReport, source: string) {
  const t = (text: string, strong = false) => (strong ? { type: "text", text, marks: [{ type: "strong" }] } : { type: "text", text });
  const content: unknown[] = [
    { type: "paragraph", content: [t("Ship Gate verdict: " + r.verdict, true), t(" for " + (r.target || "no target") + " (via " + source + ")")] },
    { type: "bulletList", content: r.checks.map((c) => ({ type: "listItem", content: [{ type: "paragraph", content: [t((c.pass ? "PASS " : "FAIL ") + c.id + " " + c.name, !c.pass), t(" (" + c.severity + "): " + clip(c.evidence, 160))] }] })) },
  ];
  if (r.paletteFindings.length) content.push({ type: "codeBlock", content: [t(r.paletteFindings.slice(0, 10).join("\n"))] });
  content.push({ type: "paragraph", content: [t("Run " + r.startedAt + ", " + r.requests + " requests, proof " + r.proofHash)] });
  return { type: "doc", version: 1, content };
}
export function summarize(r: GateReport): string {
  const fails = r.checks.filter((c) => !c.pass);
  return "Verdict " + r.verdict + " for " + r.target + ". " + (fails.length ? "Failed: " + fails.map((c) => c.id + " " + c.name).join(", ") + "." : "All checks passed.") + " Proof " + r.proofHash + ".";
}

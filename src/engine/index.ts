// Engine entry: runs the enabled gates and combines their verdicts. Pure logic, no Forge imports.
// Order: the existing gates (HTTP, HTML, security headers, palette, legal compliance) via runGate, then Gate 3 deploy check.
import { createHash } from "node:crypto";
import { runGate, canonicalJson } from "./gate";
import { runDeployCheck, type DeployReport } from "./gates/deploy";
import type { KvsLike } from "./gates/cap";
import { mergeChecks, isRefused } from "./report";
import type { CheckResult, FetchFn, GateReport, PaletteConfig } from "./types";

export type GateName = "existing" | "deploy";
export const ALL_GATES: GateName[] = ["existing", "deploy"];

export interface EngineOptions {
  project: string;
  enabled?: GateName[];
  privatePaths?: string[];
  allowed?: string[];
  palette?: PaletteConfig;
  now?: Date;
  randomPath?: string;
  trace?: string[];
}
export interface EngineReport {
  target: string; startedAt: string; verdict: "SHIP" | "HOLD";
  gates: { existing?: GateReport; deploy?: DeployReport };
  checks: CheckResult[]; warnings: string[]; reasons: string[]; requests: number; proofHash: string;
}

const label = (gate: string, c: CheckResult) => gate + " " + c.id + " " + c.name + ": " + c.evidence;

export async function runEngine(fetchFn: FetchFn, store: KvsLike, rawUrl: unknown, opts: EngineOptions): Promise<EngineReport> {
  const enabled = opts.enabled ?? ALL_GATES;
  const now = opts.now ?? new Date();
  const startedAt = now.toISOString();
  const gates: EngineReport["gates"] = {};
  const trace = opts.trace;
  if (enabled.includes("existing")) {
    trace?.push("gates:existing");
    gates.existing = await runGate(fetchFn, rawUrl, { allowed: opts.allowed, palette: opts.palette, now });
  }
  if (enabled.includes("deploy")) {
    trace?.push("gates:deploy");
    gates.deploy = await runDeployCheck(fetchFn, store, opts.project, rawUrl, { privatePaths: opts.privatePaths, allowed: opts.allowed, now, randomPath: opts.randomPath });
  }
  // One line per check id across both gates; a refused target shows only the refusal (plus the rollback line).
  const checks: CheckResult[] = mergeChecks(gates);
  const refused = checks.some(isRefused);
  const verdict: "SHIP" | "HOLD" = checks.length > 0 && (gates.existing?.verdict ?? "SHIP") === "SHIP" && (gates.deploy?.verdict ?? "SHIP") === "SHIP" ? "SHIP" : "HOLD";
  const reasons = refused
    ? checks.filter((c) => !c.pass && c.severity !== "low").map((c) => label(c.id === "SG-DEP-001" ? "deploy" : "existing", c))
    : [
      ...(gates.existing?.checks ?? []).filter((c) => !c.pass && c.severity !== "low").map((c) => label("existing", c)),
      ...(gates.deploy?.reasons ?? []).map((r) => "deploy " + r),
    ];
  const warnings = checks.filter((c) => !c.pass && c.severity === "low").map((c) => "WARN " + c.id + " " + c.name + ": " + c.evidence);
  const requests = (gates.existing?.requests ?? 0) + (gates.deploy?.requests ?? 0);
  const target = gates.existing?.target ?? gates.deploy?.target ?? "";
  const core = { target, startedAt, verdict, gates, checks, warnings, reasons, requests };
  return { ...core, proofHash: createHash("sha256").update(canonicalJson(core)).digest("hex").slice(0, 16) };
}

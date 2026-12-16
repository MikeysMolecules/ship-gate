// Merged report cleanup: one result line per check id across gates, and a short report when the target was refused.
// Pure logic, no Forge imports. Verdicts are computed by the gates before this runs, so this never changes a verdict.
import type { CheckResult, GateReport } from "./types";
import type { DeployReport } from "./gates/deploy";

type GateOf = "existing" | "deploy";

// Keeps the first line for each check id. A line is a duplicate only when an earlier line with the same id came from the
// other gate, so repeats inside one gate (for example one SG-DEP-004 line per private path) are kept.
// If any copy of an id failed, the kept line becomes the failing copy.
export function dedupeChecks(existing: CheckResult[] = [], deploy: CheckResult[] = []): CheckResult[] {
  const out: { c: CheckResult; gate: GateOf }[] = [];
  const add = (c: CheckResult, gate: GateOf) => {
    const dups = out.filter((o) => o.c.id === c.id && o.gate !== gate);
    if (!dups.length) { out.push({ c, gate }); return; }
    if (!c.pass) for (const d of dups) if (d.c.pass) d.c = c;
  };
  for (const c of existing) add(c, "existing");
  for (const c of deploy) add(c, "deploy");
  return out.map((o) => o.c);
}

export const isRefused = (c: CheckResult) => c.id === "SG-URL-001" && !c.pass;

// When the target is refused (SG-URL-001 fails), the merged report shows only that refusal plus the rollback line.
export function mergeChecks(gates: { existing?: GateReport; deploy?: DeployReport }): CheckResult[] {
  const merged = dedupeChecks(gates.existing?.checks, gates.deploy?.checks);
  if (!merged.some(isRefused)) return merged;
  return merged.filter((c) => c.id === "SG-URL-001" || c.id === "SG-DEP-001");
}

// Shape of the merged engine report that the Jira comment and the Rovo reply are built from.
export interface CommentSource { target: string; startedAt: string; verdict: "SHIP" | "HOLD"; checks: CheckResult[]; requests: number; proofHash: string; }

// The Jira comment and the Rovo reply list every merged check once. Low severity failures already appear as their own
// FAIL line, so warnings are not added again as a "PASS SG-WARN ... WARN ..." wrapper.
export function commentChecks(r: CommentSource): CheckResult[] {
  return [...r.checks];
}

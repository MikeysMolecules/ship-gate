// Gate 1, response security headers. Moved unchanged from gate.ts.
import type { CheckResult } from "../types.ts";
import { clip } from "../ssrf.ts";

export function headerChecks(h: { get(n: string): string | null }): CheckResult[] {
  const csp = h.get("content-security-policy") || "";
  const xfo = h.get("x-frame-options") || "";
  const has = (n: string) => (h.get(n) ? "present" : "missing");
  return [
    { id: "SG-HDR-001", name: "HSTS", pass: !!h.get("strict-transport-security"), severity: "medium", evidence: "strict-transport-security " + has("strict-transport-security") },
    { id: "SG-HDR-002", name: "Content Security Policy", pass: !!csp, severity: "medium", evidence: "content-security-policy " + has("content-security-policy") },
    { id: "SG-HDR-003", name: "nosniff", pass: (h.get("x-content-type-options") || "").toLowerCase() === "nosniff", severity: "medium", evidence: "x-content-type-options " + clip(h.get("x-content-type-options") || "missing", 40) },
    { id: "SG-HDR-004", name: "Frame protection", pass: !!xfo || /frame-ancestors/i.test(csp), severity: "medium", evidence: xfo ? "x-frame-options present" : /frame-ancestors/i.test(csp) ? "csp frame-ancestors present" : "no x-frame-options or frame-ancestors" },
    { id: "SG-HDR-005", name: "Referrer policy", pass: !!h.get("referrer-policy"), severity: "low", evidence: "referrer-policy " + has("referrer-policy") },
  ];
}

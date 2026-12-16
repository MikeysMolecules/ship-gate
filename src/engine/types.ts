// Shared engine types, moved unchanged from gate.ts.
export type Severity = "high" | "medium" | "low";
export interface CheckResult { id: string; name: string; pass: boolean; severity: Severity; evidence: string; }
export interface Finding { file: string; line: number; value: string; kind: string; allowed: boolean; }
export interface GateReport {
  target: string; startedAt: string; verdict: "SHIP" | "HOLD";
  checks: CheckResult[]; paletteFindings: string[]; requests: number; proofHash: string;
}
export interface MiniResponse { status: number; headers: { get(name: string): string | null }; text(): Promise<string>; }
export type FetchFn = (url: string, init: { method: string; redirect: "manual"; headers: Record<string, string> }) => Promise<MiniResponse>;
export interface PaletteConfig { tokens: string[]; bases: string[]; allow: string[]; }

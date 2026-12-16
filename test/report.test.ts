import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runEngine } from "../src/engine/index.ts";
import { dedupeChecks, commentChecks } from "../src/engine/report.ts";
import { reportToAdf, summarize, type FetchFn } from "../src/engine/gate.ts";
import { rollbackKey } from "../src/engine/gates/deploy.ts";
import type { KvsLike } from "../src/engine/gates/cap.ts";
import type { CheckResult } from "../src/engine/types.ts";

const RUN = new Date("2026-12-16T14:10:00Z");
const hdrs = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
const SECURE_NO_REFERRER = { "strict-transport-security": "max-age=31536000", "content-security-policy": "default-src 'self'; frame-ancestors 'none'", "x-content-type-options": "nosniff" };

// Fake site: records every URL it is asked for. No network.
function site(headers: Record<string, string> = SECURE_NO_REFERRER) {
  const seen: string[] = [];
  const f: FetchFn = async (url) => {
    seen.push(url);
    const p = new URL(url).pathname;
    if (p.includes("ship-gate-missing")) return { status: 404, headers: hdrs({}), text: async () => "" };
    if (p.endsWith(".css")) return { status: 404, headers: hdrs({}), text: async () => "" };
    return { status: 200, headers: hdrs({ "content-type": "text/html", ...headers }), text: async () => "<html><title>Ship Gate</title><body>ok</body></html>" };
  };
  return { f, seen };
}

function store(rollback = true) {
  const data = new Map<string, unknown>();
  if (rollback) data.set(rollbackKey("SG"), { target: "v1.0.0", recordedAt: "2026-12-16T13:00:00Z" });
  const s: KvsLike = { async get(k) { return data.get(k); }, async set(k, v) { data.set(k, v); } };
  return s;
}

const ids = (cs: CheckResult[]) => cs.map((c) => c.id);
const dupes = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);
const adfText = (n: unknown): string => {
  const o = n as { text?: string; content?: unknown[] };
  return (o.text ?? "") + (o.content ?? []).map(adfText).join("\n");
};
// Mirrors src/index.ts asGateReport: the comment is built from commentChecks(report).
const comment = (r: Awaited<ReturnType<typeof runEngine>>) => adfText(reportToAdf({ target: r.target, startedAt: r.startedAt, verdict: r.verdict, checks: commentChecks(r), paletteFindings: r.gates.existing?.paletteFindings ?? [], requests: r.requests, proofHash: r.proofHash }, "panel"));
const rovo = (r: Awaited<ReturnType<typeof runEngine>>) => summarize({ target: r.target, startedAt: r.startedAt, verdict: r.verdict, checks: commentChecks(r), paletteFindings: [], requests: r.requests, proofHash: r.proofHash });

test("dedupe: header checks from Gate 3 appear once in the merged report, comment and Rovo reply", async () => {
  const { f } = site();
  const r = await runEngine(f, store(), "https://github.com/MikeysMolecules/ship-gate", { project: "SG", now: RUN });
  assert.ok(r.gates.existing!.checks.some((c) => c.id === "SG-HDR-001") && r.gates.deploy!.checks.some((c) => c.id === "SG-HDR-001"), "both gates still run header checks");
  for (const id of ["SG-HDR-001", "SG-HDR-002", "SG-HDR-003", "SG-HDR-004", "SG-HDR-005"]) assert.equal(ids(r.checks).filter((x) => x === id).length, 1, id);
  assert.deepEqual(dupes(ids(r.checks)), []);
  const c = comment(r);
  assert.equal((c.match(/SG-HDR-005/g) ?? []).length, 1, c);
});

test("dedupe: Rovo failed list names each id once", async () => {
  const { f } = site({ "content-security-policy": "frame-ancestors 'none'" }); // missing HSTS and nosniff, medium, so HOLD
  const r = await runEngine(f, store(), "https://example.com/", { project: "SG", now: RUN });
  assert.equal(r.verdict, "HOLD");
  const s = rovo(r);
  const failedList = /Failed: (.*)\. Proof/.exec(s)?.[1] ?? "";
  const named = failedList.split(", ").map((x) => x.split(" ")[0]);
  assert.ok(named.includes("SG-HDR-001") && named.includes("SG-HDR-003"), s);
  assert.deepEqual(dupes(named), [], s);
});

test("dedupe: keeps the first line, but a failing copy wins", () => {
  const mk = (id: string, pass: boolean, evidence = ""): CheckResult => ({ id, name: id, pass, severity: "medium", evidence });
  const out = dedupeChecks([mk("A", true, "first"), mk("B", false, "first")], [mk("A", false, "later"), mk("B", true, "later"), mk("C", true)]);
  assert.deepEqual(out.map((c) => c.id + ":" + c.pass + ":" + c.evidence), ["A:false:later", "B:false:first", "C:true:"]);
});

test("dedupe: repeats inside one gate are kept (one SG-DEP-004 per private path)", async () => {
  const { f } = site();
  const r = await runEngine(f, store(), "https://example.com/", { project: "SG", privatePaths: ["/admin", "/account"], now: RUN });
  assert.equal(ids(r.checks).filter((x) => x === "SG-DEP-004").length, 2);
});

test("warnings: the comment shows the failing header once and never PASS SG-WARN ... WARN", async () => {
  const { f } = site();
  const r = await runEngine(f, store(), "https://github.com/MikeysMolecules/ship-gate", { project: "SG", now: RUN });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^WARN SG-HDR-005/);
  const c = comment(r);
  assert.doesNotMatch(c, /SG-WARN/);
  assert.doesNotMatch(c, /PASS[^\n]*WARN/);
  assert.match(c, /FAIL SG-HDR-005 Referrer policy/);
  assert.equal((c.match(/SG-HDR-005/g) ?? []).length, 1, c);
  assert.doesNotMatch(rovo(r), /SG-WARN/);
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /id: "SG-WARN"/, "src/index.ts must not add the SG-WARN wrapper");
  assert.match(src, /commentChecks\(r\)/);
});

test("refusal: a host off the allowlist shows only SG-URL-001 and the rollback line, and nothing is fetched", async () => {
  const { f, seen } = site();
  const r = await runEngine(f, store(), "https://evil.test/", { project: "SG", privatePaths: ["/admin"], now: RUN });
  assert.equal(r.verdict, "HOLD");
  assert.deepEqual(seen, [], "no request may go to a refused host");
  assert.equal(r.requests, 0);
  assert.deepEqual(ids(r.checks), ["SG-URL-001", "SG-DEP-001"]);
  assert.ok(r.checks.every((c) => !c.id.startsWith("SG-HDR-")));
  assert.equal(r.reasons.filter((x) => x.includes("SG-URL-001")).length, 1, JSON.stringify(r.reasons));
  const c = comment(r);
  assert.equal((c.match(/SG-URL-001/g) ?? []).length, 1, c);
  assert.doesNotMatch(c, /SG-HDR-/);
});

test("refusal: http, IP and credential targets are refused with no request", async () => {
  for (const t of ["http://example.com/", "https://169.254.169.254/", "https://user:pw@example.com/", "https://localhost/"]) {
    const { f, seen } = site();
    const r = await runEngine(f, store(false), t, { project: "SG", now: RUN });
    assert.equal(r.verdict, "HOLD", t);
    assert.deepEqual(seen, [], t);
    assert.ok(r.checks.some((c) => c.id === "SG-URL-001" && !c.pass), t);
    assert.ok(!r.checks.some((c) => c.id.startsWith("SG-HDR-")), t);
    assert.deepEqual(dupes(ids(r.checks)), [], t);
  }
});

test("refusal: an allowlisted host that redirects off the allowlist is not followed to the refused host", async () => {
  const seen: string[] = [];
  const f: FetchFn = async (url) => { seen.push(url); return { status: 302, headers: hdrs({ location: "https://evil.test/" }), text: async () => "" }; };
  const r = await runEngine(f, store(), "https://example.com/", { project: "SG", now: RUN });
  assert.equal(r.verdict, "HOLD");
  assert.ok(seen.length > 0);
  assert.ok(seen.every((u) => new URL(u).hostname === "example.com"), JSON.stringify(seen));
});

test("verdicts unchanged: github repo ships with the referrer warning, example.com without rollback record holds", async () => {
  const a = await runEngine(site().f, store(), "https://github.com/MikeysMolecules/ship-gate", { project: "SG", now: RUN });
  assert.equal(a.verdict, "SHIP", JSON.stringify(a.reasons));
  const b = await runEngine(site().f, store(false), "https://example.com/", { project: "SG", now: RUN });
  assert.equal(b.verdict, "HOLD");
  assert.ok(b.reasons.some((x) => x.includes("SG-DEP-001")));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runEngine } from "../src/engine/index.ts";
import { commentChecks } from "../src/engine/report.ts";
import { reportToAdf, summarize, type FetchFn } from "../src/engine/gate.ts";
import { rollbackKey } from "../src/engine/gates/deploy.ts";
import type { KvsLike } from "../src/engine/gates/cap.ts";

const palette = { tokens: ["#000000"], bases: [], allow: [] };
const html = "<!doctype html><html><head><title>Example Domain</title><style>html{background:#eee}</style></head><body><p>Example</p></body></html>";

// Fake fetch that serves the live hosts as seen on SG-2: github with HSTS, example.com without it. No network.
function fakeSite() {
  const seen: string[] = [];
  const f: FetchFn = async (url) => {
    seen.push(url);
    const u = new URL(url);
    const reply = (status: number, h: Record<string, string>, body = "") => ({ status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, text: async () => body });
    if (u.pathname.includes("ship-gate-missing")) return reply(404, {});
    if (u.hostname === "github.com") return reply(200, { "content-type": "text/html; charset=utf-8", "strict-transport-security": "max-age=31536000", "content-security-policy": "default-src 'none'", "x-content-type-options": "nosniff", "x-frame-options": "deny", "referrer-policy": "no-referrer" }, "<html><head><title>ship-gate</title></head><body>ok</body></html>");
    return reply(200, { "content-type": "text/html; charset=utf-8" }, html);
  };
  return { f, seen };
}

function store(): KvsLike {
  const data = new Map<string, unknown>([[rollbackKey("SG"), { target: "v1.2.3", recordedAt: "2026-12-16T16:39:28.977Z" }]]);
  return { async get(k) { return data.get(k); }, async set(k, v) { data.set(k, v); } };
}

const adfText = (n: unknown): string => {
  const o = n as { text?: string; content?: unknown[] };
  return (o.text ?? "") + (o.content ?? []).map(adfText).join("\n");
};
const comment = (r: Awaited<ReturnType<typeof runEngine>>) => adfText(reportToAdf({ target: r.target, startedAt: r.startedAt, verdict: r.verdict, checks: commentChecks(r), paletteFindings: r.gates.existing?.paletteFindings ?? [], requests: r.requests, proofHash: r.proofHash }, "panel"));

test("stale: a refused run does not leak SG-URL-001 into the next allowed run in the same process", async () => {
  const { f, seen } = fakeSite();
  const s = store();
  const refused = await runEngine(f, s, "https://example.org/", { project: "SG", palette, privatePaths: [], now: new Date("2026-12-16T16:53:33.510Z") });
  assert.equal(refused.verdict, "HOLD");
  assert.ok(refused.checks.some((c) => c.id === "SG-URL-001" && !c.pass));
  assert.deepEqual(seen, []);
  const next = await runEngine(f, s, "https://example.com", { project: "SG", palette, privatePaths: [], now: new Date("2026-12-16T17:01:02.352Z") });
  assert.equal(next.target, "https://example.com");
  assert.ok(!next.checks.some((c) => c.id === "SG-URL-001"), JSON.stringify(next.checks));
  assert.ok(!next.gates.existing!.checks.some((c) => c.id === "SG-URL-001"));
  assert.ok(!next.gates.deploy!.checks.some((c) => c.id === "SG-URL-001"));
  assert.ok(!next.reasons.some((x) => x.includes("SG-URL-001")));
  assert.doesNotMatch(comment(next), /SG-URL-001|example\.org/);
  // Same inputs in a fresh sequence give the same proof, so nothing from the refused run entered the hashed report.
  const fresh = await runEngine(fakeSite().f, store(), "https://example.com", { project: "SG", palette, privatePaths: [], now: new Date("2026-12-16T17:01:02.352Z"), randomPath: next.gates.deploy!.checks.find((c) => c.id === "SG-DEP-003")!.evidence.split(" at https://example.com")[1].split(" ")[0] });
  assert.equal(fresh.proofHash, next.proofHash);
  // And the refused report object was not mutated by the later run.
  assert.deepEqual(refused.checks.map((c) => c.id), ["SG-URL-001", "SG-DEP-001"]);
});

test("stale: github with custom token #000000 and no private paths still SHIPs after a refused run", async () => {
  const { f } = fakeSite();
  const s = store();
  await runEngine(f, s, "https://example.org/", { project: "SG", palette, privatePaths: [] });
  const r = await runEngine(f, s, "https://github.com/MikeysMolecules/ship-gate", { project: "SG", palette, privatePaths: [] });
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.reasons));
  assert.ok(!r.checks.some((c) => c.id === "SG-URL-001"));
  assert.match(summarize({ target: r.target, startedAt: r.startedAt, verdict: r.verdict, checks: commentChecks(r), paletteFindings: [], requests: r.requests, proofHash: r.proofHash }), /^Verdict SHIP/);
  // Refused again, then github again: still SHIP.
  await runEngine(f, s, "https://example.org/", { project: "SG", palette, privatePaths: [] });
  const again = await runEngine(f, s, "https://github.com/MikeysMolecules/ship-gate", { project: "SG", palette, privatePaths: [] });
  assert.equal(again.verdict, "SHIP", JSON.stringify(again.reasons));
});

test("stale: engine and report modules hold no mutable state between runs", () => {
  for (const file of ["../src/engine/index.ts", "../src/engine/report.ts", "../src/engine/gate.ts", "../src/engine/gates/deploy.ts", "../src/engine/gates/legal.ts", "../src/index.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(src, /^(export )?(let|var) /m, file + " has module level mutable state");
  }
});

test("stale: the panel clears the previous run before rendering a new one and keys lines per run", () => {
  const src = readFileSync(new URL("../src/frontend/index.tsx", import.meta.url), "utf8");
  const clear = src.indexOf("setRun(null);");
  const show = src.indexOf("setRun(next);");
  assert.ok(clear >= 0 && show > clear, "panel must unmount the previous result before showing the new run");
  assert.match(src.slice(clear, show), /await new Promise/);
  assert.match(src, /<Stack space="space\.050" key=\{run\.startedAt \+ ":" \+ run\.proofHash\}>/);
  assert.doesNotMatch(src, /<Text key=\{c\.id\}>/);
});

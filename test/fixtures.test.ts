import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runEngine } from "../src/engine/index.ts";
import { rollbackKey, recordRollbackTarget, type RollbackRecord } from "../src/engine/gates/deploy.ts";
import type { KvsLike } from "../src/engine/gates/cap.ts";
import type { FetchFn } from "../src/engine/gate.ts";

const RUN = new Date("2026-12-16T14:10:00Z");
const RND = "/ship-gate-missing-fixture";

type Site = { headers: Record<string, string>; missingStatus: number; privatePaths: Record<string, number> };
type Cfg = { project: string; target: string; privatePaths: string[]; rollback: RollbackRecord | null };

function load(name: string) {
  const dir = new URL("./fixtures/" + name + "/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  return { html: read("index.html"), css: read("a.css"), site: JSON.parse(read("site.json")) as Site, cfg: JSON.parse(read("config.json")) as Cfg };
}

// Fake fetch: serves one fixture's static files. No network.
function serve(fx: ReturnType<typeof load>) {
  const seen: string[] = [];
  const f: FetchFn = async (url, init) => {
    seen.push(init.method + " " + url);
    const p = new URL(url).pathname;
    const reply = (status: number, h: Record<string, string>, body = "") => ({ status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, text: async () => body });
    if (p === "/") return reply(200, fx.site.headers, fx.html);
    if (p === "/a.css") return reply(200, { "content-type": "text/css" }, fx.css);
    if (p in fx.site.privatePaths) return reply(fx.site.privatePaths[p], { "content-type": "text/html" }, "");
    return reply(fx.site.missingStatus, { "content-type": "text/html" }, fx.site.missingStatus === 200 ? fx.html : "not found");
  };
  return { f, seen };
}

function store(seed: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(seed));
  const s: KvsLike = {
    async get(k) { return data.has(k) ? structuredClone(data.get(k)) : undefined; },
    async set(k, v) { data.set(k, structuredClone(v)); },
  };
  return { s, data };
}

async function runFixture(name: string) {
  const fx = load(name);
  const { s } = store();
  if (fx.cfg.rollback) await s.set(rollbackKey(fx.cfg.project), fx.cfg.rollback);
  const { f, seen } = serve(fx);
  const trace: string[] = [];
  const r = await runEngine(f, s, fx.cfg.target, { project: fx.cfg.project, privatePaths: fx.cfg.privatePaths, now: RUN, randomPath: RND, trace });
  return { r, seen, trace, fx };
}

test("fixture good: SHIPs every gate end to end through engine/index.ts", async () => {
  const { r, seen, trace } = await runFixture("good");
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.reasons));
  assert.equal(r.gates.existing?.verdict, "SHIP");
  assert.equal(r.gates.deploy?.verdict, "SHIP");
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(trace, ["gates:existing", "gates:deploy"]);
  assert.ok(seen.every((x) => x.startsWith("GET ")));
});

test("fixture bad-color: off palette color holds", async () => {
  const { r } = await runFixture("bad-color");
  assert.equal(r.verdict, "HOLD");
  assert.equal(r.gates.existing?.verdict, "HOLD");
  assert.ok(r.reasons.some((x) => x.includes("SG-PAL-001")), JSON.stringify(r.reasons));
});

test("fixture bad-soft-404: missing path returning 200 holds", async () => {
  const { r } = await runFixture("bad-soft-404");
  assert.equal(r.verdict, "HOLD");
  assert.equal(r.gates.existing?.verdict, "SHIP");
  assert.equal(r.gates.deploy?.verdict, "HOLD");
  assert.ok(r.reasons.some((x) => x.includes("SG-DEP-003") && x.includes("soft 404")), JSON.stringify(r.reasons));
});

test("fixture bad-private-open: private path returning 200 holds", async () => {
  const { r } = await runFixture("bad-private-open");
  assert.equal(r.verdict, "HOLD");
  assert.ok(r.reasons.some((x) => x.includes("SG-DEP-004")), JSON.stringify(r.reasons));
});

test("fixture bad-no-rollback: no rollback target holds", async () => {
  const { r } = await runFixture("bad-no-rollback");
  assert.equal(r.verdict, "HOLD");
  assert.ok(r.reasons.some((x) => x.includes("SG-DEP-001") && x.includes("No rollback target")), JSON.stringify(r.reasons));
});

test("fixture warn-referrer: missing low severity header is a warning and ships", async () => {
  const { r } = await runFixture("warn-referrer");
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.reasons));
  assert.equal(r.warnings.length, 1); // SG-HDR-005 once, even though both gates check it
  assert.match(r.warnings[0], /SG-HDR-005/);
});

test("recordRollbackTarget before the run lets the good fixture ship", async () => {
  const fx = load("good");
  const { s } = store();
  const w = await recordRollbackTarget(s, "SG", "v1.2.3", new Date("2026-12-16T13:00:00Z"));
  assert.equal(w.ok, true);
  const r = await runEngine(serve(fx).f, s, fx.cfg.target, { project: "SG", privatePaths: ["/admin"], now: RUN, randomPath: RND });
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.reasons));
});

test("fixture bad-legal: each legal compliance check holds", async () => {
  const { r } = await runFixture("bad-legal");
  assert.equal(r.verdict, "HOLD");
  assert.equal(r.gates.existing?.verdict, "HOLD");
  assert.equal(r.gates.deploy?.verdict, "SHIP");
  for (const id of ["SG-LEG-001", "SG-LEG-002", "SG-LEG-003", "SG-LEG-004", "SG-LEG-005", "SG-LEG-006"]) {
    assert.ok(r.reasons.some((x) => x.includes(id)), id + " " + JSON.stringify(r.reasons));
  }
});

test("fixture README names every fixture folder", () => {
  const readme = readFileSync(new URL("./fixtures/README.md", import.meta.url), "utf8");
  for (const n of ["good", "bad-color", "bad-soft-404", "bad-private-open", "bad-no-rollback", "warn-referrer", "bad-legal"]) assert.ok(readme.includes(n + "/"), n);
});

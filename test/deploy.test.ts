import { test } from "node:test";
import assert from "node:assert/strict";
import { runDeployCheck, recordRollbackTarget, rollbackKey } from "../src/engine/gates/deploy.ts";
import type { KvsLike } from "../src/engine/gates/cap.ts";
import type { FetchFn } from "../src/engine/gate.ts";

function mockKvs(seed: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(seed));
  const store: KvsLike = {
    async get(k) { return data.has(k) ? structuredClone(data.get(k)) : undefined; },
    async set(k, v) { data.set(k, structuredClone(v)); },
  };
  return { store, data };
}

const hdrs = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
const SEC = { "strict-transport-security": "max-age=1", "content-security-policy": "frame-ancestors 'none'", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const RUN = new Date("2026-12-16T14:10:00Z");
const BEFORE = "2026-12-16T13:00:00.000Z";
const RND = "/ship-gate-missing-fixed";

type Site = { home?: number; homeHeaders?: Record<string, string>; missing?: number; priv?: Record<string, number>; redirectMissingTo?: string };
function site(s: Site = {}) {
  const seen: string[] = [];
  const f: FetchFn = async (url, init) => {
    seen.push(init.method + " " + url);
    const u = new URL(url);
    const reply = (status: number, h: Record<string, string> = {}) => ({ status, headers: hdrs(h), text: async () => "<html><title>x</title></html>" });
    if (u.pathname === "/") return reply(s.home ?? 200, { "content-type": "text/html", ...(s.homeHeaders ?? SEC) });
    if (u.pathname === RND) return s.redirectMissingTo ? reply(302, { location: s.redirectMissingTo }) : reply(s.missing ?? 404);
    if (s.priv && u.pathname in s.priv) return reply(s.priv[u.pathname]);
    return reply(404);
  };
  return { f, seen };
}
const withRollback = (recordedAt = BEFORE) => mockKvs({ [rollbackKey("SG")]: { target: "v1.2.3", recordedAt } }).store;
const cfg = { privatePaths: ["/admin", "/account"], now: RUN, randomPath: RND };
const failed = (r: { checks: { id: string; pass: boolean }[] }) => r.checks.filter((c) => !c.pass).map((c) => c.id);

test("recordRollbackTarget writes rollback:<project> with the recorded time", async () => {
  const { store, data } = mockKvs();
  const r = await recordRollbackTarget(store, "sg", "v1.2.3", new Date(BEFORE));
  assert.equal(r.ok, true);
  assert.deepEqual(data.get("rollback:SG"), { target: "v1.2.3", recordedAt: BEFORE });
  assert.equal((await recordRollbackTarget(store, "bad key", "v1")).ok, false);
  assert.equal((await recordRollbackTarget(store, "SG", "  ")).ok, false);
});

test("good site ships", async () => {
  const { f, seen } = site({ priv: { "/admin": 401, "/account": 403 } });
  const r = await runDeployCheck(f, withRollback(), "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.reasons));
  assert.deepEqual(r.reasons, []);
  assert.equal(r.requests, 4);
  assert.ok(seen.every((s) => s.startsWith("GET ")));
  for (const id of ["SG-DEP-001", "SG-DEP-002", "SG-DEP-003", "SG-DEP-004", "SG-HDR-001"]) assert.ok(r.checks.some((c) => c.id === id), id);
});

test("no rollback target holds", async () => {
  const { f } = site({ priv: { "/admin": 401, "/account": 403 } });
  const r = await runDeployCheck(f, mockKvs().store, "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "HOLD");
  assert.deepEqual(failed(r), ["SG-DEP-001"]);
  assert.match(r.reasons[0], /No rollback target/);
});

test("rollback target recorded after the run start holds, and one recorded at the same moment holds", async () => {
  const { f } = site({ priv: { "/admin": 401, "/account": 403 } });
  const newer = await runDeployCheck(f, withRollback("2026-12-16T14:10:01.000Z"), "SG", "https://example.com/", cfg);
  assert.equal(newer.verdict, "HOLD");
  assert.deepEqual(failed(newer), ["SG-DEP-001"]);
  assert.match(newer.reasons[0], /not before the run start/);
  const same = await runDeployCheck(f, withRollback(RUN.toISOString()), "SG", "https://example.com/", cfg);
  assert.equal(same.verdict, "HOLD");
});

test("another project's rollback target does not count", async () => {
  const { f } = site({ priv: { "/admin": 401, "/account": 403 } });
  const store = mockKvs({ [rollbackKey("OPS")]: { target: "v1", recordedAt: BEFORE } }).store;
  const r = await runDeployCheck(f, store, "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "HOLD");
  assert.deepEqual(failed(r), ["SG-DEP-001"]);
});

test("soft 404 holds", async () => {
  const { f } = site({ missing: 200, priv: { "/admin": 401, "/account": 403 } });
  const r = await runDeployCheck(f, withRollback(), "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "HOLD");
  assert.deepEqual(failed(r), ["SG-DEP-003"]);
  assert.match(r.reasons[0], /soft 404/);
});

test("private path returning 200 holds", async () => {
  const { f } = site({ priv: { "/admin": 200, "/account": 403 } });
  const r = await runDeployCheck(f, withRollback(), "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "HOLD");
  assert.deepEqual(failed(r), ["SG-DEP-004"]);
  assert.match(r.reasons[0], /open to anonymous/);
});

test("private path returning 404 or 302 holds (only 401 or 403 pass)", async () => {
  for (const st of [404, 302]) {
    const { f } = site({ priv: { "/admin": st, "/account": 401 } });
    const r = await runDeployCheck(f, withRollback(), "SG", "https://example.com/", cfg);
    assert.equal(r.verdict, "HOLD", String(st));
  }
});

test("home page not 200 holds", async () => {
  const { f } = site({ home: 503, priv: { "/admin": 401, "/account": 403 } });
  const r = await runDeployCheck(f, withRollback(), "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "HOLD");
  assert.ok(failed(r).includes("SG-DEP-002"));
});

test("missing low severity header on the deploy warns but ships (PM rule, step 3)", async () => {
  const { "referrer-policy": _r, ...noRef } = SEC;
  const { f } = site({ homeHeaders: noRef, priv: { "/admin": 401, "/account": 403 } });
  const r = await runDeployCheck(f, withRollback(), "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "SHIP");
  assert.deepEqual(failed(r), ["SG-HDR-005"]);
  assert.equal(r.reasons.length, 0);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^WARN SG-HDR-005/);
});

test("missing medium severity header on the deploy still holds", async () => {
  const { "strict-transport-security": _h, ...noHsts } = SEC;
  const { f } = site({ homeHeaders: noHsts, priv: { "/admin": 401, "/account": 403 } });
  const r = await runDeployCheck(f, withRollback(), "SG", "https://example.com/", cfg);
  assert.equal(r.verdict, "HOLD");
  assert.deepEqual(failed(r), ["SG-HDR-001"]);
});

test("target off the allowlist holds and makes no requests", async () => {
  const { f, seen } = site();
  const r = await runDeployCheck(f, withRollback(), "SG", "https://evil.test/", cfg);
  assert.equal(r.verdict, "HOLD");
  assert.equal(seen.length, 0);
});

test("probes go through the SSRF guard: redirect to an IP is refused, private path on another origin is not fetched", async () => {
  const a = site({ redirectMissingTo: "https://169.254.169.254/", priv: { "/admin": 401, "/account": 403 } });
  const r1 = await runDeployCheck(a.f, withRollback(), "SG", "https://example.com/", cfg);
  assert.equal(r1.verdict, "HOLD");
  assert.ok(failed(r1).includes("SG-DEP-003"));
  assert.ok(!a.seen.some((s) => s.includes("169.254")));
  const b = site({ priv: { "/admin": 401, "/account": 403 } });
  const r2 = await runDeployCheck(b.f, withRollback(), "SG", "https://example.com/", { ...cfg, privatePaths: ["https://www.example.com/admin"] });
  assert.equal(r2.verdict, "HOLD");
  assert.ok(!b.seen.some((s) => s.includes("www.example.com")));
});

test("a random path is generated when none is given", async () => {
  const { f, seen } = site({ priv: { "/admin": 401, "/account": 403 } });
  await runDeployCheck(f, withRollback(), "SG", "https://example.com/", { privatePaths: cfg.privatePaths, now: RUN });
  assert.ok(seen.some((s) => /\/ship-gate-missing-[0-9a-f]{16}$/.test(s)));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { takeRunSlot, projectOf, hourBucket, capKey, DEFAULT_HOURLY_CAP, type KvsLike } from "../src/engine/gates/cap.ts";
import { runGate, type FetchFn } from "../src/engine/gate.ts";

// In-memory KVS mock. Supports keyPolicy FAIL_IF_EXISTS like @forge/kvs.
function mockKvs(seed: Record<string, unknown> = {}, opts: { fail?: boolean } = {}) {
  const data = new Map<string, unknown>(Object.entries(seed));
  const calls = { get: 0, set: 0 };
  const store: KvsLike = {
    async get(k) { calls.get++; if (opts.fail) throw new Error("kvs down"); return data.has(k) ? structuredClone(data.get(k)) : undefined; },
    async set(k, v, o) {
      calls.set++; if (opts.fail) throw new Error("kvs down");
      if (o?.keyPolicy === "FAIL_IF_EXISTS" && data.has(k)) { const e: any = new Error("Key already exists"); e.code = "CONFLICT"; throw e; }
      data.set(k, structuredClone(v));
    },
  };
  return { store, data, calls };
}

const H1 = new Date("2026-12-16T14:10:00Z");
const H1_END = new Date("2026-12-16T14:59:59Z");
const H2 = new Date("2026-12-16T15:00:00Z");

test("project and bucket come from the issue key and the UTC hour", () => {
  assert.equal(projectOf("sg-12"), "SG");
  assert.equal(projectOf("ABC_1-9"), "ABC_1");
  assert.equal(projectOf("nope"), null);
  assert.equal(hourBucket(H1), "2026-12-16T14");
  assert.equal(capKey("SG", hourBucket(H1)), "cap:SG:2026-12-16T14");
  assert.equal(DEFAULT_HOURLY_CAP, 20);
});

test("under the cap: runs are allowed and counted", async () => {
  const { store, data } = mockKvs();
  const r1 = await takeRunSlot(store, "SG", H1);
  assert.equal(r1.ok, true);
  assert.equal(r1.ok && r1.used, 1);
  const r2 = await takeRunSlot(store, "SG", H1);
  assert.equal(r2.ok && r2.used, 2);
  assert.equal(r2.ok && r2.remaining, 18);
  assert.equal(data.get("cap:SG:2026-12-16T14"), 2);
});

test("at the cap: run N is allowed, run N+1 in the same hour is blocked with a clear error and no count change", async () => {
  const { store, data } = mockKvs();
  for (let i = 1; i <= 20; i++) assert.equal((await takeRunSlot(store, "SG", H1)).ok, true, "run " + i);
  const blocked = await takeRunSlot(store, "SG", H1_END);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.error.code, "HOURLY_CAP_EXCEEDED");
    assert.equal(blocked.error.cap, 20);
    assert.equal(blocked.error.used, 20);
    assert.equal(blocked.error.resetsAt, "2026-12-16T15:00:00.000Z");
    assert.match(blocked.error.message, /No checks were run/);
  }
  assert.equal(data.get("cap:SG:2026-12-16T14"), 20);
  assert.equal("report" in blocked, false);
});

test("over the cap: stays blocked, including a counter already past the cap", async () => {
  const { store } = mockKvs({ "cap:SG:2026-12-16T14": 25 });
  for (let i = 0; i < 3; i++) {
    const r = await takeRunSlot(store, "SG", H1);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.error.code, "HOURLY_CAP_EXCEEDED");
  }
});

test("window rollover: the next hour is allowed again", async () => {
  const { store, data } = mockKvs();
  for (let i = 1; i <= 20; i++) await takeRunSlot(store, "SG", H1);
  assert.equal((await takeRunSlot(store, "SG", H1_END)).ok, false);
  const next = await takeRunSlot(store, "SG", H2);
  assert.equal(next.ok, true);
  assert.equal(next.ok && next.used, 1);
  assert.equal(data.get("cap:SG:2026-12-16T15"), 1);
  assert.equal(data.get("cap:SG:2026-12-16T14"), 20);
});

test("two projects don't share a count", async () => {
  const { store, data } = mockKvs();
  for (let i = 1; i <= 20; i++) await takeRunSlot(store, "SG", H1);
  assert.equal((await takeRunSlot(store, "SG", H1)).ok, false);
  const other = await takeRunSlot(store, "OPS", H1);
  assert.equal(other.ok, true);
  assert.equal(other.ok && other.used, 1);
  assert.equal(data.get("cap:OPS:2026-12-16T14"), 1);
  assert.equal(data.get("cap:SG:2026-12-16T14"), 20);
});

test("project config overrides the default cap", async () => {
  const { store } = mockKvs({ "config:SG": { hourlyRunCap: 2 }, "config:BAD": { hourlyRunCap: "lots" } });
  assert.equal((await takeRunSlot(store, "SG", H1)).ok, true);
  assert.equal((await takeRunSlot(store, "SG", H1)).ok, true);
  assert.equal((await takeRunSlot(store, "SG", H1)).ok, false);
  for (let i = 1; i <= 20; i++) assert.equal((await takeRunSlot(store, "BAD", H1)).ok, true);
  assert.equal((await takeRunSlot(store, "BAD", H1)).ok, false);
  const zero = mockKvs({ "config:Z": { hourlyRunCap: 0 } });
  assert.equal((await takeRunSlot(zero.store, "Z", H1)).ok, false);
});

test("store failure fails closed", async () => {
  const { store } = mockKvs({}, { fail: true });
  const r = await takeRunSlot(store, "SG", H1);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error.code, "CAP_STORE_UNAVAILABLE");
});

test("bad project fails closed", async () => {
  const { store, calls } = mockKvs();
  const r = await takeRunSlot(store, null, H1);
  assert.equal(!r.ok && r.error.code, "BAD_PROJECT");
  assert.equal(calls.get + calls.set, 0);
});

test("first run race: FAIL_IF_EXISTS conflict does not lose a count", async () => {
  const { store, data } = mockKvs();
  const realSet = store.set;
  let raced = false;
  store.set = async (k, v, o) => {
    if (!raced && o?.keyPolicy === "FAIL_IF_EXISTS") { raced = true; data.set(k, 1); } // another run lands first
    return realSet(k, v, o);
  };
  const r = await takeRunSlot(store, "SG", H1);
  assert.equal(r.ok && r.used, 2);
  assert.equal(data.get("cap:SG:2026-12-16T14"), 2);
});

// Blocked runs make no outbound probes: same order as src/index.ts gateAndLog (cap first, then runGate).
test("a blocked run makes no outbound requests", async () => {
  const { store } = mockKvs({ "cap:SG:2026-12-16T14": 20 });
  let fetches = 0;
  const fetchFn: FetchFn = async () => { fetches++; return { status: 200, headers: { get: () => null }, text: async () => "<html></html>" }; };
  const slot = await takeRunSlot(store, projectOf("SG-1"), H1);
  let report: unknown = null;
  if (slot.ok) report = await runGate(fetchFn, "https://example.com/");
  assert.equal(slot.ok, false);
  assert.equal(fetches, 0);
  assert.equal(report, null);
  const ok = mockKvs();
  const slot2 = await takeRunSlot(ok.store, projectOf("SG-1"), H1);
  if (slot2.ok) report = await runGate(fetchFn, "https://example.com/");
  assert.equal(slot2.ok, true);
  assert.ok(fetches > 0);
  assert.ok(report);
});

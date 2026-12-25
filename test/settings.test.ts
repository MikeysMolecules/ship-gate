import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { projectFromContext, checkProjectAdmin, validateConfigInput, saveSettings, readConfig, recordRollbackForProject, isAttested, paletteOf, enabledGates, DEMO_CONFIG, DEMO_ROLLBACK_TARGET } from "../src/engine/settings.ts";
import { configKey } from "../src/engine/gates/cap.ts";
import { rollbackKey } from "../src/engine/gates/deploy.ts";
import type { KvsLike } from "../src/engine/gates/cap.ts";
import { runEngine } from "../src/engine/index.ts";
import type { FetchFn } from "../src/engine/gate.ts";

function mockKvs(seed: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(seed));
  const store: KvsLike = {
    async get(k) { return data.has(k) ? structuredClone(data.get(k)) : undefined; },
    async set(k, v) { data.set(k, structuredClone(v)); },
  };
  return { store, data };
}
const T0 = new Date("2026-12-16T13:00:00Z");
const RUN = new Date("2026-12-16T14:10:00Z");

test("project comes from context: settings page project, jira project key, or context issue key", () => {
  assert.equal(projectFromContext({ extension: { project: { key: "sg" } } }), "SG");
  assert.equal(projectFromContext({ jira: { projectKey: "OPS" } }), "OPS");
  assert.equal(projectFromContext({ extension: { issue: { key: "ABC-12" } } }), "ABC");
  assert.equal(projectFromContext({}), null);
  assert.equal(projectFromContext({ extension: { project: { key: "bad key!" } } }), null);
});

test("record-rollback-target uses the context project and ignores an input project", async () => {
  const { store, data } = mockKvs();
  // Same choice as src/index.ts recordRollbackTargetAction: context only, inputs only supply the target.
  const payload = { rollbackTarget: "v1.2.3", projectKey: "EVIL", project: "EVIL" };
  const project = projectFromContext({ extension: { project: { key: "SG" } } }) ?? projectFromContext(payload);
  const r = await recordRollbackForProject(store, project, payload.rollbackTarget, T0, "user-1");
  assert.equal(r.ok, true);
  assert.deepEqual(data.get("rollback:SG"), { target: "v1.2.3", recordedAt: T0.toISOString(), by: "user-1" });
  assert.equal(data.has("rollback:EVIL"), false);
  assert.equal(data.get("cap:SG:2026-12-16T13"), 1);
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export async function recordRollbackTargetAction("));
  assert.match(body, /projectFromContext\(context\) \?\? projectFromContext\(payload\?\.context\)/);
  assert.doesNotMatch(body, /payload\?\.(projectKey|project)\b/);
});

test("record-rollback-target goes through the hourly cap and refuses an empty target", async () => {
  const { store, data } = mockKvs({ "cap:SG:2026-12-16T13": 20 });
  const r = await recordRollbackForProject(store, "SG", "v2", T0);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error.code, "HOURLY_CAP_EXCEEDED");
  assert.equal(data.has("rollback:SG"), false);
  const ok = mockKvs();
  const e = await recordRollbackForProject(ok.store, "SG", "  ", T0);
  assert.equal(!e.ok && e.error.code, "BAD_ROLLBACK_TARGET");
});

test("settings save and read round trip config:<project>, and the rollback field writes rollback:<project>", async () => {
  const { store, data } = mockKvs();
  const input = { targets: ["https://example.com/", "https://www.example.com/"], privatePaths: ["/admin", "/account"], hourlyRunCap: "5", gates: { existing: true, deploy: false }, tokenPreset: "custom", tokens: "#0B1630, #f08c2e", freshnessHours: "6", attest: true, rollbackTarget: "v1.2.3" };
  const r = await saveSettings(store, "SG", input, "admin-1", T0);
  assert.equal(r.ok, true, JSON.stringify(r));
  const c = data.get(configKey("SG")) as any;
  assert.deepEqual(c.targets, ["https://example.com/", "https://www.example.com/"]);
  assert.deepEqual(c.privatePaths, ["/admin", "/account"]);
  assert.equal(c.hourlyRunCap, 5);
  assert.deepEqual(c.gates, { existing: true, deploy: false });
  assert.deepEqual(c.tokens, ["#0b1630", "#f08c2e"]);
  assert.equal(c.freshnessHours, 6);
  assert.deepEqual(c.ownerAttestation, { attested: true, userId: "admin-1", at: T0.toISOString() });
  assert.deepEqual(data.get(rollbackKey("SG")), { target: "v1.2.3", recordedAt: T0.toISOString(), by: "admin-1" });
  const back = await readConfig(store, "SG");
  assert.deepEqual(back?.targets, c.targets);
  assert.equal(isAttested(back), true);
  assert.deepEqual(enabledGates(back), ["existing"]);
  assert.deepEqual(paletteOf(back).tokens, ["#0b1630", "#f08c2e"]);
});

test("save rejects http, IP, private host and off allowlist targets, and bad private paths", async () => {
  for (const t of ["http://example.com/", "https://1.2.3.4/", "https://localhost/", "https://intranet.internal/", "https://evil.test/", "https://example.com:8443/"]) {
    const { store, data } = mockKvs();
    const r = await saveSettings(store, "SG", { targets: [t] }, "admin-1", T0);
    assert.equal(r.ok, false, t);
    assert.equal(data.size, 0, t);
  }
  const bad = validateConfigInput({ targets: ["https://example.com/"], privatePaths: ["https://other.test/admin"] });
  assert.equal(bad.ok, false);
  const none = validateConfigInput({ targets: ["https://example.com/"], gates: { existing: false, deploy: false } });
  assert.equal(none.ok, false);
});

test("attestation is kept when targets stay the same, cleared when targets change, and can be unticked", async () => {
  const { store } = mockKvs();
  await saveSettings(store, "SG", { targets: ["https://example.com/"], attest: true }, "admin-1", T0);
  await saveSettings(store, "SG", { targets: ["https://example.com/"], hourlyRunCap: 7 }, "admin-1", RUN);
  assert.equal(isAttested(await readConfig(store, "SG")), true);
  await saveSettings(store, "SG", { targets: ["https://www.example.com/"] }, "admin-1", RUN);
  assert.equal(isAttested(await readConfig(store, "SG")), false);
  await saveSettings(store, "SG", { targets: ["https://www.example.com/"], attest: true }, "admin-1", RUN);
  await saveSettings(store, "SG", { targets: ["https://www.example.com/"], attest: false }, "admin-1", RUN);
  assert.equal(isAttested(await readConfig(store, "SG")), false);
  const noUser = await saveSettings(store, "SG", { targets: ["https://www.example.com/"], attest: true }, null, RUN);
  assert.equal(noUser.ok, false);
});

test("run-gate refuses without attestation: gateAndLog checks attestation after the cap and before the engine", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const b = src.slice(src.indexOf("export async function gateAndLog("), src.indexOf("// The Jira comment"));
  const cap = b.indexOf("await takeRunSlot(");
  const att = b.indexOf("if (!isAttested(cfg))");
  const engine = b.indexOf("await runEngine(");
  assert.ok(cap >= 0 && att > cap && engine > att, JSON.stringify({ cap, att, engine }));
  assert.match(b, /code: "NOT_ATTESTED"/);
  assert.equal(isAttested(null), false);
  assert.equal(isAttested({ ...DEMO_CONFIG }), false);
  assert.equal(isAttested({ ...DEMO_CONFIG, ownerAttestation: { attested: true, userId: "u", at: T0.toISOString() } }), true);
});

// Fixture server, same as test/fixtures.test.ts
function loadGood() {
  const dir = new URL("./fixtures/good/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  return { html: read("index.html"), css: read("a.css"), site: JSON.parse(read("site.json")), cfg: JSON.parse(read("config.json")) };
}
function serve(fx: ReturnType<typeof loadGood>, seen: string[]): FetchFn {
  return async (url, init) => {
    seen.push(init.method + " " + url);
    const p = new URL(url).pathname;
    const reply = (status: number, h: Record<string, string>, body = "") => ({ status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, text: async () => body });
    if (p === "/") return reply(200, fx.site.headers, fx.html);
    if (p === "/a.css") return reply(200, { "content-type": "text/css" }, fx.css);
    if (p in fx.site.privatePaths) return reply(fx.site.privatePaths[p], {}, "");
    return reply(fx.site.missingStatus, {}, "not found");
  };
}

test("demo config plus a recorded rollback target SHIPs the good fixture end to end", async () => {
  const fx = loadGood();
  assert.deepEqual(DEMO_CONFIG.targets, [fx.cfg.target]);
  assert.deepEqual(DEMO_CONFIG.privatePaths, fx.cfg.privatePaths);
  assert.equal(DEMO_ROLLBACK_TARGET, fx.cfg.rollback.target);
  const { store } = mockKvs();
  // Settings page: load demo config, tick attestation, save with the rollback target.
  const saved = await saveSettings(store, "SG", { ...DEMO_CONFIG, attest: true, rollbackTarget: DEMO_ROLLBACK_TARGET }, "admin-1", T0);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const cfg = await readConfig(store, "SG");
  assert.equal(isAttested(cfg), true);
  const seen: string[] = [];
  const r = await runEngine(serve(fx, seen), store, cfg!.targets[0], { project: "SG", privatePaths: cfg!.privatePaths, enabled: enabledGates(cfg), palette: paletteOf(cfg), now: RUN, randomPath: "/ship-gate-missing-fixture" });
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.reasons));
  assert.equal(r.gates.deploy?.verdict, "SHIP");
});

test("demo config saved without attestation is not attested", async () => {
  const { store } = mockKvs();
  await saveSettings(store, "SG", { ...DEMO_CONFIG, attest: false }, "admin-1", T0);
  assert.equal(isAttested(await readConfig(store, "SG")), false);
});

test("manifest adds only the settings page, the new action, its function and resource; permissions unchanged", () => {
  const m = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8");
  assert.match(m, /jira:projectSettingsPage:\n    - key: ship-gate-settings/);
  assert.match(m, /- key: record-rollback-target\n      name: Record rollback target\n      function: recordRollbackTarget\n      actionVerb: CREATE/);
  assert.match(m, /- key: recordRollbackTarget\n      handler: index.recordRollbackTargetAction/);
  assert.match(m, /- key: settings\n    path: src\/frontend\/settings.tsx/);
  const perms = m.slice(m.indexOf("permissions:"));
  assert.equal(perms, "permissions:\n  scopes:\n    - read:jira-work\n    - write:jira-work\n    - storage:app\n  external:\n    fetch:\n      backend:\n        - address: https://example.com\n        - address: https://www.example.com\n        - address: https://www.atlassian.com\n        - address: https://github.com\n        - address: https://intergalacticunlimited.com\n        - address: https://www.intergalacticunlimited.com\n");
  assert.doesNotMatch(m, /^license:/m);
});

test("SG-01: checkProjectAdmin allows ADMINISTER_PROJECTS=true and denies non-admins", async () => {
  let seenProject = "";
  const allow = await checkProjectAdmin("SG", async (p) => {
    seenProject = p;
    return { ok: true, status: 200, async json() { return { permissions: { ADMINISTER_PROJECTS: { havePermission: true } } }; } };
  });
  assert.deepEqual(allow, { ok: true, project: "SG" });
  assert.equal(seenProject, "SG");

  const deny = await checkProjectAdmin("SG", async () => ({
    ok: true, status: 200, async json() { return { permissions: { ADMINISTER_PROJECTS: { havePermission: false } } }; },
  }));
  assert.equal(deny.ok, false);
  assert.equal(!deny.ok && deny.error.code, "FORBIDDEN");
});

test("SG-01: checkProjectAdmin fails closed on missing project, non-2xx, network error, or malformed response", async () => {
  const noProj = await checkProjectAdmin(null, async () => { throw new Error("should not call"); });
  assert.equal(noProj.ok, false);
  assert.equal(!noProj.ok && noProj.error.code, "NO_PROJECT_CONTEXT");

  const non2xx = await checkProjectAdmin("SG", async () => ({ ok: false, status: 403, async json() { return {}; } }));
  assert.equal(non2xx.ok, false);
  assert.equal(!non2xx.ok && non2xx.error.code, "ADMIN_CHECK_FAILED");

  const thrown = await checkProjectAdmin("SG", async () => { throw new Error("network down"); });
  assert.equal(thrown.ok, false);
  assert.equal(!thrown.ok && thrown.error.code, "ADMIN_CHECK_FAILED");

  const badJson = await checkProjectAdmin("SG", async () => ({ ok: true, status: 200, async json() { throw new Error("bad json"); } }));
  assert.equal(badJson.ok, false);
  assert.equal(!badJson.ok && badJson.error.code, "ADMIN_CHECK_FAILED");

  const missingField = await checkProjectAdmin("SG", async () => ({ ok: true, status: 200, async json() { return { permissions: {} }; } }));
  assert.equal(missingField.ok, false);
  assert.equal(!missingField.ok && missingField.error.code, "FORBIDDEN");
});

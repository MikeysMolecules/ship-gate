import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runEngine } from "../src/engine/index.ts";
import type { KvsLike } from "../src/engine/gates/cap.ts";
import type { FetchFn } from "../src/engine/gate.ts";

// src/index.ts imports Forge packages without file extensions, which Node's test runner cannot load,
// and @forge/resolver does not construct outside Forge. So the entry points are traced from the source,
// and the shared gateAndLog order (cap, then existing gates, then Gate 3) is traced at runtime in engine/index.ts.
const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
function body(startMarker: string): string {
  const i = src.indexOf(startMarker);
  assert.ok(i >= 0, "missing " + startMarker);
  const rest = src.slice(i + startMarker.length);
  const j = rest.search(/\n(const resolver|resolver\.define|export |\/\/ )/);
  return j >= 0 ? rest.slice(0, j) : rest;
}

test("trace: gateAndLog checks the hourly cap first and returns before any gate when blocked, then runs the engine", () => {
  const b = body("export async function gateAndLog(");
  const cap = b.indexOf("await takeRunSlot(");
  const blocked = b.indexOf("if (!slot.ok) return slot;");
  const engine = b.indexOf("await runEngine(");
  assert.ok(cap >= 0 && blocked > cap && engine > blocked, JSON.stringify({ cap, blocked, engine }));
  assert.equal(b.indexOf("runGate("), -1, "gateAndLog should not bypass the engine");
  assert.ok(b.indexOf('trace?.push("cap")') < cap);
});

test("trace: engine runs the existing gates, then Gate 3", async () => {
  const trace: string[] = [];
  const store: KvsLike = { async get() { return undefined; }, async set() {} };
  const f: FetchFn = async () => ({ status: 404, headers: { get: () => null }, text: async () => "" });
  await runEngine(f, store, "https://example.com/", { project: "SG", trace });
  assert.deepEqual(trace, ["gates:existing", "gates:deploy"]);
});

for (const [name, marker] of [["panel", 'resolver.define("runGate", async (req: any) => {'], ["Rovo action", "export async function runGateAction("], ["trigger", "export async function onIssueCreated("]] as const) {
  test("trace: " + name + " entry point calls gateAndLog (cap, then gates including Gate 3)", () => {
    const b = body(marker);
    assert.ok(b.includes("await gateAndLog("), name + " does not call gateAndLog");
    assert.equal(b.includes("runGate(") || b.includes("runEngine(") || b.includes("runDeployCheck("), false, name + " calls a gate directly");
  });
}

test("manifest permissions and egress unchanged since step 2", async () => {
  const m = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8");
  const scopes = m.slice(m.indexOf("scopes:"), m.indexOf("external:")).match(/- [\w:-]+/g);
  assert.deepEqual(scopes, ["- read:jira-work", "- write:jira-work", "- storage:app"]);
  const hosts = m.slice(m.indexOf("backend:")).match(/https:\/\/\S+/g);
  assert.deepEqual(hosts, ["https://example.com", "https://www.example.com", "https://www.atlassian.com", "https://github.com", "https://intergalacticunlimited.com", "https://www.intergalacticunlimited.com"]);
});

test("SG-01 trace: getSettings and saveSettings check ADMINISTER_PROJECTS via api.asUser() mypermissions before KVS access", () => {
  assert.match(src, /api\.asUser\(\)\.requestJira\(route`\/rest\/api\/3\/mypermissions\?projectKey=\$\{projectKey\}&permissions=ADMINISTER_PROJECTS`/);
  const getB = body('resolver.define("getSettings", async (req: any) => {');
  const getAuth = getB.indexOf("await checkProjectAdmin(project, fetchProjectAdminPermissions)");
  const getRead = getB.indexOf("await readConfig(");
  assert.ok(getAuth >= 0 && getRead > getAuth, "getSettings must checkProjectAdmin before reading config");
  assert.ok(getB.includes("if (!authz.ok) return"), "getSettings must fail closed on !authz.ok");

  const saveB = body('resolver.define("saveSettings", async (req: any) => {');
  const saveAuth = saveB.indexOf("await checkProjectAdmin(project, fetchProjectAdminPermissions)");
  const saveCall = saveB.indexOf("return saveSettings(");
  assert.ok(saveAuth >= 0 && saveCall > saveAuth, "saveSettings must checkProjectAdmin before saving settings");
  assert.ok(saveB.includes("if (!authz.ok) return"), "saveSettings must fail closed on !authz.ok");
});

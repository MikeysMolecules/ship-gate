import { test } from "node:test";
import assert from "node:assert/strict";
import { validateTarget, scanCss, runGate, type FetchFn } from "../src/engine/gate.ts";

const P = { tokens: ["#0b1630", "#f08c2e"], bases: ["#0b1630"], allow: ["#123456"] };
const hdrs = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });

test("target validation", () => {
  for (const u of ["http://example.com", "https://1.2.3.4/", "https://localhost/", "https://example.com:8443/", "https://a:b@example.com/", "https://evil.test/"]) assert.equal(validateTarget(u).ok, false, u);
  assert.equal(validateTarget("https://example.com/x#frag").ok, true);
});

test("palette rules", () => {
  const css = "/* #ff0000 */\na{color:#0b1630}\nb{color:rgba(11,22,48,.5)}\nc{background:rgba(11,22,48,.5)}\nd{color:white}\ne{color:#123456}\nf{font-family: Navy}\ng{color:#abc}";
  const k = scanCss(css, "t.css", 1, P).map((f) => f.line + ":" + f.kind + ":" + f.allowed);
  assert.deepEqual(k, ["3:tint of token:false", "4:blended base color:false", "5:pure white or black outside an icon:false", "6:off palette:true", "8:off palette:false"]);
});

const site = (headers: Record<string, string>, html: string, css = ""): FetchFn => async (url) => {
  if (url.endsWith(".css")) return { status: 200, headers: hdrs({ "content-type": "text/css" }), text: async () => css };
  if (url === "https://example.com/") return { status: 301, headers: hdrs({ location: "https://www.example.com/" }), text: async () => "" };
  return { status: 200, headers: hdrs({ "content-type": "text/html", ...headers }), text: async () => html };
};
const good = { "strict-transport-security": "max-age=1", "content-security-policy": "frame-ancestors 'none'", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

test("good site ships", async () => {
  const r = await runGate(site(good, "<html><title>x</title><link rel=stylesheet href=/a.css></html>", "a{color:#f08c2e}"), "https://example.com/", { palette: P });
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.checks));
  assert.equal(r.requests, 3);
});

test("bad site holds", async () => {
  const r = await runGate(site({}, "<html><body style='color:#ff00ff'></body></html>"), "https://www.example.com/", { palette: P });
  assert.equal(r.verdict, "HOLD");
  assert.ok(r.paletteFindings[0].includes("#ff00ff"));
});

test("redirect off allowlist is refused", async () => {
  const f: FetchFn = async () => ({ status: 302, headers: hdrs({ location: "https://169.254.169.254/" }), text: async () => "" });
  const r = await runGate(f, "https://example.com/");
  assert.equal(r.verdict, "HOLD");
  assert.match(r.checks[0].evidence, /IP address/);
});

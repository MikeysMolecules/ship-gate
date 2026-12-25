import { test } from "node:test";
import assert from "node:assert/strict";
import { legalChecks, LEGAL_RULES, runGate, type FetchFn } from "../src/engine/gate.ts";
import { runEngine } from "../src/engine/index.ts";
import { rollbackKey } from "../src/engine/gates/deploy.ts";
import type { KvsLike } from "../src/engine/gates/cap.ts";
import type { CheckResult } from "../src/engine/types.ts";

const byId = (html: string, id: string, css: string[] = []) => {
  const c = legalChecks(html, css).find((x) => x.id === id);
  assert.ok(c, id);
  return c;
};
const ids = () => LEGAL_RULES.map((r) => r.id);

const B2B = "<html><head><title>Staff console</title></head><body><p>Internal tool for employees.</p></body></html>";
const hdrs = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
const SECURE = { "strict-transport-security": "max-age=1", "content-security-policy": "frame-ancestors 'none'", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const P = { tokens: ["#0b1630", "#f08c2e", "#f5f7fb"], bases: ["#0b1630"], allow: [] as string[] };

test("legal rule registry lists the six checks in order", () => {
  assert.deepEqual(ids(), ["SG-LEG-001", "SG-LEG-002", "SG-LEG-003", "SG-LEG-004", "SG-LEG-005", "SG-LEG-006"]);
  assert.deepEqual(legalChecks(B2B).map((c) => c.id), ids());
});

test("age gate: B2B page with no signup passes and says N/A", () => {
  const c = byId(B2B, "SG-LEG-001");
  assert.equal(c.pass, true);
  assert.match(c.evidence, /N\/A for B2B internal tools/);
  assert.match(c.evidence, /no consumer signup/);
});

test("age gate: account signup without an age check fails", () => {
  const html = `<form action="/register"><input type="email" name="email"><input type="password" name="password"><button>Create account</button></form>`;
  const c = byId(html, "SG-LEG-001");
  assert.equal(c.pass, false);
  assert.equal(c.severity, "high");
  assert.match(c.evidence, /no age check or 13\+\/18\+/);
  assert.match(c.evidence, /date of birth/);
});

test("age gate: sign-up form with a password and no attestation fails", () => {
  const html = `<form id="signup"><input type="password" name="password"><button>Sign up</button></form>`;
  assert.equal(byId(html, "SG-LEG-001").pass, false);
});

test("age gate: date of birth field passes", () => {
  const html = `<form action="/register"><input type="password"><label>Date of birth <input type="date" name="dob"></label><button>Create account</button></form>`;
  const dotted = `<form action="/register"><input type="password"><label>D.O.B. <input name="birth"></label><button>Create account</button></form>`;
  assert.equal(byId(html, "SG-LEG-001").pass, true);
  assert.equal(byId(dotted, "SG-LEG-001").pass, true);
});

test("age gate: 18+ attestation above the form passes", () => {
  const html = `<p>I confirm I am 18 or older</p><form action="/create-account"><input type="password" name="password"><button>Create account</button></form>`;
  assert.equal(byId(html, "SG-LEG-001").pass, true);
});

test("age gate: 13+ checkbox inside the form passes", () => {
  const html = `<form action="/register"><input type="password"><label><input type="checkbox" name="age"> I am at least 13 years of age</label><button>Register</button></form>`;
  assert.equal(byId(html, "SG-LEG-001").pass, true);
});

test("age gate: login form is not a signup", () => {
  const html = `<form action="/login"><input type="email"><input type="password"><button>Sign in</button></form>`;
  const c = byId(html, "SG-LEG-001");
  assert.equal(c.pass, true);
  assert.match(c.evidence, /N\/A for B2B internal tools/);
});

test("age gate: newsletter email box is not account registration", () => {
  const html = `<form action="/newsletter"><input type="email" name="email"><button>Sign up</button></form>`;
  assert.equal(byId(html, "SG-LEG-001").pass, true);
});

test("age gate: a commented-out signup form does not fail", () => {
  const html = `<!-- <form action="/register"><input type="password"><button>Create account</button></form> -->`;
  assert.equal(byId(html, "SG-LEG-001").pass, true);
});

test("fonts: stylesheet link to fonts.googleapis.com fails and recommends self-hosting", () => {
  const html = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">`;
  const c = byId(html, "SG-LEG-002");
  assert.equal(c.pass, false);
  assert.equal(c.severity, "medium");
  assert.match(c.evidence, /fonts\.googleapis\.com/);
  assert.match(c.evidence, /WOFF2/);
  assert.match(c.evidence, /@fontsource/);
  assert.match(c.evidence, /system font stack/);
});

test("fonts: gstatic url() in CSS fails", () => {
  const css = `@font-face{font-family:Inter;src:url("https://fonts.gstatic.com/s/inter.woff2")}`;
  const c = byId("<html><title>x</title><body>Hi</body></html>", "SG-LEG-002", [css]);
  assert.equal(c.pass, false);
  assert.match(c.evidence, /fonts\.gstatic\.com/);
});

test("fonts: system font stack and local WOFF2 pass", () => {
  const html = `<style>body{font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial,sans-serif}</style>`;
  const css = `@font-face{font-family:Inter;src:url("/fonts/inter.woff2")}`;
  assert.equal(byId(html, "SG-LEG-002", [css]).pass, true);
});

test("fonts: a prose link to the Google Fonts site is not a runtime request", () => {
  const html = `<a href="https://fonts.googleapis.com/css2?family=Inter">font docs</a><p>We do not call fonts.gstatic.com from CSS.</p>`;
  assert.equal(byId(html, "SG-LEG-002").pass, true);
});

test("fonts: commented link and commented import pass", () => {
  const html = `<!-- <link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Inter"> --><style>/* @import url("https://fonts.googleapis.com/css?family=Inter"); */body{font-family:system-ui,sans-serif}</style>`;
  assert.equal(byId(html, "SG-LEG-002").pass, true);
});

test("tracking: each listed vendor loaded bare fails", () => {
  const samples = [
    `<script src="https://static.hotjar.com/c/hotjar.js"></script>`,
    `<script src="https://edge.fullstory.com/s/fs.js"></script>`,
    `<script>posthog.init("phc_x", { session_recording: true })</script>`,
    `<script src="https://www.clarity.ms/tag/abc"></script>`,
    `<script>LogRocket.init("app/id")</script>`,
    `<script src="https://connect.facebook.net/en_US/fbevents.js"></script><script>fbq('init', '1');</script>`,
    `<img src="https://www.facebook.com/tr?id=1&ev=PageView">`,
    `<script>captureKeystrokes(document)</script>`,
  ];
  for (const html of samples) {
    const c = byId(html, "SG-LEG-003");
    assert.equal(c.pass, false, html);
    assert.match(c.evidence, /without an explicit consent gate/, html);
    assert.match(c.evidence, /CIPA/, html);
  }
});

test("tracking: type=text/plain and an if(consent) gate pass", () => {
  const plain = `<script type="text/plain" data-consent="analytics" src="https://static.hotjar.com/c/hotjar.js"></script>`;
  const conditional = `<script>if (hasConsent("analytics")) { LogRocket.init("app/id"); }</script>`;
  assert.equal(byId(plain, "SG-LEG-003").pass, true);
  assert.match(byId(plain, "SG-LEG-003").evidence, /consent gate/);
  assert.equal(byId(conditional, "SG-LEG-003").pass, true);
});

test("tracking: a CMP on the page does not excuse a bare Hotjar script", () => {
  const html = `<script src="https://cdn.cookielaw.org/scripttemplates/otSDKStub.js"></script><script src="https://static.hotjar.com/c/hotjar.js"></script>`;
  assert.equal(byId(html, "SG-LEG-003").pass, false);
});

test("tracking: PostHog without session replay, and an ordinary keydown handler, pass", () => {
  const analytics = `<script>posthog.init("phc_x", { api_host: "https://us.i.posthog.com" })</script>`;
  const keys = `<script>input.addEventListener("keydown", onSearch)</script>`;
  assert.equal(byId(analytics, "SG-LEG-003").pass, true);
  assert.equal(byId(keys, "SG-LEG-003").pass, true);
  assert.match(byId(B2B, "SG-LEG-003").evidence, /No session replay/);
});

test("CAN-SPAM: launch email missing unsubscribe and postal address fails", () => {
  const html = `<p>You're receiving this email because you joined the launch list.</p>`;
  const c = byId(html, "SG-LEG-004");
  assert.equal(c.pass, false);
  assert.match(c.evidence, /unsubscribe link/);
  assert.match(c.evidence, /physical postal address/);
  assert.match(c.evidence, /CAN-SPAM/);
});

test("CAN-SPAM: missing only the postal address fails", () => {
  const html = `<p>You are receiving this email because you subscribed.</p><a href="/unsubscribe">Unsubscribe</a>`;
  const c = byId(html, "SG-LEG-004");
  assert.equal(c.pass, false);
  assert.match(c.evidence, /physical postal address/);
  assert.doesNotMatch(c.evidence, /missing an unsubscribe link/);
});

test("CAN-SPAM: missing only the unsubscribe link fails", () => {
  const html = `<p>This email was sent to you by the launch team.</p><p>100 Market Street, San Francisco</p>`;
  const c = byId(html, "SG-LEG-004");
  assert.equal(c.pass, false);
  assert.match(c.evidence, /unsubscribe link/);
  assert.doesNotMatch(c.evidence, /physical postal address/);
});

test("CAN-SPAM: unsubscribe link and street address pass", () => {
  const html = `<p>You're receiving this newsletter.</p><a href="https://example.com/unsubscribe">Unsubscribe</a><p>PO Box 12, Austin, TX</p>`;
  assert.equal(byId(html, "SG-LEG-004").pass, true);
});

test("CAN-SPAM: a newsletter sender in script fails until both are present", () => {
  const bad = `<script>sendEmail({ subject: "June newsletter", html: "Hello" })</script>`;
  const good = `<script>sendEmail({ subject: "June newsletter", html: '<a href="{{unsubscribe_url}}">Unsubscribe</a> Physical address: 1 Infinite Loop' })</script>`;
  assert.equal(byId(bad, "SG-LEG-004").pass, false);
  assert.equal(byId(good, "SG-LEG-004").pass, true);
});

test("CAN-SPAM: a subscribe form is not an email template", () => {
  const html = `<form><h2>Newsletter</h2><input type="email"><button>Subscribe</button></form>`;
  assert.equal(byId(html, "SG-LEG-004").pass, true);
});

test("ARL: Stripe subscribe button without renewal terms fails", () => {
  const html = `<form><script src="https://js.stripe.com/v3/"></script><p>Pro subscription</p><button>Subscribe</button></form>`;
  const c = byId(html, "SG-LEG-005");
  assert.equal(c.pass, false);
  assert.match(c.evidence, /renewal price/);
  assert.match(c.evidence, /billing cadence/);
  assert.match(c.evidence, /cancellation terms/);
  assert.match(c.evidence, /California ARL/);
});

test("ARL: terms in the footer, outside the payment form, still fail", () => {
  const html = `<form><script src="https://js.stripe.com/v3/"></script><p>Pro subscription</p><button>Subscribe</button></form><footer><p>Renews at $12 per month. Cancel anytime.</p></footer>`;
  assert.equal(byId(html, "SG-LEG-005").pass, false);
});

test("ARL: price, cadence, and cancellation next to the button pass", () => {
  const html = `<form><script src="https://js.stripe.com/v3/"></script><p>Pro subscription renews at $12 per month. Cancel anytime before renewal.</p><button>Subscribe</button></form>`;
  assert.equal(byId(html, "SG-LEG-005").pass, true);
});

test("ARL: a Cancel button alone is not a cancellation term", () => {
  const html = `<form><script src="https://js.stripe.com/v3/"></script><p>Subscription renews at $12 per month.</p><button>Subscribe</button><button>Cancel</button></form>`;
  const c = byId(html, "SG-LEG-005");
  assert.equal(c.pass, false);
  assert.match(c.evidence, /cancellation terms/);
  assert.doesNotMatch(c.evidence, /renewal price/);
  assert.doesNotMatch(c.evidence, /billing cadence/);
});

test("ARL: one-time Stripe payment passes", () => {
  const html = `<form><script src="https://js.stripe.com/v3/"></script><p>One-time purchase $20.</p><button>Pay now</button></form>`;
  const c = byId(html, "SG-LEG-005");
  assert.equal(c.pass, true);
  assert.match(c.evidence, /No Stripe or recurring/);
});

test("ARL: recurring checkout without Stripe still needs the three terms", () => {
  const html = `<form><p>Pro subscription</p><p>$12 per month</p><button>Checkout</button></form>`;
  const c = byId(html, "SG-LEG-005");
  assert.equal(c.pass, false);
  assert.match(c.evidence, /cancellation terms/);
  assert.doesNotMatch(c.evidence, /renewal price|billing cadence/);
});

test("DMCA: public file upload with no policy fails", () => {
  const html = `<form action="/upload" enctype="multipart/form-data"><input type="file" name="clip"><button>Upload</button></form>`;
  const c = byId(html, "SG-LEG-006");
  assert.equal(c.pass, false);
  assert.match(c.evidence, /DMCA agent, takedown contact, or copyright policy/);
});

test("DMCA: upload route link with no policy fails", () => {
  assert.equal(byId(`<a href="/ugc">Share a clip</a>`, "SG-LEG-006").pass, false);
});

test("DMCA: upload form plus a designated agent passes", () => {
  const html = `<form action="/uploads"><input type="file" name="clip"></form><footer><a href="/dmca">DMCA designated agent</a> dmca@example.com</footer>`;
  assert.equal(byId(html, "SG-LEG-006").pass, true);
});

test("DMCA: a copyright footer alone is not an agent, and a page with no upload passes", () => {
  assert.equal(byId(`<form action="/upload"><input type="file"></form><p>Copyright 2026 Example</p>`, "SG-LEG-006").pass, false);
  const c = byId(B2B, "SG-LEG-006");
  assert.equal(c.pass, true);
  assert.match(c.evidence, /No public user-upload/);
});

test("clean internal page: every legal check passes", () => {
  const checks = legalChecks(`<html><title>Console</title><body style="color:#0b1630"><p>Staff only.</p></body></html>`);
  assert.deepEqual(checks.map((c) => c.id + ":" + c.pass), ids().map((id) => id + ":true"));
});

function page(html: string, css = "body{color:#0b1630}"): { f: FetchFn; seen: string[] } {
  const seen: string[] = [];
  const f: FetchFn = async (url) => {
    seen.push(url);
    const path = new URL(url).pathname;
    if (path.includes("ship-gate-missing")) return { status: 404, headers: hdrs({}), text: async () => "not found" };
    if (path.endsWith(".css")) return { status: 200, headers: hdrs({ "content-type": "text/css" }), text: async () => css };
    return { status: 200, headers: hdrs({ "content-type": "text/html", ...SECURE }), text: async () => html };
  };
  return { f, seen };
}

test("runGate: a clean page ships with all six legal checks passing and no extra requests", async () => {
  const html = `<html><title>Console</title><link rel="stylesheet" href="/a.css"><body style="color:#0b1630">Staff only.</body></html>`;
  const { f, seen } = page(html);
  const r = await runGate(f, "https://www.example.com/", { palette: P });
  assert.equal(r.verdict, "SHIP", JSON.stringify(r.checks));
  for (const id of ids()) assert.equal(r.checks.find((c) => c.id === id)?.pass, true, id);
  assert.ok(seen.every((u) => !u.includes("fonts.google") && !u.includes("hotjar") && !u.includes("stripe")));
});

test("runGate: Google Fonts imported by a same-origin stylesheet holds, and that host is not fetched", async () => {
  const html = `<html><title>x</title><link rel="stylesheet" href="/a.css"><body style="color:#0b1630">Hi</body></html>`;
  const css = `@import url("https://fonts.googleapis.com/css2?family=Inter&display=swap");\nbody{color:#0b1630}`;
  const { f, seen } = page(html, css);
  const r = await runGate(f, "https://www.example.com/", { palette: P });
  assert.equal(r.verdict, "HOLD");
  const font = r.checks.find((c) => c.id === "SG-LEG-002");
  assert.equal(font?.pass, false);
  assert.match(font?.evidence ?? "", /fonts\.googleapis\.com/);
  for (const id of ids().filter((x) => x !== "SG-LEG-002")) assert.equal(r.checks.find((c) => c.id === id)?.pass, true, id);
  assert.ok(seen.every((u) => !/fonts\.google/.test(u)));
});

test("runEngine: a page that trips every legal check holds with one reason per check", async () => {
  const html = `<html><title>Launch</title><body style="color:#0b1630">
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
    <script src="https://static.hotjar.com/c/hotjar.js"></script>
    <form action="/register"><input type="password"><button>Create account</button></form>
    <form><script src="https://js.stripe.com/v3/"></script><p>Pro subscription</p><button>Subscribe</button></form>
    <form action="/upload"><input type="file" name="clip"></form>
    <p>You're receiving this email because you joined the launch list.</p>
  </body></html>`;
  const { f } = page(html, "body{color:#0b1630}");
  const store: KvsLike = { async get(k) { return k === rollbackKey("SG") ? { target: "v1", recordedAt: "2026-12-16T13:00:00Z" } : undefined; }, async set() {} };
  const r = await runEngine(f, store, "https://www.example.com/", { project: "SG", privatePaths: [], now: new Date("2026-12-16T14:10:00Z"), randomPath: "/ship-gate-missing-legal", palette: P });
  assert.equal(r.verdict, "HOLD");
  const failed = r.checks.filter((c: CheckResult) => !c.pass && c.id.startsWith("SG-LEG-")).map((c) => c.id);
  assert.deepEqual(failed, ids());
  for (const id of ids()) assert.ok(r.reasons.some((x) => x.includes(id)), id + " " + JSON.stringify(r.reasons));
  assert.ok(r.reasons.filter((x) => x.includes("SG-LEG-")).every((x) => x.startsWith("existing ")));
});

// Ship Gate engine: pure logic, no Forge imports. Fetch is injected so tests can fake it.
import { createHash } from "node:crypto";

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

// Must match permissions.external.fetch.backend in manifest.yml.
export const ALLOWED_HOSTS = [
  "example.com", "www.example.com", "www.atlassian.com", "github.com",
  "intergalacticunlimited.com", "www.intergalacticunlimited.com",
];
export const DEMO_PALETTE: PaletteConfig = {
  tokens: ["#0b1630", "#070d1c", "#f08c2e", "#ffb15a", "#d4741c", "#f5f7fb", "#c9d3e2", "#93a1b8", "#0d7e6c"],
  bases: ["#0b1630", "#070d1c"],
  allow: [],
};
const UA = "ShipGate/1.0 (+https://github.com/MikeysMolecules/ship-gate)";
const MAX_REQUESTS = 12, MAX_HOPS = 3, TIMEOUT_MS = 8000, MAX_BODY = 1_000_000, MAX_SHEETS = 8;

export class GateError extends Error {}

// ---------- outbound safety ----------
export function validateTarget(raw: unknown, allowed: string[] = ALLOWED_HOSTS): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return { ok: false, reason: "URL missing or too long" };
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return { ok: false, reason: "Not a valid URL" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "Only https URLs are allowed" };
  if (u.username || u.password) return { ok: false, reason: "URLs with credentials are not allowed" };
  if (u.port && u.port !== "443") return { ok: false, reason: "Only port 443 is allowed" };
  const h = u.hostname.toLowerCase();
  if (/^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return { ok: false, reason: "IP address targets are not allowed" };
  if (h === "localhost" || /\.(local|internal|localhost)$/.test(h)) return { ok: false, reason: "Private hostnames are not allowed" };
  if (!allowed.includes(h)) return { ok: false, reason: "Host " + h + " is not on the egress allowlist" };
  u.hash = "";
  return { ok: true, url: u };
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new GateError("Request timed out")), ms); })]);
  } finally { clearTimeout(t); }
}

export async function safeGet(fetchFn: FetchFn, raw: string, budget: { used: number }, allowed: string[]) {
  let url = raw;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const v = validateTarget(url, allowed);
    if (!v.ok) throw new GateError(v.reason);
    if (budget.used >= MAX_REQUESTS) throw new GateError("Request budget for this run is used up");
    budget.used++;
    const res = await withTimeout(fetchFn(v.url.toString(), { method: "GET", redirect: "manual", headers: { "User-Agent": UA, Accept: "text/html,text/css,*/*;q=0.5" } }), TIMEOUT_MS);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return { res, finalUrl: v.url.toString(), body: "" };
      url = new URL(loc, v.url).toString();
      continue;
    }
    const body = (await withTimeout(res.text(), TIMEOUT_MS)).slice(0, MAX_BODY);
    return { res, finalUrl: v.url.toString(), body };
  }
  throw new GateError("Too many redirects");
}

// ---------- security headers ----------
const clip = (s: string, n = 120) => (s.length > n ? s.slice(0, n) + "..." : s);
export function headerChecks(h: { get(n: string): string | null }): CheckResult[] {
  const csp = h.get("content-security-policy") || "";
  const xfo = h.get("x-frame-options") || "";
  const has = (n: string) => (h.get(n) ? "present" : "missing");
  return [
    { id: "SG-HDR-001", name: "HSTS", pass: !!h.get("strict-transport-security"), severity: "medium", evidence: "strict-transport-security " + has("strict-transport-security") },
    { id: "SG-HDR-002", name: "Content Security Policy", pass: !!csp, severity: "medium", evidence: "content-security-policy " + has("content-security-policy") },
    { id: "SG-HDR-003", name: "nosniff", pass: (h.get("x-content-type-options") || "").toLowerCase() === "nosniff", severity: "medium", evidence: "x-content-type-options " + clip(h.get("x-content-type-options") || "missing", 40) },
    { id: "SG-HDR-004", name: "Frame protection", pass: !!xfo || /frame-ancestors/i.test(csp), severity: "medium", evidence: xfo ? "x-frame-options present" : /frame-ancestors/i.test(csp) ? "csp frame-ancestors present" : "no x-frame-options or frame-ancestors" },
    { id: "SG-HDR-005", name: "Referrer policy", pass: !!h.get("referrer-policy"), severity: "low", evidence: "referrer-policy " + has("referrer-policy") },
  ];
}

// ---------- brand palette (logic ported from the team palette checker) ----------
type RGBA = { r: number; g: number; b: number; a: number };
const NAMED: Record<string, [number, number, number]> = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255],
  yellow: [255, 255, 0], orange: [255, 165, 0], purple: [128, 0, 128], gray: [128, 128, 128], grey: [128, 128, 128],
  silver: [192, 192, 192], navy: [0, 0, 128], teal: [0, 128, 128], maroon: [128, 0, 0], olive: [128, 128, 0],
  lime: [0, 255, 0], aqua: [0, 255, 255], cyan: [0, 255, 255], fuchsia: [255, 0, 255], magenta: [255, 0, 255],
  crimson: [220, 20, 60], gold: [255, 215, 0], coral: [255, 127, 80], salmon: [250, 128, 114], tomato: [255, 99, 71],
  pink: [255, 192, 203], violet: [238, 130, 238], indigo: [75, 0, 130], khaki: [240, 230, 140], beige: [245, 245, 220],
  ivory: [255, 255, 240], azure: [240, 255, 255], lavender: [230, 230, 250], turquoise: [64, 224, 208], tan: [210, 180, 140],
  brown: [165, 42, 42], chocolate: [210, 105, 30], darkgray: [169, 169, 169], darkgrey: [169, 169, 169],
  lightgray: [211, 211, 211], lightgrey: [211, 211, 211], dimgray: [105, 105, 105], dimgrey: [105, 105, 105],
  slategray: [112, 128, 144], slategrey: [112, 128, 144], gainsboro: [220, 220, 220], whitesmoke: [245, 245, 245],
  midnightblue: [25, 25, 112], darkblue: [0, 0, 139], royalblue: [65, 105, 225], steelblue: [70, 130, 180],
  skyblue: [135, 206, 235], dodgerblue: [30, 144, 255], cornflowerblue: [100, 149, 237], darkorange: [255, 140, 0],
  orangered: [255, 69, 0], darkred: [139, 0, 0], firebrick: [178, 34, 34], seagreen: [46, 139, 87],
  darkgreen: [0, 100, 0], limegreen: [50, 205, 50], forestgreen: [34, 139, 34], rebeccapurple: [102, 51, 153],
  aliceblue: [240, 248, 255], ghostwhite: [248, 248, 255], linen: [250, 240, 230], snow: [255, 250, 250],
  wheat: [245, 222, 179], plum: [221, 160, 221], orchid: [218, 112, 214], hotpink: [255, 105, 180],
};
const HEX_RE = /(?<![\w&-])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-])/g;
const FUNC_RE = /(?<![\w-])(rgba?|hsla?)\(\s*([^()]*?)\s*\)/gi;
const NAMED_RE = new RegExp("(?<![\\w#.@-])(" + Object.keys(NAMED).sort((a, b) => b.length - a.length).join("|") + ")(?![\\w-])", "gi");
const BG_RE = /(?:^|\s)(background(?:-color|-image)?|bgcolor)\s*[:=]/i;
const NON_COLOR_PROPS = /^\s*(font-family|font|content|grid-area|grid-template-areas|animation-name|animation|transition|will-change|counter-reset|list-style)\s*:/i;

export function parseHex(hex: string): RGBA | null {
  let h = hex.replace(/^#/, "");
  if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
  if (h.length !== 6 && h.length !== 8) return null;
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1 };
}
const num = (s: string, scale = 255) => { s = s.trim(); return s.endsWith("%") ? (parseFloat(s) * scale) / 100 : parseFloat(s); };
const alphaOf = (s?: string) => { if (s == null) return 1; s = s.trim(); return s.endsWith("%") ? parseFloat(s) / 100 : parseFloat(s); };
function splitArgs(body: string): [string[], string | undefined] {
  body = body.trim();
  if (body.includes("/")) { const i = body.indexOf("/"); return [body.slice(0, i).replace(/,/g, " ").trim().split(/\s+/), body.slice(i + 1)]; }
  const parts = body.includes(",") ? body.split(",").map((p) => p.trim()) : body.split(/\s+/);
  return parts.length === 4 ? [parts.slice(0, 3), parts[3]] : [parts, undefined];
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return s === 0 ? [l * 255, l * 255, l * 255] : [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
export function parseFunc(fn: string, body: string): RGBA | null {
  const [p, a] = splitArgs(body);
  if (p.length !== 3) return null;
  let rgb: number[];
  if (fn.toLowerCase().startsWith("rgb")) rgb = p.map((x) => num(x));
  else rgb = hslToRgb(parseFloat(p[0].replace(/deg$/i, "")), num(p[1], 1), num(p[2], 1));
  const al = alphaOf(a);
  if (rgb.some((x) => !Number.isFinite(x)) || !Number.isFinite(al)) return null;
  const [r, g, b] = rgb.map((x) => Math.max(0, Math.min(255, Math.round(x))));
  return { r, g, b, a: Math.round(al * 1000) / 1000 };
}
export function parseColor(s: string): RGBA | null {
  s = s.trim();
  if (s.startsWith("#")) return parseHex(s);
  const m = /^(rgba?|hsla?)\((.*)\)$/i.exec(s);
  if (m) return parseFunc(m[1], m[2]);
  const n = NAMED[s.toLowerCase()];
  return n ? { r: n[0], g: n[1], b: n[2], a: 1 } : null;
}
const blank = (m: string) => m.replace(/[^\n]/g, " ");
export function stripComments(t: string): string { return t.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/<!--[\s\S]*?-->/g, blank); }
function declarationAt(text: string, idx: number): string {
  const start = Math.max(text.lastIndexOf(";", idx - 1), text.lastIndexOf("{", idx - 1), text.lastIndexOf("}", idx - 1));
  return text.slice(start + 1, idx);
}

export function scanCss(css: string, file: string, lineOffset: number, cfg: PaletteConfig): Finding[] {
  const key = (c: RGBA) => c.r + "," + c.g + "," + c.b;
  const tokens = new Set(cfg.tokens.map(parseColor).filter((c): c is RGBA => !!c).map(key));
  const bases = new Set(cfg.bases.map(parseColor).filter((c): c is RGBA => !!c).map(key));
  const allow = new Set(cfg.allow.map(parseColor).filter((c): c is RGBA => !!c).map((c) => key(c) + "," + c.a));
  const text = stripComments(css);
  const out: Finding[] = [];
  const push = (idx: number, value: string, c: RGBA) => {
    const decl = declarationAt(text, idx);
    const k = key(c), bw = k === "255,255,255" || k === "0,0,0";
    let kind: string | null;
    if (c.a < 1) kind = bases.has(k) && BG_RE.test(decl) ? "blended base color" : tokens.has(k) ? "tint of token" : bw ? "translucent white or black" : "off palette";
    else kind = tokens.has(k) ? null : bw ? "pure white or black outside an icon" : "off palette";
    if (!kind) return;
    const line = lineOffset + text.slice(0, idx).split("\n").length - 1;
    out.push({ file, line, value, kind, allowed: kind !== "blended base color" && allow.has(k + "," + c.a) });
  };
  for (const m of text.matchAll(HEX_RE)) {
    const before = text.slice(Math.max(0, m.index - 6), m.index);
    if (/(href=["']?|url\(["']?)$/i.test(before)) continue;
    const c = parseHex(m[0]); if (c) push(m.index, m[0], c);
  }
  for (const m of text.matchAll(FUNC_RE)) { const c = parseFunc(m[1], m[2]); if (c) push(m.index, m[0], c); }
  for (const m of text.matchAll(NAMED_RE)) {
    const decl = declarationAt(text, m.index);
    if (!decl.includes(":") || NON_COLOR_PROPS.test(decl)) continue;
    const n = NAMED[m[1].toLowerCase()]; push(m.index, m[0], { r: n[0], g: n[1], b: n[2], a: 1 });
  }
  return out.sort((a, b) => a.line - b.line);
}

// CSS inside HTML: <style> blocks and style="" attributes. Icon SVGs are skipped. Prose is never scanned.
export function cssFromHtml(html: string): { css: string; line: number }[] {
  const src = stripComments(html).replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, (m) => (/^<svg\b[^>]*icon/i.test(m) ? blank(m) : m));
  const lineAt = (i: number) => src.slice(0, i).split("\n").length;
  const out: { css: string; line: number }[] = [];
  for (const m of src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) out.push({ css: m[1], line: lineAt(m.index + m[0].indexOf(">") + 1) });
  for (const m of src.matchAll(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)) out.push({ css: m[2] ?? m[3] ?? "", line: lineAt(m.index) });
  for (const m of src.matchAll(/\s(?:fill|stroke|bgcolor|color)\s*=\s*"(#[0-9a-fA-F]{3,8}|[a-z]+)"/gi)) out.push({ css: "color: " + m[1], line: lineAt(m.index) });
  return out;
}
export function stylesheetLinks(html: string, base: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/rel\s*=\s*["']?stylesheet/i.test(m[0])) continue;
    const href = /href\s*=\s*(?:["']([^"']+)["']|([^\s"'>]+))/i.exec(m[0]);
    if (!href) continue;
    try { const u = new URL(href[1] ?? href[2], base); if (u.origin === new URL(base).origin && !out.includes(u.toString())) out.push(u.toString()); } catch { /* skip bad href */ }
  }
  return out.slice(0, MAX_SHEETS);
}

// ---------- the gate ----------
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson((v as Record<string, unknown>)[k])).join(",") + "}";
  return JSON.stringify(v);
}

export async function runGate(fetchFn: FetchFn, rawUrl: unknown, opts: { allowed?: string[]; palette?: PaletteConfig; now?: Date } = {}): Promise<GateReport> {
  const allowed = opts.allowed ?? ALLOWED_HOSTS, palette = opts.palette ?? DEMO_PALETTE;
  const startedAt = (opts.now ?? new Date()).toISOString();
  const checks: CheckResult[] = [], findings: Finding[] = [], budget = { used: 0 };
  const target = typeof rawUrl === "string" ? clip(rawUrl.trim(), 300) : "";
  const finish = (): GateReport => {
    const verdict = checks.some((c) => !c.pass && c.severity !== "low") ? "HOLD" : "SHIP";
    const paletteFindings = findings.filter((f) => !f.allowed).slice(0, 25).map((f) => f.file + ":" + f.line + ":" + f.value + " [" + f.kind + "]");
    const core = { target, startedAt, verdict, checks, paletteFindings, requests: budget.used };
    return { ...core, proofHash: createHash("sha256").update(canonicalJson(core)).digest("hex").slice(0, 16) } as GateReport;
  };
  const v = validateTarget(rawUrl, allowed);
  if (!v.ok) { checks.push({ id: "SG-URL-001", name: "Target allowed", pass: false, severity: "high", evidence: v.reason }); return finish(); }
  let page;
  try { page = await safeGet(fetchFn, v.url.toString(), budget, allowed); }
  catch (e) { checks.push({ id: "SG-HTTP-001", name: "Page returns 200", pass: false, severity: "high", evidence: e instanceof GateError ? e.message : "Request failed" }); return finish(); }
  const ct = (page.res.headers.get("content-type") || "").toLowerCase();
  checks.push({ id: "SG-HTTP-001", name: "Page returns 200", pass: page.res.status === 200, severity: "high", evidence: "HTTP " + page.res.status + " at " + clip(page.finalUrl) });
  const isHtml = ct.includes("text/html");
  checks.push({ id: "SG-HTTP-002", name: "Renders as HTML", pass: isHtml && /<(body|title)\b/i.test(page.body), severity: "high", evidence: "content-type " + clip(ct || "missing", 60) + ", " + page.body.length + " bytes" });
  checks.push(...headerChecks(page.res.headers));
  let sources = 0;
  if (isHtml) {
    for (const piece of cssFromHtml(page.body)) { sources++; findings.push(...scanCss(piece.css, "page", piece.line, palette)); }
    const host = new URL(page.finalUrl).hostname;
    for (const sheet of stylesheetLinks(page.body, page.finalUrl)) {
      try {
        const r = await safeGet(fetchFn, sheet, budget, [host]);
        if (r.res.status === 200) { sources++; findings.push(...scanCss(r.body, new URL(sheet).pathname.split("/").pop() || "sheet", 1, palette)); }
      } catch { /* a sheet we cannot read is reported by count, not fatal */ }
    }
  }
  const bad = findings.filter((f) => !f.allowed);
  checks.push({ id: "SG-PAL-001", name: "Brand palette", pass: bad.length === 0, severity: "medium", evidence: bad.length + " off palette colors in " + sources + " CSS sources" + (bad[0] ? ", first " + clip(bad[0].value, 40) + " [" + bad[0].kind + "]" : "") });
  return finish();
}

// ---------- Jira output ----------
export function reportToAdf(r: GateReport, source: string) {
  const t = (text: string, strong = false) => (strong ? { type: "text", text, marks: [{ type: "strong" }] } : { type: "text", text });
  const content: unknown[] = [
    { type: "paragraph", content: [t("Ship Gate verdict: " + r.verdict, true), t(" for " + (r.target || "no target") + " (via " + source + ")")] },
    { type: "bulletList", content: r.checks.map((c) => ({ type: "listItem", content: [{ type: "paragraph", content: [t((c.pass ? "PASS " : "FAIL ") + c.id + " " + c.name, !c.pass), t(" (" + c.severity + "): " + clip(c.evidence, 160))] }] })) },
  ];
  if (r.paletteFindings.length) content.push({ type: "codeBlock", content: [t(r.paletteFindings.slice(0, 10).join("\n"))] });
  content.push({ type: "paragraph", content: [t("Run " + r.startedAt + ", " + r.requests + " requests, proof " + r.proofHash)] });
  return { type: "doc", version: 1, content };
}
export function summarize(r: GateReport): string {
  const fails = r.checks.filter((c) => !c.pass);
  return "Verdict " + r.verdict + " for " + r.target + ". " + (fails.length ? "Failed: " + fails.map((c) => c.id + " " + c.name).join(", ") + "." : "All checks passed.") + " Proof " + r.proofHash + ".";
}

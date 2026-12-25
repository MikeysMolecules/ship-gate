// Legal compliance checks on the page and same-origin CSS already fetched by the existing gates.
// No extra requests, no secrets, and no new hosts. A page with no signup, marketing email,
// subscription checkout, or public upload passes that check with N/A evidence.
import type { CheckResult, Severity } from "../types";

interface Rule { id: string; name: string; severity: Severity; }
const AGE: Rule = { id: "SG-LEG-001", name: "Age gate at signup", severity: "high" };
const FONTS: Rule = { id: "SG-LEG-002", name: "Self-hosted fonts", severity: "medium" };
const TRACK: Rule = { id: "SG-LEG-003", name: "Session replay consent", severity: "high" };
const MAIL: Rule = { id: "SG-LEG-004", name: "Marketing email compliance", severity: "high" };
const RENEW: Rule = { id: "SG-LEG-005", name: "Subscription renewal disclosure", severity: "high" };
const DMCA: Rule = { id: "SG-LEG-006", name: "DMCA agent for uploads", severity: "high" };

export const LEGAL_RULES: Rule[] = [AGE, FONTS, TRACK, MAIL, RENEW, DMCA];

const STRIPE = /js\.stripe\.com|checkout\.stripe\.com|buy\.stripe\.com|stripe\.redirectToCheckout|\bnew\s+Stripe\s*\(|\bStripeCheckout\b|\bStripe\s*\(/i;
const RECURRING = /\b(subscription|recurring|auto-?renew|renews|billed monthly|billed annually|billed yearly|per month|per year)\b/i;
const SUBSCRIBE_LABEL = /^(?:subscribe|start(?:\s+my)?\s+(?:subscription|free trial)|start trial)$/i;
const PAY_LABEL = /^(?:pay now|checkout|complete purchase|start(?:\s+my)?\s+subscription)$/i;

interface Vendor { name: string; re: RegExp; }
const VENDORS: Vendor[] = [
  { name: "Hotjar", re: /hotjar\.com|static\.hotjar|\b_hjSettings\b|\bhj\s*\(/i },
  { name: "FullStory", re: /fullstory\.com|\bFS\.identify\b|window\[\s*['"]_fs_/i },
  { name: "PostHog session replay", re: /session_recording\s*[:=]\s*(?:true|\{)|posthog-recorder|ph-replay/i },
  { name: "Microsoft Clarity", re: /clarity\.ms|\bclarity\s*\(\s*['"]|['"]clarity['"]\s*,\s*['"]script['"]/i },
  { name: "LogRocket", re: /logrocket\.(?:io|com)|\bLogRocket\b/i },
  { name: "Meta Pixel", re: /connect\.facebook\.net\/[\w./-]*fbevents|fbevents\.js|\bfbq\s*\(\s*['"]init['"]|facebook\.com\/tr\?/i },
];
const KEYSTROKE = /keystroke\s*capture|captureKeystrokes|recordKeystrokes|\bkeylogger\b/i;

const result = (rule: Rule, pass: boolean, evidence: string): CheckResult => ({ ...rule, pass, evidence });
const lineOf = (text: string, index: number) => text.slice(0, Math.max(0, index)).split("\n").length;
const list = (xs: string[]) => xs.length <= 1 ? xs[0] ?? "" : xs.length === 2 ? xs[0] + " and " + xs[1] : xs.slice(0, -1).join(", ") + ", and " + xs[xs.length - 1];

function keepLength(text: string, re: RegExp): string {
  return text.replace(re, (m) => m.replace(/[^\n]/g, " "));
}
function stripHtmlComments(html: string): string {
  return keepLength(html, /<!--[\s\S]*?-->/g);
}
function maskScriptBodies(html: string): string {
  return html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_full, open: string, body: string) => "<script" + open + ">" + " ".repeat(body.length) + "</script>");
}
function stripCssComments(css: string): string {
  return keepLength(css, /\/\*[\s\S]*?\*\//g);
}

interface Span { start: number; end: number; html: string; }
function formSpans(html: string): Span[] {
  const spans: Span[] = [];
  for (const m of html.matchAll(/<form\b[^>]*>/gi)) {
    const start = m.index ?? 0;
    const close = html.toLowerCase().indexOf("</form>", start);
    const end = close >= 0 ? close + "</form>".length : html.length;
    spans.push({ start, end, html: html.slice(start, end) });
  }
  return spans;
}
function inSpan(spans: Span[], index: number): boolean {
  return spans.some((s) => index >= s.start && index < s.end);
}

function isSignupForm(formHtml: string): boolean {
  const open = (formHtml.match(/<form\b[^>]*>/i) ?? [""])[0];
  const text = formHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const blob = open + " " + text;
  const register = /\b(register|registration|creat(?:e|ing)(?:\s+an)?\s+account)\b/i.test(blob);
  const signUp = /\bsign[\s-]?up\b/i.test(blob);
  if (!register && !signUp) return false;
  if (register) return true;
  const password = /type\s*=\s*["']?password["']?/i.test(formHtml) || /\bpassword\b/i.test(text);
  return password || /\baccount\b/i.test(blob);
}
function hasAgeAttestation(blob: string): boolean {
  if (/\b(?:1[38]\s*\+|at least\s+1[38]|over\s+1[38]|1[38]\s+or (?:older|over)|years of age)\b/i.test(blob)) return true;
  if (/\b(?:date of birth|birth\s*date|birthdate|birthday|birth year)\b/i.test(blob)) return true;
  if (/\bdob\b|\bd\.o\.b\.?(?![a-z])/i.test(blob)) return true;
  if (/\b(?:name|id|placeholder|aria-label|for)\s*=\s*["'][^"']*\b(age|dob|birth|birthday)\b/i.test(blob)) return true;
  if (/<select\b[^>]*(?:\bage\b|birth|dob)/i.test(blob)) return true;
  return false;
}
function ageBlob(dom: string, span: Span, spans: Span[]): string {
  let from = Math.max(0, span.start - 400);
  for (const other of spans) if (other.end <= span.start && other.end > from) from = other.end;
  return dom.slice(from, span.end);
}
function ageGate(dom: string): CheckResult {
  const spans = formSpans(dom);
  const signups = spans.filter((s) => isSignupForm(s.html));
  if (!signups.length) return result(AGE, true, "No signup or registration form on this page. N/A for B2B internal tools with no consumer signup; add an age check only if you add public account registration.");
  const missing = signups.filter((s) => !hasAgeAttestation(ageBlob(dom, s, spans)));
  if (!missing.length) return result(AGE, true, "Signup form includes an age check or a 13+/18+ attestation.");
  const first = lineOf(dom, missing[0].start);
  if (missing.length === 1) return result(AGE, false, "Signup form at line " + first + " has no age check or 13+/18+ attestation. Add a date of birth or a 13+/18+ confirmation before account creation.");
  return result(AGE, false, missing.length + " signup forms have no age check or 13+/18+ attestation (first at line " + first + "). Add a date of birth or a 13+/18+ confirmation before account creation.");
}

function hostsIn(text: string): string[] {
  const hosts = new Set<string>();
  for (const m of text.matchAll(/fonts\.(googleapis|gstatic)\.com/gi)) hosts.add("fonts." + m[1].toLowerCase() + ".com");
  return [...hosts];
}
function selfHostedFonts(dom: string, css: string[]): CheckResult {
  const hosts = new Set<string>();
  for (const m of dom.matchAll(/<link\b[^>]*>/gi)) for (const h of hostsIn(m[0])) hosts.add(h);
  const chunks = [
    ...[...dom.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => stripCssComments(m[1])),
    ...css.map(stripCssComments),
  ];
  for (const chunk of chunks) {
    for (const m of chunk.matchAll(/@import[^;]{0,300}/gi)) for (const h of hostsIn(m[0])) hosts.add(h);
    for (const m of chunk.matchAll(/url\(\s*['"]?[^)'"]{0,240}/gi)) for (const h of hostsIn(m[0])) hosts.add(h);
  }
  const found = [...hosts];
  if (!found.length) return result(FONTS, true, "No runtime request to fonts.googleapis.com or fonts.gstatic.com.");
  return result(FONTS, false, "Runtime request to " + found.join(" and ") + ". Self-host WOFF2 (@fontsource or local font assets) or use a system font stack.");
}

function consentGated(open: string, body: string): boolean {
  if (/type\s*=\s*["']text\/plain["']/i.test(open)) return true;
  if (/data-(?:cookie-?)?consent|data-requires-consent|data-consent-required|consent-gate|optanon-category|data-cmp/i.test(open)) return true;
  if (/\bif\s*\([^)]{0,160}\b(consent|cookieAccepted|hasConsent|analyticsAllowed|gdprAccepted)\b/i.test(body)) return true;
  if (/\bonConsent\s*\(|\bconsentGranted\b|\bwhenConsent\s*\(/i.test(body)) return true;
  return false;
}
function trackingConsent(visible: string): CheckResult {
  const bare: string[] = [];
  const gated: string[] = [];
  const take = (blob: string, open: string, body: string) => {
    const names = VENDORS.filter((v) => v.re.test(blob)).map((v) => v.name);
    if (KEYSTROKE.test(blob)) names.push("keystroke capture");
    if (!names.length) return;
    (consentGated(open, body) ? gated : bare).push(...names);
  };
  for (const m of visible.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) take(m[1] + "\n" + m[2], m[1], m[2]);
  for (const m of visible.matchAll(/<(?:img|iframe)\b[^>]*>/gi)) if (VENDORS.some((v) => v.re.test(m[0]))) take(m[0], m[0], "");
  const uniq = (xs: string[]) => [...new Set(xs)];
  const bad = uniq(bare);
  if (bad.length) return result(TRACK, false, bad.join(", ") + " loaded without an explicit consent gate. Load session replay and tracking only after consent (CIPA).");
  const ok = uniq(gated);
  if (ok.length) return result(TRACK, true, ok.join(", ") + (ok.length === 1 ? " is" : " are") + " behind an explicit consent gate.");
  return result(TRACK, true, "No session replay, keystroke capture, or listed tracking script on this page.");
}

function isMarketingEmail(visible: string): boolean {
  if (/you(?:'| a)?re receiving this (?:email|message|newsletter)/i.test(visible)) return true;
  if (/you are receiving this (?:email|message|newsletter)/i.test(visible)) return true;
  if (/this (?:email|message) was sent/i.test(visible)) return true;
  if (/view (?:this|the) email in your browser/i.test(visible)) return true;
  if (/\{\{\s*unsubscribe|\*\|UNSUB|%unsubscribe(?:_url)?%|list-unsubscribe|<mjml\b/i.test(visible)) return true;
  if (/(?:class|id)\s*=\s*["'][^"']*(?:email-template|newsletter-email|promo-email|launch-email)/i.test(visible)) return true;
  const promo = /\b(newsletter|promotional|promotion|launch announcement|marketing email|special offer)\b/i.test(visible);
  const sender = /\b(sendMail|sendEmail|nodemailer|createTransport)\s*\(/i.test(visible);
  return promo && sender;
}
function hasUnsubscribe(visible: string): boolean {
  return /\bunsubscribe\b|opt[\s-]?out|list-unsubscribe|\{\{\s*unsubscribe|\*\|UNSUB|%unsubscribe/i.test(visible);
}
function hasPostalAddress(visible: string): boolean {
  if (/\bP\.?\s*O\.?\s*Box\s+\d+/i.test(visible)) return true;
  if (/\b\d{1,6}\s+[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+){0,4}\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Loop|Plaza|Terrace|Circle|Parkway|Pkwy|Highway|Hwy|Square|Sq)\b/.test(visible)) return true;
  if (/physical (?:postal )?address\s*[:\-]\s*\S+/i.test(visible)) return true;
  return false;
}
function canSpam(visible: string): CheckResult {
  if (!isMarketingEmail(visible)) return result(MAIL, true, "No promotional, launch, or newsletter email template or sender on this page.");
  const missing = [!hasUnsubscribe(visible) && "an unsubscribe link", !hasPostalAddress(visible) && "a physical postal address"].filter((x): x is string => !!x);
  if (!missing.length) return result(MAIL, true, "Marketing email includes an unsubscribe link and a physical postal address.");
  return result(MAIL, false, "Marketing email is missing " + list(missing) + " (CAN-SPAM).");
}

function controlLabels(region: string): string[] {
  const labels: string[] = [];
  for (const m of region.matchAll(/<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/gi)) labels.push(m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
  for (const m of region.matchAll(/<input\b[^>]*type\s*=\s*["']?(?:submit|button)["']?[^>]*>/gi)) {
    const v = /value\s*=\s*["']([^"']*)["']/i.exec(m[0]);
    if (v) labels.push(v[1].trim());
  }
  return labels;
}
function regionIsCheckout(region: string, stripe: boolean): boolean {
  const recurring = RECURRING.test(region);
  const labels = controlLabels(region);
  const subscribe = labels.some((l) => SUBSCRIBE_LABEL.test(l));
  const pay = labels.some((l) => PAY_LABEL.test(l));
  const price = /\$\s?\d|\bUSD\s?\d|\b\d+(?:\.\d{2})?\s*USD\b/i.test(region);
  if (stripe && (recurring || subscribe)) return true;
  if (recurring && pay) return true;
  if (recurring && subscribe && price) return true;
  return false;
}
function disclosuresMissing(region: string): string[] {
  const price = /\$\s?\d|\bUSD\s?\d|\b\d+(?:\.\d{2})?\s*USD\b/i.test(region);
  const cadence = /\b(monthly|yearly|annual(?:ly)?|per month|per year|each month|every month|every year|\/mo\b|\/yr\b|billed monthly|billed annually|billed yearly)\b/i.test(region);
  const cancel = /\b(cancel anytime|cancellation(?:\s+(?:terms|policy))?|you can cancel|cancel before|how to cancel)\b/i.test(region);
  return [!price && "renewal price", !cadence && "billing cadence", !cancel && "cancellation terms"].filter((x): x is string => !!x);
}
function stripeIndexes(visible: string): number[] {
  const out: number[] = [];
  for (const m of visible.matchAll(/<script\b[^>]*>/gi)) {
    const openEnd = visible.indexOf(">", m.index ?? 0);
    const close = visible.toLowerCase().indexOf("</script>", openEnd);
    const end = close >= 0 ? close : openEnd;
    const blob = visible.slice(m.index ?? 0, end);
    if (STRIPE.test(blob)) out.push(m.index ?? 0);
  }
  return out;
}
interface Region { html: string; stripe: boolean; }
function renewalDisclosure(dom: string, visible: string): CheckResult {
  const spans = formSpans(dom);
  const stripes = stripeIndexes(visible);
  const regions: Region[] = spans.map((s) => ({ html: s.html, stripe: STRIPE.test(s.html) || stripes.some((i) => i >= s.start && i < s.end) }));
  for (const i of stripes) {
    if (inSpan(spans, i)) continue;
    regions.push({ html: dom.slice(Math.max(0, i - 200), Math.min(dom.length, i + 800)), stripe: true });
  }
  const checkouts = regions.filter((r) => regionIsCheckout(r.html, r.stripe));
  if (!checkouts.length) return result(RENEW, true, "No Stripe or recurring subscription checkout on this page.");
  const bad = checkouts.map((r) => disclosuresMissing(r.html)).find((m) => m.length);
  if (!bad) return result(RENEW, true, "Renewal price, billing cadence, and cancellation terms are next to the payment button.");
  return result(RENEW, false, "Subscription checkout is missing " + list(bad) + " near the payment button (California ARL).");
}

function uploadAt(dom: string): number[] {
  const hits: number[] = [];
  for (const m of dom.matchAll(/<input\b[^>]*\btype\s*=\s*["']?file["']?(?=[\s>/])/gi)) hits.push(m.index ?? 0);
  for (const m of dom.matchAll(/<form\b[^>]*\baction\s*=\s*["'][^"']*\/(?:upload|uploads|ugc)\b[^"']*["'][^>]*>/gi)) hits.push(m.index ?? 0);
  for (const m of dom.matchAll(/\b(?:class|id|data-upload)\s*=\s*["'][^"']*\b(?:dropzone|uppy|filepond)\b/gi)) hits.push(m.index ?? 0);
  for (const m of dom.matchAll(/\bhref\s*=\s*["'][^"'#]*\/(?:upload|uploads|ugc)(?=["'/?]|$)/gi)) hits.push(m.index ?? 0);
  return hits;
}
function hasDmcaPolicy(visible: string): boolean {
  if (/\bDMCA\b|designated (?:copyright )?agent|takedown (?:notice|contact|request|policy)|copyright agent|dmca@|copyright@/i.test(visible)) return true;
  if (/\bhref\s*=\s*["'][^"']*(?:\/dmca\b|dmca\.html|takedown|copyright-agent|copyright-policy)/i.test(visible)) return true;
  return false;
}
function dmcaAgent(dom: string, visible: string): CheckResult {
  const hits = uploadAt(dom);
  if (!hits.length) return result(DMCA, true, "No public user-upload form or upload route on this page.");
  if (hasDmcaPolicy(visible)) return result(DMCA, true, "Public upload form has a DMCA agent, takedown contact, or copyright policy.");
  return result(DMCA, false, "Public upload at line " + lineOf(dom, hits[0]) + " has no DMCA agent, takedown contact, or copyright policy.");
}

// html is the fetched page. css is same-origin stylesheet and inline-style text already read for the palette gate.
export function legalChecks(html: string, css: string[] = []): CheckResult[] {
  const visible = stripHtmlComments(html);
  const dom = maskScriptBodies(visible);
  return [ageGate(dom), selfHostedFonts(dom, css), trackingConsent(visible), canSpam(visible), renewalDisclosure(dom, visible), dmcaAgent(dom, visible)];
}

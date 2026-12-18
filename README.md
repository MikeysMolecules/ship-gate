# Ship Gate

Ship Gate is a Forge app for Jira. It checks a live https target before a release, gives a SHIP or HOLD verdict, and logs that verdict on the ticket as a comment and as an issue property named `ship-gate-last-run`.

The app is deployed to Forge production. Judges can install it from the link in JUDGES.md.

## What it checks

Each run goes through the hourly cap first. If the project is under its cap, the existing gates run, then the deploy check.

| Part | Where | What it does |
|---|---|---|
| Hourly cap | `src/engine/gates/cap.ts` | Counts runs per project per UTC hour in Forge KVS, key `cap:<project>:<UTC hour>`. The default is 20 runs per hour. `config:<project>.hourlyRunCap` can change it. A run over the cap gets an error, makes no outbound request and logs no verdict. If the count can't be read, the run is blocked. |
| Target guard | `src/engine/ssrf.ts` | Allows https only, on the hosts in the allowlist. It refuses IP addresses, localhost, private hostnames, other ports and URLs with credentials, and checks every redirect hop again. The existing gates share a budget of 12 requests per run. |
| Existing gates | `src/engine/gate.ts`, `src/engine/gates/probes.ts` | The page returns 200, it renders as HTML, and five security headers are present: HSTS, Content Security Policy, nosniff, frame protection and Referrer Policy. |
| Design tokens | `src/engine/gates/tokens.ts` | Scans the page and up to 8 same origin stylesheets for colors outside the brand palette. |
| Legal compliance | `src/engine/gates/legal.ts` | Six pre-launch checks on the HTML and same-origin CSS already fetched. A missing surface passes with N/A evidence, so a B2B internal tool is not held for a check that does not apply. |
| Deploy check (Gate 3) | `src/engine/gates/deploy.ts` | A `rollback:<project>` record must exist and be older than the run start. The home page must return 200, a random path must return 404 (a 200 there is a soft 404), and each private path in `config:<project>.privatePaths` must return 401 or 403. The header checks also feed this gate. |
| Engine | `src/engine/index.ts` | Runs the existing gates, then Gate 3, and combines them. The verdict is SHIP only if both pass. |

## Verdict rules

A failed high or medium check means HOLD. A failed low check, such as a missing Referrer Policy header, is a warning and does not hold. Gate 3 lists its failures as reasons and its low failures as warnings. The legal checks are high, except self-hosted fonts, which is medium, so a hit on any of them holds.

| Check | Id | What it flags |
|---|---|---|
| Age gate at signup (COPPA) | `SG-LEG-001` | A signup or registration form with no date of birth and no 13+/18+ attestation. No signup form is N/A, including a B2B internal tool. A sign-in form or an email-only newsletter box is not a signup. |
| Self-hosted fonts (GDPR) | `SG-LEG-002` | A runtime request to `fonts.googleapis.com` or `fonts.gstatic.com` from a stylesheet link, `@import`, or `url()`. Self-host WOFF2 (`@fontsource` or local font assets) or use a system font stack. A normal link to the Google Fonts site is not a request. |
| Session replay consent (CIPA) | `SG-LEG-003` | Hotjar, FullStory, PostHog session replay, Microsoft Clarity, LogRocket, Meta Pixel, or keystroke capture loaded with no explicit consent gate (`type="text/plain"`, a consent attribute, or an `if (consent)` check). A consent banner elsewhere on the page does not count. |
| Marketing email (CAN-SPAM) | `SG-LEG-004` | A promotional, launch, or newsletter email template or sender with no unsubscribe link or no physical postal address. |
| Subscription renewal (California ARL) | `SG-LEG-005` | A Stripe or other recurring checkout whose payment button is missing the renewal price, the billing cadence, or the cancellation terms. A one-time payment is N/A. Terms only in the page footer do not count. |
| DMCA agent for uploads | `SG-LEG-006` | A public file upload, upload route, or dropzone when the page has no DMCA agent, takedown contact, or copyright policy. A copyright line by itself is not an agent. |

## Ways to run it

1. The Ship Gate panel on a Jira issue. It works without Rovo.
2. The Ship Gate Rovo agent and its run-gate action. Before it runs, the app reads the issue as the user, and it stops if the user can't see the issue.
3. Creating an issue whose summary starts with `gate: https://...`.

The project settings page (target, private paths, rollback target, owner attestation, Load demo config) has to be saved and attested before Ship Gate will run.

Outbound requests go only to the hosts listed in manifest.yml: example.com, www.example.com, www.atlassian.com, github.com, intergalacticunlimited.com and www.intergalacticunlimited.com.

## Repo layout

```
src/index.ts                 Forge handlers: panel resolver, Rovo action, create trigger
src/frontend/index.tsx       Issue panel UI
src/engine/index.ts          Runs the existing gates, then Gate 3
src/engine/gate.ts           Existing gate run, Jira comment and summary; re-exports moved names
src/engine/ssrf.ts           Target guard and safe GET
src/engine/types.ts          Shared types
src/engine/gates/probes.ts   Security header checks
src/engine/gates/tokens.ts   Brand palette scan
src/engine/gates/legal.ts    Legal compliance checks (age, fonts, tracking consent, email, renewal, DMCA)
src/engine/gates/deploy.ts   Gate 3 deploy and rollback checks
src/engine/gates/cap.ts      Hourly run cap
test/                        Tests and demo fixtures
```

## Tests

```
npm ci
npm test
npm run typecheck
```

The tests use Node's built in test runner and need no network. At this commit, `npm test` runs 107 tests. The legal checks add cases in `test/legal.test.ts` and the `bad-legal/` fixture.

## Demo fixtures

`test/fixtures/` holds seven static demo sites. The tests serve them with a fake fetch.

| Fixture | What it shows | Verdict |
|---|---|---|
| `good/` | Every gate passes | SHIP |
| `bad-color/` | The page uses #ff00ff, which is off the palette | HOLD |
| `bad-soft-404/` | A missing path returns 200 | HOLD |
| `bad-private-open/` | The private path /admin returns 200 | HOLD |
| `bad-no-rollback/` | No rollback target is recorded | HOLD |
| `warn-referrer/` | Only the Referrer Policy header is missing | SHIP, with a warning |
| `bad-legal/` | Signup, Google Fonts, Hotjar, launch email, Stripe subscription, and a public upload each miss the legal control | HOLD |

See JUDGES.md for a short walkthrough and SECURITY.md for data handling and known limits.

Built by Intergalactic Services Unlimited. Michael York directed and owns the work, and AI agents wrote the code.

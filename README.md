# Ship Gate

Ship Gate is a Forge app for Jira. It checks a live https target before a release, gives a SHIP or HOLD verdict, and logs that verdict on the ticket as a comment and as an issue property named `ship-gate-last-run`.

The app has not been deployed, installed or run in Forge yet. Everything below describes the code and the local tests at this commit.

## What it checks

Each run goes through the hourly cap first. If the project is under its cap, the existing gates run, then the deploy check.

| Part | Where | What it does |
|---|---|---|
| Hourly cap | `src/engine/gates/cap.ts` | Counts runs per project per UTC hour in Forge KVS, key `cap:<project>:<UTC hour>`. The default is 20 runs per hour. `config:<project>.hourlyRunCap` can change it. A run over the cap gets an error, makes no outbound request and logs no verdict. If the count can't be read, the run is blocked. |
| Target guard | `src/engine/ssrf.ts` | Allows https only, on the hosts in the allowlist. It refuses IP addresses, localhost, private hostnames, other ports and URLs with credentials, and checks every redirect hop again. The existing gates share a budget of 12 requests per run. |
| Existing gates | `src/engine/gate.ts`, `src/engine/gates/probes.ts` | The page returns 200, it renders as HTML, and five security headers are present: HSTS, Content Security Policy, nosniff, frame protection and Referrer Policy. |
| Design tokens | `src/engine/gates/tokens.ts` | Scans the page and up to 8 same origin stylesheets for colors outside the brand palette. |
| Deploy check (Gate 3) | `src/engine/gates/deploy.ts` | A `rollback:<project>` record must exist and be older than the run start. The home page must return 200, a random path must return 404 (a 200 there is a soft 404), and each private path in `config:<project>.privatePaths` must return 401 or 403. The header checks also feed this gate. |
| Engine | `src/engine/index.ts` | Runs the existing gates, then Gate 3, and combines them. The verdict is SHIP only if both pass. |

## Verdict rules

A failed high or medium check means HOLD. A failed low check, such as a missing Referrer Policy header, is a warning and does not hold. Gate 3 lists its failures as reasons and its low failures as warnings.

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

The tests use Node's built in test runner and need no network. At this commit, `npm test` runs 54 tests.

## Demo fixtures

`test/fixtures/` holds six static demo sites. The tests serve them with a fake fetch.

| Fixture | What it shows | Verdict |
|---|---|---|
| `good/` | Every gate passes | SHIP |
| `bad-color/` | The page uses #ff00ff, which is off the palette | HOLD |
| `bad-soft-404/` | A missing path returns 200 | HOLD |
| `bad-private-open/` | The private path /admin returns 200 | HOLD |
| `bad-no-rollback/` | No rollback target is recorded | HOLD |
| `warn-referrer/` | Only the Referrer Policy header is missing | SHIP, with a warning |

See JUDGES.md for a short walkthrough and SECURITY.md for data handling and known limits.

Built by Intergalactic Services Unlimited. Michael York directed and owns the work, and AI agents wrote the code.

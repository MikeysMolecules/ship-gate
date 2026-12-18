# SECURITY.md

This file describes how Ship Gate handles data, where it fails closed, and what is still open. The app is linted and deployed to Forge production. Most statements here come from reading the code and from local tests with mocked storage and a fake fetch.

## Data handling

**Outbound requests.** Every probe is a read only GET sent through `safeGet` in `src/engine/ssrf.ts`. The guard allows https only, and only hosts on the allowlist. It refuses IP address targets, localhost, `.local`, `.internal` and `.localhost` names, ports other than 443, and URLs with credentials. Redirects are followed manually, and each hop is checked again. After 3 hops the request fails. Each request times out after 8 seconds, and bodies are read up to 1,000,000 bytes. The existing gates share a budget of 12 requests per run, and Gate 3 has its own budget of 12. The legal compliance checks read that same HTML and same-origin CSS. They do not add a request or a host, and they do not run third-party scripts.

**Egress.** manifest.yml declares these backend hosts: https://example.com, https://www.example.com, https://www.atlassian.com, https://github.com, https://intergalacticunlimited.com and https://www.intergalacticunlimited.com. The scopes are read:jira-work, write:jira-work and storage:app.

**Storage.** The code uses these Forge KVS keys:

| Key | Written by | Contents |
|---|---|---|
| `cap:<project>:<UTC hour>` | `gates/cap.ts` | The number of runs the project has used in that hour |
| `config:<project>` | The project settings page, through `saveSettings` | Target URLs, private paths, `hourlyRunCap`, gate toggles, token preset or custom tokens, freshness hours, and the owner attestation (user id and time) |
| `rollback:<project>` | `recordRollbackTarget` in `gates/deploy.ts`, called by the record-rollback-target action and the settings page | The rollback target and the time it was recorded |

Run results are also written to the Jira issue as a comment and as the issue property `ship-gate-last-run`.

**Secrets.** The repo holds no secrets, tokens or keys. Nothing in the code reads an environment variable.

## Fail closed behavior

* If the hourly cap can't be read or written, the run is blocked with CAP_STORE_UNAVAILABLE.
* If the issue key has no valid project, the run is blocked with BAD_PROJECT.
* A run over the cap returns HOURLY_CAP_EXCEEDED, makes no outbound request and logs no verdict.
* If the rollback record can't be read, or is missing, incomplete or not older than the run start, Gate 3 is HOLD.
* A target that fails the guard is HOLD, with no request sent.
* If `config:<project>` can't be read, the run is blocked with CONFIG_UNAVAILABLE and nothing is probed.

## Authorization

The Rovo action takes an issue key from its input. Before any run or write, it reads that issue with `api.asUser()`. If that read fails, it answers "I cannot see issue ... as you, so I will not gate it." So the input alone does not grant access. The writes to the comment and the property are then made as the app.

The panel takes the issue key from the Forge context, not from the payload. The create trigger takes it from the event.

The record-rollback-target action takes the project from the Forge context only. A project key in the action inputs is ignored, and its only input is the rollback target.

**Owner attestation.** A project admin must tick "I own or may test this target" on the project settings page before Ship Gate probes anything. The tick is stored in `config:<project>` with the admin's user id from context and the time. After the hourly cap check and before any probe, `gateAndLog` reads the config. If it is not attested, the run returns NOT_ATTESTED, sends no request and logs no verdict. This applies to the panel, the Rovo run-gate action and the create trigger. If the saved target list changes, the attestation is cleared and must be ticked again.

The settings page checks every target URL with the same guard rules when it saves, so an http, IP, private or off allowlist target is rejected at save time.

## Known limits

The app runs in Forge production, version 2.2.0, installed on shipgate-isu.atlassian.net. Most items below are still open.

1. **KVS mock shape.** The tests mock KVS. The mock assumes a missing key comes back as undefined, and that a `FAIL_IF_EXISTS` conflict throws an error whose code or message contains CONFLICT or "already exists". Real KVS behavior was not checked. If a real conflict error looks different, the first run of an hour fails closed and is blocked.
2. **Counter race.** The first run of each hour creates the counter with `FAIL_IF_EXISTS`. Later runs in that hour read the count and then write it back plus one. Two runs at the same moment can both count as one, so a project could get more runs than its cap.
3. **Entry points not covered by unit tests.** The unit tests check the panel, the Rovo action and the trigger by reading `src/index.ts` and tracing calls, not by running them. `src/index.ts` imports Forge packages without file extensions, which Node's test runner can't load, and `@forge/resolver` does not construct outside Forge.
4. **Forge bundler.** The `.ts` import suffixes under `src/engine` were removed so the Forge bundler could resolve them, and the app has since been deployed to production.
5. **Unit tests use fakes.** The unit tests use mocked storage and a fake fetch, so real KVS behavior and real target responses are checked only by running the deployed app.
6. **Alternate host check.** The scope doc lists "alternate host not serving" under the deploy check. It is not built.
7. **Rollback hook.** The rollback request and its hook are not built.
8. **Cache header rule.** No cache header check was built, because the spec names none.
9. **Old hourly counters.** Counters from past hours stay in KVS. Nothing deletes them.
10. **Settings page and new action not covered by unit tests.** The unit tests check the project settings page, its resolver functions and the record-rollback-target action through the pure logic in `src/engine/settings.ts` and by reading `src/index.ts`. The settings page has been used on shipgate-isu.atlassian.net.
11. **Freshness hours stored only.** The settings page saves freshness hours, but no gate uses them yet.

## Contact

Contact: https://intergalacticunlimited.com/contact

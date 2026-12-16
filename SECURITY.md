# SECURITY.md

This file describes how Ship Gate handles data, where it fails closed, and what is still open. The app has not been deployed, installed, linted or run in Forge. The statements here come from reading the code and from local tests with mocked storage and a fake fetch.

## Data handling

**Outbound requests.** Every probe is a read only GET sent through `safeGet` in `src/engine/ssrf.ts`. The guard allows https only, and only hosts on the allowlist. It refuses IP address targets, localhost, `.local`, `.internal` and `.localhost` names, ports other than 443, and URLs with credentials. Redirects are followed manually, and each hop is checked again. After 3 hops the request fails. Each request times out after 8 seconds, and bodies are read up to 1,000,000 bytes. The existing gates share a budget of 12 requests per run, and Gate 3 has its own budget of 12.

**Egress.** manifest.yml declares these backend hosts: https://example.com, https://www.example.com, https://www.atlassian.com, https://github.com, https://intergalacticunlimited.com and https://www.intergalacticunlimited.com. The scopes are read:jira-work, write:jira-work and storage:app.

**Storage.** The code uses these Forge KVS keys:

| Key | Written by | Contents |
|---|---|---|
| `cap:<project>:<UTC hour>` | `gates/cap.ts` | The number of runs the project has used in that hour |
| `config:<project>` | nothing in this repo | Read for `hourlyRunCap` and `privatePaths` |
| `rollback:<project>` | `recordRollbackTarget` in `gates/deploy.ts` | The rollback target and the time it was recorded |

Run results are also written to the Jira issue as a comment and as the issue property `ship-gate-last-run`.

**Secrets.** The repo holds no secrets, tokens or keys. Nothing in the code reads an environment variable.

## Fail closed behavior

* If the hourly cap can't be read or written, the run is blocked with CAP_STORE_UNAVAILABLE.
* If the issue key has no valid project, the run is blocked with BAD_PROJECT.
* A run over the cap returns HOURLY_CAP_EXCEEDED, makes no outbound request and logs no verdict.
* If the rollback record can't be read, or is missing, incomplete or not older than the run start, Gate 3 is HOLD.
* A target that fails the guard is HOLD, with no request sent.
* If `config:<project>` can't be read, Gate 3 runs with no private paths, so no private path is checked.

## Authorization

The Rovo action takes an issue key from its input. Before any run or write, it reads that issue with `api.asUser()`. If that read fails, it answers "I cannot see issue ... as you, so I will not gate it." So the input alone does not grant access. The writes to the comment and the property are then made as the app.

The panel takes the issue key from the Forge context, not from the payload. The create trigger takes it from the event.

## Known limits

These are open. None has been fixed.

1. **KVS mock shape.** The tests mock KVS. The mock assumes a missing key comes back as undefined, and that a `FAIL_IF_EXISTS` conflict throws an error whose code or message contains CONFLICT or "already exists". Real KVS behavior was not checked. If a real conflict error looks different, the first run of an hour fails closed and is blocked.
2. **Counter race.** The first run of each hour creates the counter with `FAIL_IF_EXISTS`. Later runs in that hour read the count and then write it back plus one. Two runs at the same moment can both count as one, so a project could get more runs than its cap.
3. **Entry points not run.** The panel, the Rovo action and the trigger were tested by reading `src/index.ts`, not by running them. `src/index.ts` imports Forge packages without file extensions, which Node's test runner can't load, and `@forge/resolver` does not construct outside Forge.
4. **Forge bundler.** Files under `src/engine` import each other with `.ts` endings, and the engine was split into new files. Whether Forge's bundler accepts that was not checked.
5. **No real services yet.** There has been no `forge lint`, no real Jira site, no real KVS and no real target site.
6. **Rollback target recording.** `recordRollbackTarget` exists in the engine and is tested, but no panel, action or trigger calls it. Nothing in the app writes `rollback:<project>` yet, so Gate 3 holds until a record is added some other way.
7. **Alternate host check.** The scope doc lists "alternate host not serving" under the deploy check. It is not built.
8. **Rollback hook.** The rollback request and its hook are not built.
9. **Cache header rule.** No cache header check was built, because the spec names none.
10. **Old hourly counters.** Counters from past hours stay in KVS. Nothing deletes them.

## Contact

Questions can go to the Devpost project page (TODO) or to https://intergalacticunlimited.com/contact.

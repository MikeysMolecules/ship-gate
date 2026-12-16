# JUDGES.md

A short path through Ship Gate, meant to take about 5 minutes.

Please read this first: the app has not been deployed or installed anywhere yet. The steps below describe what the code does. Until a deploy happens, the fixtures and the tests are the parts you can run today.

## Before you start

| Item | Link |
|---|---|
| Install link | TODO (needs Michael's deploy yes) |
| Demo site | https://shipgate-isu.atlassian.net |
| Demo video | TODO (needs Michael's deploy yes) |

## Set up the project

1. Open the project's settings in Jira and find the Ship Gate settings page.
2. Click "Load demo config". It fills the target https://example.com/, the private path /admin, an hourly cap of 20 and the rollback target v1.2.3, taken from the good fixture. TODO (needs Michael's deploy yes) for the real demo site.
3. Tick "I own or may test this target", then click Save. Until this box is ticked and saved, Ship Gate refuses to probe and says so.
4. To record a rollback target another way, ask the Rovo agent to record one, for example "Record v1.2.3 as the rollback target". The record-rollback-target action uses the project from context.

## Try it on the issue panel

1. Open any Jira issue and find the Ship Gate panel.
2. The target field starts with https://example.com/. Leave it, or type another https URL on the allowlist in manifest.yml.
3. Click "Run Ship Gate".
4. The panel shows the verdict, the target, each check with PASS or FAIL and its evidence, any palette findings, and the proof hash.

The panel works without Rovo.

## Ask the Rovo agent

Ask: "Run Ship Gate on https://example.com/ for SG-1", using a real issue key from your site. The agent calls the run-gate action once and reports the verdict, each failed check and the proof hash.

If you name an issue you can't see, the action answers that it cannot see the issue and does not gate it.

You can also create an issue whose summary starts with `gate: https://`. The create trigger gates it at once.

## SHIP and HOLD in the fixtures

| Fixture | Verdict | Why |
|---|---|---|
| `good/` | SHIP | Every gate passes |
| `bad-color/` | HOLD | #ff00ff is off the brand palette |
| `bad-soft-404/` | HOLD | A missing path returns 200 |
| `bad-private-open/` | HOLD | /admin returns 200 to anonymous visitors |
| `bad-no-rollback/` | HOLD | No rollback target recorded for the project |
| `warn-referrer/` | SHIP, with a warning | Only Referrer Policy is missing, which is low severity |

To see these results locally:

```
npm ci
npm test
npm run typecheck
```

Each fixture has its own test in `test/fixtures.test.ts`.

## Codegeist category

The scope doc names the track "Apps for Software Teams" and the bonus "Best app with Atlassian MCP". It also says to tick Best Agents if the form allows more than one bonus box. These are intended choices and are not confirmed yet. This build has no rovo:mcp module.

Built by Intergalactic Services Unlimited. Michael York directed and owns the work, and AI agents wrote the code.

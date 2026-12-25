# JUDGES.md

A short path through Ship Gate, meant to take about 5 minutes.

The app is deployed to Forge production. Install it on your own Jira site with the install link below, or run the fixtures and tests locally.

## Before you start

| Item | Link |
|---|---|
| Install link | [Install Ship Gate on Jira](https://developer.atlassian.com/console/install/d6d5f2c9-0885-4e02-bbf3-0876cda9020b?signature=AYABeO6vEo8v5%2Bpy1jAGHS0gmlIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBlTijy%2F3EwsWVvsLwzrNB%2FgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDLNYRnQAbD%2B%2Fx%2B2dMgIBEIA7rjzYxLRwcmCJE6eFL3qOlHuNSqeLeC9viHhV8SBnfeZzc3c7yAdY4Lcce6N5VIQaVOAZtYNTdVojkDcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH4hIOGsKIeHTp72TmTiJhzAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMseqT96KXPI7vAPq7AgEQgDt2pVJFTtwbwW%2FnyRLnlKnWERaTiYJLhDvYoqDEn16Y6AGQwiEzRJbIKUngTuCIDlgr8vljDljGm3ao%2BQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAc8G0CFmN%2FFvsXvdJeLigZkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAztFolamSoQEu3gWb4CARCAO3X3JSMnaMNMmfCsLy%2F4T0xlhsAYkkUa1KixJvKHXfontJsEWZSBJWMF26m0Q%2BZl9VqXpv2KXat4BOE6AgAAAAAMAAAQAAAAAAAAAAAAAAAAAHGiX80eCh4SMoNpn7xM9Rz%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADI5cv2VmAelTgwFS7pbEFRUtP%2BAGGsmDmmdOHOeT5ym355ZtR6tmhBlnJpzqgyFxjaQIHA4tdPlW9XJqkuC9qorUZA%3D&product=jira) |
| Demo site | https://shipgate-isu.atlassian.net |
| Demo video | https://youtu.be/EUR3A3aeswk |

## Set up the project

1. Open the project's settings in Jira and find the Ship Gate settings page.
2. Click "Load demo config". It fills the target https://example.com/, the private path /admin, an hourly cap of 20 and the rollback target v1.2.3, taken from the good fixture.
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
| `bad-legal/` | HOLD | Signup, fonts, session replay, launch email, subscription checkout, and a public upload each miss a legal control |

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

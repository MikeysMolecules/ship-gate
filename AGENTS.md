# AGENTS.md

Instructions for AI coding agents and human contributors working in this repository.

## 1. Project overview

Ship Gate is a Forge app for Jira. It checks a live site before a release and stamps the Jira issue SHIP or HOLD, with the proof recorded on the issue.

The `README.md` must keep a plain-English explanation of the problem and the result near the top: zero unexplained jargon, zero public currency pricing, and zero client names.

## 2. Install, build, and test commands

Use these exact commands. Do not invent alternatives.

```bash
# Install
npm ci

# Type check
npm run typecheck

# Test (verified: 70 tests pass)
npm test
```

Demo fixtures live in `test/fixtures/`.

## 3. Fresh-build real-input smoke test

Before calling a change done, run the tool from a fresh clone or fresh build against real input, not only synthetic unit fixtures. A pass that uses only synthetic inputs does not count.

```bash
git clone https://github.com/MikeysMolecules/ship-gate.git && cd ship-gate
npm ci && npm run typecheck && npm test
# Install the app on a development Jira site and run it on a real issue pointing at a real live site; confirm the SHIP or HOLD verdict and proof
```

## 4. Off-world adversarial "break-it" pass

Run an adversarial pass on separate compute (a detached batch or free cloud runner), not interactively on the maintainer's machine. Cover, as relevant:

- Malformed, truncated, oversized, and wrong-type inputs
- Boundary values and size caps
- Regular expression denial of service (catastrophic backtracking)
- Prototype pollution (`__proto__`, `constructor`, `prototype` keys)
- Path traversal, command injection, and unsafe URL fetching

Every bug found gets a regression test in the test suite.

## 5. 3-layer prerelease security gate

Before any public launch or release, this project must pass a 3-layer security gate:

1. Layer 1: deterministic static analysis, secret and personal data scan, unsafe outbound request (SSRF) check, and dependency audit.
2. Layer 2: manual defensive code review of the source and the release diff.
3. Layer 3: live defensive endpoint check of the deployed site or API (TLS, security headers, CORS, method handling, error leakage). Read-only, with no exploit payloads.

A release passes only with no open HIGH or CRITICAL findings in any layer.

## 6. Hard security and hygiene rules

- Zero secrets, tokens, API keys, passwords, personal phone numbers, private emails, or client names in code, commits, docs, tests, or logs.
- Never force-push, and never rewrite published history.
- Never commit local work folders, proof folders, build output, or environment files.
- Promote any mistake caught twice from prose into a deterministic script, test, or CI check.
- Track test and build elapsed runtime as a first-class metric and report it with results.
- Any exception to a rule or finding must expire and carry both `approved_by=<name>` and `until=YYYY-MM-DD`. An exception missing either field, or past its date, is invalid.
- Keep changes small and scoped. Commit only the files the change needs.

# Ship Gate

A Forge app for Jira that holds a release until basic checks pass, then logs the verdict on the ticket.

Checks in this build: the page returns 200, it renders as HTML, five security headers, and a brand palette scan of the page and up to 8 same origin stylesheets. Any failed high or medium check means HOLD. Otherwise SHIP.

Three ways to run it:
1. The Ship Gate panel on any Jira issue. It works without Rovo.
2. The Ship Gate Rovo agent and its run-gate action.
3. Create an issue whose summary starts with `gate: https://...`.

Each run adds a comment and an issue property named `ship-gate-last-run` with a short proof hash.

Outbound requests go only to the hosts listed in manifest.yml and src/engine/gate.ts, over https, with a cap of 12 requests per run.

Tests: `npm test`.

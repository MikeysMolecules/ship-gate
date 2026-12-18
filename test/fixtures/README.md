# Demo fixtures

Each folder is one static demo site, served in tests by a fake fetch (no network). site.json holds the response headers, the status of a missing path, and the status of each private path. config.json holds the project, its private paths and the rollback record.

- good/: a good site. Every gate passes, so it SHIPs end to end through engine/index.ts.
- bad-color/: the page uses #ff00ff, which is off the brand palette. The palette check fails, so HOLD.
- bad-soft-404/: a missing path returns 200 instead of 404 (soft 404). Gate 3 fails, so HOLD.
- bad-private-open/: the private path /admin returns 200 to anonymous visitors. Gate 3 fails, so HOLD.
- bad-no-rollback/: no rollback target was recorded for the project. Gate 3 fails, so HOLD.
- warn-referrer/: only the low severity Referrer-Policy header is missing. It is a warning, so SHIP.
- bad-legal/: signup has no age check, the page loads Google Fonts and Hotjar, a launch email has no unsubscribe or postal address, a Stripe subscription button has no renewal terms, and a public upload has no DMCA agent. The legal checks fail, so HOLD.

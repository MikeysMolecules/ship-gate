# Changelog

- 2026-12-16 Step 1: per project hourly run cap (default 20, override with config:<project>.hourlyRunCap) in Forge KVS, key cap:<project>:<UTC hour>. Over the cap, a run returns a clear error, makes no outbound probes and logs no verdict. Added storage:app scope. npm test script changed to a glob because `node --test test/` fails on Node 24.

# Implementation and evidence ledger

## Delivered areas

- [x] Import the verified production snapshot into private GitHub version control.
- [x] Recover and review drawing tools; replace synthetic-candle placeholders.
- [x] Add all eight rectangle handles and preserve undo across chart remounts.
- [x] Add Objects management and migrate saved drawings by chart slot and symbol.
- [x] Review missing indicators, data availability, shared feed integration, and external caches.
- [x] Add a bounded declarative extension format without generated-code evaluation.
- [x] Implement persistent CLI jobs, cancellation, retries, activation, versions, and rollback.
- [x] Add the Build/Agents interface, provider choice, progress, previews, and notifications.
- [x] Keep optional agent availability independent of chart startup.
- [x] Add same-origin/Host-validated proxying to the isolated worker.
- [x] Add a separate source-change branch/pull-request path with isolated CI validation.
- [x] Add repeatable unit and real-browser checks to GitHub Actions.

## Reference observations

REA captured the running reference desktop application through its existing loopback CDP endpoint. Target inventory evidence: `ev_a917b2efb6fdd086fd67d3b59dd38557b3a9034b75759c2bde41cd8b84101e69`. Passive page observation: `ev_25c1fc9f1bcd5a621c83bb587e19608e624e55d424196f0db405f9f711ff3520`.

The observed app was version 0.1.10. It exposed grouped drawing flyouts, an Agents connection dialog, an indicator catalog, and a feedback dialog containing an idea input. Passive observations establish the visible UI, not its inaccessible backend implementation. The NQ feed was labeled delayed ten minutes; direct latest-candle equality with Gravity's Rithmic stream is not a valid comparison.

Raw captures and reference assets are private research and are not in this repository. The implementation reuses original Gravity work, independently specified behavior, and new tests.

## Executed checks

Two real Codex CLI jobs were exercised during implementation: an expandable rectangle package and a configurable EMA requested through the UI. Both reached ready, activated, and appeared in the browser; the EMA computed on the active chart's bars. Automated tests use fixtures and do not consume model quota.

Read-only source checks confirmed Cboe VXN/GVZ formats and CFTC NQ/GC market mappings. A FRED request timed out; unavailable behavior is covered. This is not a certification of every external provider's future availability or of every drawing's numerical equivalence to the reference.

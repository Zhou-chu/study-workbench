# ADR-029: One source for the browser-facing server route policy

**Status:** Accepted.

The split BFF and legacy Next adapters must agree on the reviewed common route table and request-target validation. Diverging copies made extensions harder to audit. Move the table, matcher, and read-origin check into a dependency-free module under `packages/session-core/src`. The session custody runtime remains a separate module. Build each server independently from the canonical sources, and bind both in the corresponding source-to-artifact inventory.

Each adapter selects a fixed route surface. The split adapter retains its approved workspace-view and client-capabilities GET operations; the legacy adapter does not gain these routes. Split request handling and legacy environment validation stay in their own gates. The shared matcher does not assign session authority or read request credentials. No browser code imports it.

Measure the shared policy once in BFF coverage and preserve the canonical source record through Sonar report assembly. Keep independent browser route corpora, legacy split-only exclusions, and actual artifact closure checks.

Both adapters also use the same outgoing header projection. Range and cache validators are download-only; Ask keeps its event-stream accept type and request body. The adapters still decide which authenticated access token or explicitly enabled native context (if any) is passed to the projection.

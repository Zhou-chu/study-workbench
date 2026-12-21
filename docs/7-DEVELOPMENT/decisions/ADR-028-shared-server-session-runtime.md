# ADR-028: Share the server session runtime

The legacy Next route and the split BFF previously maintained duplicate session
custody code. Share the unchanged TypeScript implementation in
`packages/session-core/src/index.ts`. Only the two server entrypoints may import
it. The Next wrapper retains its `server-only` guard; the standalone BFF ships
a compiled local module rather than looking up a workspace at runtime.

Both builds measure the canonical source. The BFF owns the shared implementation
in the strict coverage inventory so moving the code cannot remove it from the
gate. The legacy and split session tests continue exercising their entrypoints.
Archived evidence files and their immutable release pins are not migrated.

A source/runtime refactor is not a session-policy change and does not justify
deploying a new candidate without the normal browser, coverage and release gates.

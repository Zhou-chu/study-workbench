# ADR-027: Share the turn registry, not the adapters

The legacy Next frontend and V1 domain need the same turn lifecycle: duplicate
admission, retry/check ordering, stale response rejection and completion.
Keep that state machine in `@study/turn-core`, with no dependencies, I/O,
credential handling or platform imports. Each existing adapter retains its
validation, DTO ownership, server policy and operation ID source. This does
not change persisted data, dispatch semantics, or public contracts.

The Next build installs a physical copy using `npm ci --install-links` so the
standalone artifact does not depend on a sibling workspace symlink. Its build
receipt tracks the canonical local package and rejects stale installed copies.
V1 consumes the normal workspace package; its source manifest tracks the same
canonical implementation. Measure the shared source under the existing domain
coverage partition without changing any threshold.

Read-only reconciliation also shares parent matching and collision detection
in this package. The adapters still decide how to validate their projection,
interpret dispatch receipts, and prove the returned answer and citations.

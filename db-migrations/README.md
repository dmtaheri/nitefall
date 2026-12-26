# Versioned production migrations
The first approved migration run creates and records the baseline ledger (version
0). No existing application's table or data is changed by this registration.

Add files as `0001_short_description.sql`, `0002_...` in contiguous order.
Never edit, rename, delete or reorder an applied file, including its comments.
The SHA-256 checksum normalizes CRLF to LF so Windows and Git agree.

Supported statements only, with semicolons:
- `ALTER TABLE nitefall.reports ADD COLUMN new_optional_field TEXT;`
- `CREATE INDEX idx_example ON nitefall.reports(status, created_at);`

These are examples, not actual migrations. Nullable additions may only use the
listed built-in types: TEXT, BOOLEAN, INTEGER, BIGINT, UUID, TIMESTAMPTZ, DATE.
Only recognized existing application tables; whole-line -- comments allowed.
No destructive changes, new tables, UPDATE/DELETE, transaction commands,
functions, defaults, constraints, unique indexes or arbitrary SQL. New
migration classes require a reviewed, tested extension to the runner.

Test old and new application code against the expanded schema. Do not depend
on positional INSERTs/SELECT * data shapes. A code rollback does not downgrade
the database; the older code must tolerate additive changes. SQL in any other
path remains blocked by the deployment controller.

# Architecture

## Contracts

### Durable event envelope

The SQLite inbox persists only the fields needed to rehydrate and route an event:

- provider event ID
- connector ID
- connected-account ID
- Composio user/entity ID required to authorize tool execution
- target GBrain source ID as resolved at admission time
- object type and provider-owned object ID
- observed timestamp
- SHA-256 digest of the signed webhook bytes
- delivery state, attempts, and machine failure code

An exact replay returns `duplicate`. Reusing an event ID with a different digest returns `conflict`. The raw webhook and Gmail body are never columns in the state database.

The user/entity ID was added after the first synthetic slice. An empty legacy database is upgraded in place; a legacy database containing queued rows fails closed with `state_schema_upgrade_required:user_id` because those rows cannot be safely hydrated without their original Composio identity.

### Canonical record

Provider data is converted into a transport-neutral record with stable provider/account/object identity, occurrence and observation times, content digest, target source, Markdown, and provenance metadata. Slugs are deterministic:

```text
connectors/{connector}/{account}/{object-type}/{external-id}
```

The account component prevents identical Gmail IDs in different accounts from colliding.

### Source-locked sink

A sink is configured for exactly one GBrain source. It rejects records targeting another source before making an MCP call. The paired GBrain bearer token must also be bound to that source server-side; local equality is defense in depth, not an authorization substitute.

## Delivery lifecycle

1. Verify V3 headers and raw request bytes.
2. Validate the supported Gmail trigger and exact account route.
3. Commit the minimal envelope to SQLite.
4. Return HTTP 202 (`accepted`) or 200 (`duplicate`).
5. Claim the next pending/retryable event.
6. Fetch the Gmail object with the exact connected account ID.
7. Normalize with metadata-only retention unless body mode is explicit.
8. Upsert the deterministic slug with GBrain `put_page`.
9. Mark the event committed.

Provider and sink failures become `delivery_failed`; free-form error messages are never persisted. Retry scheduling/backoff and dead-letter policy are planned for the reconciliation stage.

Claims use an immediate SQLite transaction, so competing worker processes cannot claim the same pending event. A process interrupted after claiming leaves the event in `delivering`; it becomes claimable again after a five-minute stale lease. The attempt generation fences stale workers from completing a reclaimed event. GBrain's stable `(source_id, slug)` upsert makes the crash window after remote commit safe to replay.

SIGINT/SIGTERM stops new admissions and waits up to ten seconds for the HTTP server and active delivery to drain. It then force-closes HTTP connections and exits non-zero rather than hanging indefinitely or closing SQLite under an active worker.

## Known boundary

The trigger path is not sufficient for convergence. Polling triggers can be delayed or missed, and the current slice has no cursor/backfill implementation. A later stage must add periodic incremental and full reconciliation using the same canonical identity and sink contracts.

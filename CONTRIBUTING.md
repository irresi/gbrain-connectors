# Contributing

`gbrain-connectors` is experimental. Phase 1 has passed a bounded live canary but is not deployed as a long-running production connector; additional adapters follow only after the core record and sink contracts stabilize.

Every connector change must include synthetic tests for stable identity, replay/idempotency, source isolation, redacted errors, and failure recovery. Never contribute real provider payloads or personal data.

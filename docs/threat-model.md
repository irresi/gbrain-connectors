# Threat model

## Protected data

- Composio API keys and webhook secrets
- GBrain bearer tokens
- connected-account and personal source identifiers
- sender/recipient addresses, subjects, and message bodies
- webhook payloads and the runtime SQLite database

## Trust boundaries

1. The public webhook endpoint is untrusted until the raw-body signature, timestamp, and V3 envelope validate.
2. A connected-account ID is untrusted until it maps to an explicit configured source.
3. Provider content is untrusted data. It is never interpreted as an instruction by connector code.
4. The MCP endpoint is authenticated independently. The configured bearer must be source-bound by GBrain.

## Controls

- constant-time HMAC comparison
- five-minute replay window
- one-megabyte request limit
- durable idempotency with payload-conflict detection
- no default source route
- no raw payload in durable state
- metadata-only retention by default
- no provider error bodies in state, logs, or HTTP responses
- HTTPS-only remote GBrain MCP transport; plaintext HTTP is limited to loopback
- escaped email metadata and inert code blocks for opt-in message bodies
- absolute external state path
- synthetic fixture policy and secret scanning

## Residual risks

- SQLite is not encrypted by this project; protect the host filesystem and state path.
- Provider/account IDs remain in the state database because they are required for routing and rehydration.
- Metadata mode still writes subject, sender, recipient, timestamps, and labels to GBrain.
- A compromised source-bound GBrain token can modify that source.
- Webhook event-ID stability and retry behavior are not explicitly guaranteed in the public Composio guide; periodic reconciliation remains required.
- Retry backoff, dead-letter handling, tombstones, and cursor-based reconciliation are not yet implemented.
- Delivery is at-least-once. A stale five-minute claim may replay after a remote commit, so sink identity must remain idempotent.

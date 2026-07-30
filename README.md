# gbrain-connectors

Unofficial community connectors for bringing external data into [GBrain](https://github.com/garrytan/gbrain).

> [!WARNING]
> **Experimental / unofficial.** This project is being developed against a personal production deployment. Public APIs and stored-state formats may change without migration support until the first alpha release.

Phase 1 turns Composio-connected Gmail messages into source-isolated, provenance-preserving GBrain pages. It fills the maintained-runtime gap between GBrain's [deterministic collector recipes](https://github.com/garrytan/gbrain/blob/master/recipes/email-to-brain.md) and provider OAuth/event delivery.

## Current status

| Capability | State |
| --- | --- |
| Composio V3 webhook signature and replay-window verification | Implemented and synthetically tested |
| Durable SQLite inbox admission before HTTP acknowledgement | Implemented and synthetically tested |
| Exact connected-account → GBrain source routing | Implemented; unknown accounts fail closed |
| Gmail hydration through the pinned Composio tool contract | Live-verified with the signed user/entity ID plus exact connected account |
| Metadata-only normalization | Default and synthetically tested |
| Optional message-body retention | Implemented but opt-in |
| Source-locked GBrain MCP `put_page` sink | Live-verified with source-scoped write, read-back, and search |
| Duplicate replay, restart recovery, retry, and redacted errors | Synthetically tested |
| Trigger creation, incremental backfill, and reconciliation | Not implemented |
| Deletes/tombstones | Not implemented |
| Calendar or Airbyte | Roadmap only; no placeholder integration |

Do not interpret “live-verified” as “deployed.” The canary was bounded and manually invoked; no long-running worker, Composio trigger, or public webhook is running.

### Live canary evidence

On 2026-07-30, an operator-approved metadata-only canary queried at most three matching Gmail messages, hydrated one through Composio, wrote one deterministic page to the isolated `career-email` source, read it back, and found it through GBrain search. No Gmail body was written to GBrain, and no trigger or webhook configuration changed.

The source-scoped post-write read-back passed on GBrain 0.42.67. GBrain 0.42.56 returned a false `Page not found` verification error for the same source-scoped write path. Other GBrain versions have not yet been canary-tested.

## Reliability boundary

```mermaid
flowchart LR
  C[Composio Gmail trigger] -->|signed V3 webhook| V[Verify raw body + 5 min window]
  V -->|minimal routing envelope| I[(SQLite inbox)]
  I -->|acknowledged only after commit| A[HTTP 202]
  I --> W[Retryable worker]
  W -->|exact connected account| H[Composio Gmail hydrate]
  H --> N[Deterministic normalizer]
  N -->|exact source lock| G[GBrain MCP put_page]
```

The inbox stores event identity, account routing identity, Gmail object identity, timestamps, digests, state, attempts, and a machine-readable failure code. It does **not** store the webhook body or Gmail body. After a restart, the worker rehydrates the message by provider ID.

GBrain's public ingestion API does not currently provide a durable admission receipt; see [GBrain issue #3551](https://github.com/garrytan/gbrain/issues/3551). This connector therefore acknowledges webhooks after its own durable inbox commit, not after a GBrain write.

## Security defaults

- Raw webhook bytes are verified before JSON parsing.
- Signatures use the official `webhook-id.timestamp.raw-body` HMAC-SHA256 contract and a five-minute replay window.
- Unknown connected accounts never fall back to GBrain's `default` source.
- The sink rejects records whose target source differs from its configured source.
- Provider and GBrain errors are reduced to machine codes before persistence or HTTP responses.
- Gmail bodies are omitted unless `CONTENT_MODE=body` is explicitly set.
- Untrusted email metadata is Markdown-escaped; opt-in bodies render as inert code blocks.
- The Composio SDK runs with tracking disabled and a pinned Gmail tool version.
- GBrain bearer tokens require HTTPS except for an explicit loopback MCP endpoint.
- Runtime databases must use an absolute path outside the checkout.
- Fixtures and tests contain synthetic `.example.test` identities only.

See [SECURITY.md](SECURITY.md) and [docs/threat-model.md](docs/threat-model.md).

## Development

Requires [Bun](https://bun.sh/) 1.3.14. The current live-verified GBrain version is 0.42.67; 0.42.56 is known incompatible with this source-scoped write/read-back path.

```bash
bun install --frozen-lockfile
bun run check
```

The canonical gate runs Biome, TypeScript, 51 tests including disk-backed upgrade and synthetic E2E coverage, plus a Bun production build.

## Runtime configuration

Copy `.env.example` to your secret manager or deployment configuration. Do **not** commit a populated `.env`.

Required values:

- `COMPOSIO_API_KEY`
- `COMPOSIO_WEBHOOK_SECRET`
- `COMPOSIO_CONNECTED_ACCOUNT_ID`
- `GBRAIN_MCP_URL`
- `GBRAIN_API_TOKEN` — must be scoped by the GBrain deployment to the same source configured below
- `GBRAIN_SOURCE_ID`
- `CONNECTOR_STATE_PATH` — absolute path outside this repository

Optional values:

- `CONTENT_MODE=metadata` (default) or `body`
- `PORT=3000`
- `WORKER_INTERVAL_MS=1000`

Create a pure-DB GBrain source and a dedicated OAuth client bound to that source (replace the generic example name):

```bash
gbrain sources add connector-example --name "External connector" --no-federated
gbrain auth register-client connector-example \
  --grant-types client_credentials \
  --scopes "read write" \
  --source connector-example \
  --federated-read connector-example
gbrain serve --http --port 3131
```

Set `GBRAIN_MCP_URL` to the deployment's `/mcp` endpoint, obtain an access token for that dedicated client, and set `GBRAIN_SOURCE_ID=connector-example`. The connector intentionally does not send a caller-controlled source parameter: GBrain derives write authority from the authenticated client's server-side `source_id`.

Start the worker and webhook receiver:

```bash
bun run start
```

Endpoints:

- `POST /webhooks/composio`
- `GET /healthz`

Creating or changing a real Composio Auth Config, trigger, webhook exposure, OAuth scope, connected-account selection, or GBrain token is intentionally outside the repository automation and requires an operator checkpoint.

## Scope

`gbrain-connectors` owns transport verification, durable admission, provider hydration, deterministic normalization, retry, reconciliation boundaries, and source-safe GBrain delivery. It does not classify job-search outcomes or mutate career trackers; those domain decisions belong in downstream skills such as `career-ops`.

This project is not affiliated with or endorsed by GBrain or Composio.

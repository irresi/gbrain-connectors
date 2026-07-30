import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  ComposioGmailHydrator,
  createComposioToolExecutor,
} from "./connectors/composio/gmail/hydrator";
import {
  ComposioGmailIngress,
  GmailDeliveryWorker,
} from "./connectors/composio/gmail/pipeline";
import { HttpMcpToolClient } from "./gbrain/http-mcp-tool-client";
import { McpGbrainSink } from "./gbrain/mcp-gbrain-sink";
import { createWebhookHandler } from "./http/webhook-handler";
import { loadRuntimeConfig } from "./runtime/config";
import { drainWithDeadline } from "./runtime/shutdown";
import { SqliteEventLedger } from "./state/sqlite-event-ledger";

const config = loadRuntimeConfig(Bun.env);
mkdirSync(dirname(config.statePath), { recursive: true, mode: 0o700 });
const ledger = new SqliteEventLedger(config.statePath);
const routes = new Map([[config.connectedAccountId, config.gbrainSourceId]]);
const ingress = new ComposioGmailIngress({
  ledger,
  routes,
  secret: config.webhookSecret,
});
const hydrator = new ComposioGmailHydrator(
  createComposioToolExecutor(config.composioApiKey),
);
const gbrainClient = new HttpMcpToolClient({
  url: config.gbrainMcpUrl,
  bearerToken: config.gbrainApiToken,
});
const sink = new McpGbrainSink({
  client: gbrainClient,
  sourceId: config.gbrainSourceId,
});
const worker = new GmailDeliveryWorker({
  ledger,
  routes,
  hydrator,
  sinks: new Map([[config.gbrainSourceId, sink]]),
  contentMode: config.contentMode,
});
const webhookHandler = createWebhookHandler(ingress);

let activeDelivery: Promise<void> | null = null;
function scheduleDelivery(): void {
  if (activeDelivery !== null) return;
  activeDelivery = (async () => {
    const result = await worker.runOnce();
    if (result.status !== "idle") {
      console.info(
        JSON.stringify({ component: "worker", status: result.status }),
      );
    }
  })()
    .catch(() => {
      console.error(
        JSON.stringify({ component: "worker", status: "worker_loop_failed" }),
      );
    })
    .finally(() => {
      activeDelivery = null;
    });
}
const timer = setInterval(scheduleDelivery, config.workerIntervalMs);
scheduleDelivery();

timer.unref();
const server = Bun.serve({
  port: config.port,
  async fetch(request) {
    if (
      request.method === "GET" &&
      new URL(request.url).pathname === "/healthz"
    ) {
      return Response.json(
        { status: "ok" },
        { headers: { "cache-control": "no-store" } },
      );
    }
    return webhookHandler(request);
  },
});
console.info(
  JSON.stringify({
    component: "server",
    status: "listening",
    port: server.port,
  }),
);

let shutdownPromise: Promise<void> | null = null;
function shutdown(): Promise<void> {
  shutdownPromise ??= performShutdown();
  return shutdownPromise;
}

async function performShutdown(): Promise<void> {
  clearInterval(timer);
  const result = await drainWithDeadline({
    stopGracefully: () => server.stop(false),
    forceStop: () => server.stop(true),
    activeDelivery,
    timeoutMilliseconds: 10_000,
  });
  if (result === "forced") {
    console.error(
      JSON.stringify({ component: "runtime", status: "forced_shutdown" }),
    );
    process.exit(1);
  }
  ledger.close();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

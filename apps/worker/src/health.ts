import { createServer, type Server } from "node:http";

/** Minimal liveness/readiness endpoint for orchestrators. `ready` should check dependencies. */
export function startHealthServer(port: number, ready: () => Promise<boolean>): Server {
  const server = createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.url === "/health") return send(200, { status: "ok" });
    if (request.url === "/ready") {
      return void ready()
        .then((ok) => send(ok ? 200 : 503, { status: ok ? "ready" : "not ready" }))
        .catch(() => send(503, { status: "not ready" }));
    }
    send(404, { error: "not found" });
  });
  server.listen(port, "0.0.0.0");
  return server;
}

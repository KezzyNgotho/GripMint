import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chatRoute } from "./routes/chat.js";
import { transactionsRoute } from "./routes/transactions.js";
import { vaultRoute } from "./routes/vault.js";
import { operationsRoute } from "./routes/operations.js";
import { json } from "./routes/http.js";
import { startAutonomyLoop } from "./autonomy.js";

function serveDashboard(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const u = new URL(req.url || "/", "http://localhost");
  if (req.method !== "GET" || (u.pathname !== "/" && u.pathname !== "/index.html")) return false;
  const dashboard = path.resolve(process.cwd(), "apps/web/index.html");
  if (fs.existsSync(dashboard)) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(fs.readFileSync(dashboard));
  } else {
    json(res, 404, { ok: false, error: "dashboard not built; run the web workspace build" });
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type,authorization",
    });
    res.end();
    return;
  }

  try {
    if (serveDashboard(req, res)) return;
    if (await chatRoute(req, res)) return;
    if (await transactionsRoute(req, res)) return;
    if (await vaultRoute(req, res)) return;
    if (await operationsRoute(req, res)) return;
    json(res, 404, { ok: false, error: "route not found" });
  } catch (error: any) {
    json(res, 500, { ok: false, error: error?.message || "internal server error" });
  }
});

const port = Number(process.env.PORT || 8787);
server.listen(port, () => console.log(`agent-core listening on :${port}`));
startAutonomyLoop();

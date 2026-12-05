/**
 * Hermes broadcast worker — HTTP + WebSocket server (Assembly Bible
 * Phase 4, item 15).
 *
 * A small standalone service that runs on Hermes next to the API and the
 * relay. It speaks the same job API as the external worker orchestrator
 * (server/commercial/cloudWorker.js): GET /health, POST /v1/jobs,
 * GET /v1/jobs/:id, POST /v1/jobs/:id/stop, POST /v1/jobs/:id/control.
 * That is what lets server/commercial/cloudProvider.js treat Hermes as a
 * provider with no changes to the control plane's job contract.
 *
 * Auth: every /v1/* route needs `Authorization: Bearer
 * <HERMES_WORKER_API_TOKEN>` — a server-to-server token the API holds.
 * It is never sent to browsers. Camera ingest is a separate path: when a
 * browser-ingest job starts, the worker mints a short-lived, single-use
 * ingest ticket (same pattern as server/relay/sessionStore.js); the phone
 * opens /v1/jobs/:id/ingest?ticket=… and streams MediaRecorder chunks,
 * which are piped to the job's FFmpeg stdin. When that socket closes the
 * worker applies the disconnect fallback (standby slate after a grace
 * period) while cloud-hosted media jobs keep playing untouched.
 *
 * Run: `node server/hermes-worker.js` (see chatscream-worker.service).
 * The server is also importable so tests can bind it to an ephemeral port.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { WebSocketServer } from "ws";
import { createHermesWorker, HERMES_PROVIDER } from "./hermesWorkerJobs.js";

const INGEST_TICKET_TTL_MS = 120_000;

const readJsonBody = (req, limitBytes = 64 * 1024) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });
    req.on("error", reject);
  });

const sendJson = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
};

const hashToken = (token) => createHash("sha256").update(String(token || "")).digest("hex");

const safeEqual = (a, b) => {
  try {
    const x = Buffer.from(String(a || ""), "utf8");
    const y = Buffer.from(String(b || ""), "utf8");
    return x.length === y.length && timingSafeEqual(x, y);
  } catch {
    return false;
  }
};

const CONTROL_COMMANDS = new Set(["standby", "playlist-next", "switch-source"]);

export const createHermesWorkerServer = ({
  worker = createHermesWorker(),
  apiToken = process.env.HERMES_WORKER_API_TOKEN || "",
  host = process.env.HERMES_WORKER_HOST || "127.0.0.1",
  port = Number(process.env.HERMES_WORKER_PORT || 8788),
  publicBaseUrl = "",
  now = () => Date.now(),
} = {}) => {
  const ingestTickets = new Map(); // jobId -> { hash, expiresAt }
  const startedAt = now();
  let boundPort = port;

  const mintIngestTicket = (jobId) => {
    const ticket = randomUUID();
    ingestTickets.set(jobId, { hash: hashToken(ticket), expiresAt: now() + INGEST_TICKET_TTL_MS });
    return ticket;
  };

  const verifyIngestTicket = (jobId, ticket) => {
    const record = ingestTickets.get(jobId);
    if (!record || !ticket) return false;
    ingestTickets.delete(jobId); // single-use
    if (now() > record.expiresAt) return false;
    return safeEqual(hashToken(ticket), record.hash);
  };

  const authorized = (req) => {
    if (!apiToken) return false;
    const header = String(req.headers.authorization || "");
    const presented = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    return safeEqual(hashToken(presented), hashToken(apiToken));
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://worker.local");
      if (req.method === "GET" && url.pathname === "/health") {
        const jobs = worker.listJobs();
        sendJson(res, 200, {
          ok: true,
          provider: HERMES_PROVIDER,
          capacity: { running: jobs.filter((j) => j.state === "running" || j.state === "standby").length, total: jobs.length },
          uptimeMs: now() - startedAt,
        });
        return;
      }

      if (!url.pathname.startsWith("/v1/")) {
        sendJson(res, 404, { error: "Not found" });
        return;
      }
      if (!authorized(req)) {
        sendJson(res, 401, { error: "Invalid or missing worker API token." });
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/jobs") {
        const body = await readJsonBody(req);
        const job = worker.startJob({
          sessionId: body.sessionId,
          jobId: body.jobId,
          userId: body.userId,
          source: body.source,
          destinations: body.destinations,
          quality: body.output?.quality,
          bitrateKbps: body.output?.bitrateKbps,
          recording: body.recording,
          maxDurationSeconds: body.limits?.maxDurationSeconds,
        });
        const isIngest = job.source?.provider === "browser-ingest";
        const response = {
          provider: HERMES_PROVIDER,
          workerId: job.jobId,
          jobId: job.jobId,
          state: job.state,
          ingestUrl: isIngest
            ? `${publicBaseUrl || `ws://${host}:${boundPort}`}/v1/jobs/${encodeURIComponent(job.jobId)}/ingest`
            : null,
          ingestTicket: isIngest ? mintIngestTicket(job.jobId) : null,
          startedAt: job.startedAt,
        };
        sendJson(res, 201, response);
        return;
      }

      const jobMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)(\/(stop|control))?$/);
      if (jobMatch) {
        const jobId = decodeURIComponent(jobMatch[1]);
        const action = jobMatch[3];
        if (req.method === "GET" && !action) {
          const job = worker.getJob(jobId);
          if (!job) {
            sendJson(res, 404, { error: "Job not found." });
            return;
          }
          sendJson(res, 200, { provider: HERMES_PROVIDER, ...job });
          return;
        }
        if (req.method === "POST" && action === "stop") {
          const job = worker.stopJob(jobId);
          if (!job) {
            sendJson(res, 404, { error: "Job not found." });
            return;
          }
          sendJson(res, 200, { provider: HERMES_PROVIDER, stopped: true, ...job });
          return;
        }
        if (req.method === "POST" && action === "control") {
          const body = await readJsonBody(req);
          const command = body.command || body;
          if (!command || !CONTROL_COMMANDS.has(String(command.type))) {
            sendJson(res, 400, { error: "Unsupported control command." });
            return;
          }
          try {
            const job = worker.controlJob(jobId, command);
            if (!job) {
              sendJson(res, 404, { error: "Job not found." });
              return;
            }
            sendJson(res, 200, { provider: HERMES_PROVIDER, ...job });
          } catch (error) {
            sendJson(res, 400, { error: error.message });
          }
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      const status = /required|Unsupported|must|needs/.test(error.message || "") ? 400 : 500;
      sendJson(res, status, { error: error.message || "Worker request failed." });
    }
  });

  const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 * 1024 });

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url || "/", "http://worker.local");
    const match = url.pathname.match(/^\/v1\/jobs\/([^/]+)\/ingest$/);
    if (!match) {
      ws.close(1008, "Unsupported WebSocket path");
      return;
    }
    const jobId = decodeURIComponent(match[1]);
    const ticket = url.searchParams.get("ticket") || "";
    if (!verifyIngestTicket(jobId, ticket)) {
      ws.close(4401, "Invalid or expired ingest ticket.");
      return;
    }
    const job = worker.getJob(jobId);
    if (!job || (job.source?.provider !== "browser-ingest" && job.source?.type !== "browser-ingest")) {
      ws.close(1008, "Job is not a browser-ingest job.");
      return;
    }
    worker.noteIngestConnected(jobId);
    ws.on("message", (data) => {
      if (typeof data === "string") return; // binary media only
      worker.writeIngest(jobId, data);
    });
    ws.on("close", () => worker.noteIngestDisconnected(jobId));
    ws.on("error", () => worker.noteIngestDisconnected(jobId));
  });

  const listen = () =>
    new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(port, host, () => {
        server.removeListener("error", rejectListen);
        const address = server.address();
        if (address && typeof address === "object") boundPort = address.port;
        resolveListen(address);
      });
    });

  const close = () =>
    new Promise((resolveClose) => {
      wss.close(() => server.close(() => resolveClose()));
    });

  return { server, wss, worker, listen, close, mintIngestTicket };
};

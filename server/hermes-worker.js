/**
 * Hermes broadcast worker entrypoint.
 *
 * Run on Hermes as its own process (see chatscream-worker.service):
 *   HERMES_WORKER_API_TOKEN=<server-to-server token> node server/hermes-worker.js
 *
 * Env:
 *   HERMES_WORKER_API_TOKEN  required — Bearer token the API presents.
 *   HERMES_WORKER_PORT       default 8788 (loopback by default).
 *   HERMES_WORKER_HOST       default 127.0.0.1.
 *   HERMES_WORKER_DIR        job work dir (recordings, playlists).
 *   HERMES_WORKER_MEDIA_DIR  local media dir for playlist files.
 *   HERMES_WORKER_ALLOW_FILE_OUTPUTS=true  local validation only.
 */
import { createHermesWorkerServer } from "./commercial/hermesWorkerServer.js";

const token = String(process.env.HERMES_WORKER_API_TOKEN || "").trim();
if (!token) {
  console.error(
    "HERMES_WORKER_API_TOKEN is required. Refusing to start the Hermes worker without it.",
  );
  process.exit(1);
}

const { listen } = createHermesWorkerServer({ apiToken: token });

try {
  const address = await listen();
  console.log(
    `Hermes broadcast worker listening on http://${address.address}:${address.port} (provider: hermes)`,
  );
} catch (error) {
  console.error("Failed to start the Hermes broadcast worker:", error);
  process.exit(1);
}

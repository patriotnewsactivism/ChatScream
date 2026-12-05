/**
 * wsHeartbeat — server-side WebSocket liveness (Assembly Bible Phase 5,
 * item 18).
 *
 * A dead peer (crashed tab, severed network, half-open socket) otherwise
 * holds its session, FFmpeg processes, and rate-limit budget forever.
 * The server pings every `intervalMs` and terminates sockets that miss
 * `missedPongs` replies in a row. Works with the `ws` package (ping/pong
 * frames); the browser client answers pongs automatically.
 */

export const createHeartbeat = (wss, { intervalMs = 30_000, missedPongs = 2 } = {}) => {
  const timer = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) {
        ws.__heartbeatMisses = (ws.__heartbeatMisses || 0) + 1;
        if (ws.__heartbeatMisses >= missedPongs) {
          try { ws.terminate(); } catch {}
          return;
        }
      } else {
        ws.__heartbeatMisses = 0;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    });
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  /** Mark a socket alive on pong; call from the server's pong handler. */
  const onPong = (ws) => {
    ws.isAlive = true;
    ws.__heartbeatMisses = 0;
  };

  /** Track a freshly accepted socket (alive until proven otherwise). */
  const track = (ws) => {
    ws.isAlive = true;
    ws.__heartbeatMisses = 0;
    ws.on('pong', () => onPong(ws));
  };

  const stop = () => clearInterval(timer);

  return { track, onPong, stop };
};

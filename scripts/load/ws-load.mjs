#!/usr/bin/env node
/**
 * WebSocket relay load test (item 26).
 *
 * Opens N concurrent connections to /ws/signal/:roomId on a target API
 * host, sends messages from each, and measures connect latency plus the
 * time for a message to be relayed back to a peer in the same room.
 * Uses the Node 22 global WebSocket client — no extra dependency.
 *
 * RUN AGAINST STAGING ONLY (default http://127.0.0.1:18787). Never point
 * this at production: it opens dozens of sockets and hammers the relay.
 *
 * Usage:
 *   node scripts/load/ws-load.mjs [--url ws://127.0.0.1:18787]
 *     [--connections 50] [--duration 30] [--messages 5]
 *
 * Exit 0 when every threshold in load-config.mjs passes, 1 otherwise.
 */
import { randomUUID } from 'node:crypto';
import { LOAD_DEFAULTS, evaluateResults } from './load-config.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const baseUrl = arg('--url', 'ws://127.0.0.1:18787');
const connections = Number(arg('--connections', String(LOAD_DEFAULTS.connections)));
const durationSeconds = Number(arg('--duration', String(LOAD_DEFAULTS.durationSeconds)));
const messagesPerConnection = Number(arg('--messages', String(LOAD_DEFAULTS.messagesPerConnection)));
const roomId = `load-${randomUUID()}`;

if (!Number.isFinite(connections) || connections < 1 || connections > 1000) {
  console.error('connections must be between 1 and 1000');
  process.exit(2);
}

const connectMs = [];
const roundTripMs = [];
let failed = 0;
let attempted = 0;
const pending = new Map(); // message id -> sent timestamp

function connectOne(index) {
  return new Promise((resolve) => {
    attempted++;
    const started = Date.now();
    let ws;
    try {
      ws = new WebSocket(`${baseUrl}/ws/signal/${roomId}`);
    } catch {
      failed++;
      resolve();
      return;
    }
    const timeout = setTimeout(() => {
      failed++;
      try { ws.close(); } catch { /* already closed */ }
      resolve();
    }, 10000);
    ws.onopen = () => {
      clearTimeout(timeout);
      connectMs.push(Date.now() - started);
      let sent = 0;
      const sendNext = () => {
        if (sent >= messagesPerConnection) {
          setTimeout(() => { try { ws.close(); } catch { /* closed */ } resolve(); }, 200);
          return;
        }
        const id = `${index}-${sent}-${randomUUID()}`;
        pending.set(id, Date.now());
        try {
          ws.send(JSON.stringify({ type: 'load-ping', id, from: index }));
        } catch {
          failed++;
          resolve();
          return;
        }
        sent++;
        setTimeout(sendNext, Math.max(50, Math.floor((durationSeconds * 1000) / messagesPerConnection)));
      };
      sendNext();
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg && typeof msg.id === 'string' && pending.has(msg.id)) {
          roundTripMs.push(Date.now() - pending.get(msg.id));
          pending.delete(msg.id);
        }
      } catch { /* non-JSON relay traffic is not a load ping */ }
    };
    ws.onerror = () => {
      clearTimeout(timeout);
      failed++;
      resolve();
    };
    ws.onclose = () => resolve();
  });
}

console.log(
  `ws-load: ${connections} connections x ${messagesPerConnection} messages to ${baseUrl} room ${roomId}`,
);
const workers = Array.from({ length: connections }, (_, i) => connectOne(i));
await Promise.all(workers);
// Anything still pending never came back through the relay: count it.
failed += pending.size;
const result = evaluateResults({ attempted, failed, connectMs, roundTripMs });
console.log(JSON.stringify({ ...result.summary, failures: result.failures }, null, 2));
if (!result.pass) {
  console.error(`ws-load: FAIL\n${result.failures.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('ws-load: PASS');

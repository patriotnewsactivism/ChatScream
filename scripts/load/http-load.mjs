#!/usr/bin/env node
/**
 * HTTP load test for /api/health (item 26). Same rules as ws-load.mjs:
 * staging only, never production.
 *
 * Usage:
 *   node scripts/load/http-load.mjs [--url http://127.0.0.1:18787]
 *     [--connections 50] [--requests 200]
 *
 * Exit 0 when thresholds pass, 1 otherwise.
 */
import { LOAD_DEFAULTS, evaluateResults } from './load-config.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const baseUrl = arg('--url', 'http://127.0.0.1:18787');
const connections = Number(arg('--connections', String(LOAD_DEFAULTS.connections)));
const requests = Number(arg('--requests', '200'));

async function oneRequest() {
  const started = Date.now();
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return { ms: Date.now() - started, ok: false };
    await res.text();
    return { ms: Date.now() - started, ok: true };
  } catch {
    return { ms: Date.now() - started, ok: false };
  }
}

console.log(`http-load: ${requests} requests, ${connections} concurrent, to ${baseUrl}/api/health`);
const httpMs = [];
let failed = 0;
let done = 0;
const workers = Array.from({ length: connections }, async () => {
  while (done < requests) {
    done++;
    const r = await oneRequest();
    httpMs.push(r.ms);
    if (!r.ok) failed++;
  }
});
await Promise.all(workers);
const result = evaluateResults({ attempted: httpMs.length, failed, connectMs: [], roundTripMs: [], httpMs });
console.log(JSON.stringify({ ...result.summary, failures: result.failures }, null, 2));
if (!result.pass) {
  console.error(`http-load: FAIL\n${result.failures.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('http-load: PASS');

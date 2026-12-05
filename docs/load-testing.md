# Load testing

## Rules

- **Staging only.** Every command below defaults to
  `http://127.0.0.1:18787` (the staging container). Never point a load
  test at production — it opens dozens of sockets and hammers the relay
  on purpose.
- **No new dependencies.** Both scripts use Node 22 built-ins (global
  `WebSocket`, `fetch`).
- **Thresholds are a gate, not a benchmark.** They live in
  `scripts/load/load-config.mjs` and are asserted by
  `tests/load/load-thresholds.test.ts`. Change a threshold only with a
  reason in the commit message.

## Thresholds (`LOAD_DEFAULTS`)

| Metric | Limit |
| --- | --- |
| WebSocket connect p95 | < 2000 ms |
| Relayed message round-trip p95 | < 500 ms |
| `/api/health` p95 | < 500 ms |
| Failure rate (connections / messages / requests) | < 1% |

Note the strictness at small scale: 1 failure in a 50-connection run is
2%, which fails the gate by design. If a single flaky connection is
acceptable at that scale, raise the connection count, don't loosen the
rate.

## WebSocket relay load

Opens N concurrent connections to `/ws/signal/:roomId` on the target,
sends messages from each, and measures connect latency plus the time for
a message to be relayed back to a peer in the same room:

```bash
# Against a running staging container:
node scripts/load/ws-load.mjs --url ws://127.0.0.1:18787 \
  --connections 50 --duration 30 --messages 5
```

Exit 0 when every threshold passes, 1 otherwise, with a JSON summary
(`attempted`, `failed`, `failureRate`, `connect`/`roundTrip` p50/p95/p99/max).

Scale table (single Hermes host; confirm on staging before trusting):

| Connections | What it proves |
| --- | --- |
| 10 | Smoke: the relay path works at all under concurrency |
| 50 | Default gate: a small show's worth of guest/director peers |
| 200 | Stress: watch CPU/memory on the host while it runs |
| 500+ | Only with the host owner watching; stop at the first threshold breach |

## HTTP load

```bash
node scripts/load/http-load.mjs --url http://127.0.0.1:18787 \
  --connections 50 --requests 200
```

Same thresholds for the HTTP leg (`/api/health` p95 < 500 ms, failure
rate < 1%).

## What this does NOT cover

- RTMP ingest / FFmpeg encode load (that path needs a real encoder
  pushing to the relay; the harness in `tests/media/` covers frame/audio
  behaviour in-process, not encode throughput).
- Sustained multi-hour soak (the acceptance checklist's 2h/6h live
  broadcasts are the soak test; this is a 30-second gate).
- Real-world network conditions (packet loss, mobile radios) — that is
  what the physical-device pass is for (`docs/device-testing.md`).

## Still owed

No load test has been run at scale yet — not against staging (no staging
container exists in this environment) and never against production.

What HAS been run (Dec 5, 2026, this dev VM, local API in
`IDENTITY_STORAGE_MODE=local` on port 18787 — client and server sharing
1.5 CPUs, so treat the numbers as a smoke signal, not a benchmark):

- `ws-load` 10 connections x 3 messages: **PASS** — connect p95 700 ms,
  round-trip p95 84 ms, 30/30 messages relayed, 0 failures.
- `http-load` 10 concurrent x 50 requests (warm server): **PASS**.
- `http-load` 10 concurrent x 50 requests (cold server, first run):
  **FAIL** — HTTP p95 611 ms vs the 500 ms gate (warm-up cost).
- `http-load` 50 concurrent x 200 requests: **FAIL** — HTTP p95 1478 ms.
  Unresolved whether that is the server or the load client starving on
  the same 1.5 CPUs. The 50-connection gate is therefore **unproven** and
  must be re-run on a real staging host before anyone claims it passes.
  Do not loosen the threshold to fit this VM.

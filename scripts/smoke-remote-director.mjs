// Run after npm run build. Uses a disposable Studio and the real relay, never a live room.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from '@playwright/test';
import { WebSocket, WebSocketServer } from 'ws';
import { createDirectorToken, revokeDirectorTokens } from '../server/directorAuth.js';
import { attachDirectorPeer } from '../server/directorRelay.js';

const room = 'local-director-smoke';
const issued = createDirectorToken('fixture-owner', room);
const app = express();
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
app.use(express.static(dist));
app.get('/director', (_req, res) => res.sendFile(dist + 'index.html'));
const server = createServer(app);
const sockets = new WebSocketServer({ server, path: '/ws/director/' + room });
sockets.on('connection', (peer, request) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  attachDirectorPeer(peer, room, url.searchParams.get('token'));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, host;
try {
  browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => route.abort());
  await page.goto(origin + '/director?' + new URLSearchParams({ room, token: issued.token }));
  await page.getByText('Relay connected · waiting for Studio').waitFor();
  assert.ok(await page.getByRole('button', { name: 'TAKE preview to Program' }).isDisabled());

  const state = {
    directorVersion: 2, isStreaming: false, locked: false, sceneName: 'Opening',
    programSceneId: 'opening', previewSceneId: null,
    scenes: [{ id: 'opening', name: 'Opening' }, { id: 'desk', name: 'News Desk' }],
    layout: 'FULL_CAM', layouts: ['FULL_CAM', 'PIP'],
    audio: { mic: { muted: false, gain: 1 } },
    graphics: { lowerThird: false, scoreboard: false, timer: false },
    captionsSupported: true, captionsOn: false, videoReady: true, bufferedSeconds: 18,
    rundown: { status: 'running', segment: 'Introduction' },
    avatarLayout: 'duo',
    avatarListening: { shared: true, micAnchorId: 'marcus' },
    avatars: [{ id: 'marcus', name: 'Marcus', muted: false, gain: 0.75, cued: false }],
    sourceSceneId: 'desk',
    sources: [{ id: 'host-cam', name: 'Host camera', kind: 'camera', landscape: { x: 0, y: 0, width: 1, height: 1 }, portrait: null,
      color: { brightness: 1, contrast: 1, saturation: 1 } }],
  };
  const commands = [];
  host = new WebSocket(origin.replace('http:', 'ws:') + '/ws/director/' + room + '?token=' + issued.hostToken);
  const publish = () => host.send(JSON.stringify({ type: 'director:state', state }));
  host.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type !== 'director:command') return;
    const command = msg.command;
    commands.push(command);
    if (command.type === 'select-scene') state.previewSceneId = command.sceneId;
    if (command.type === 'take') {
      state.programSceneId = state.previewSceneId;
      state.sceneName = 'News Desk';
      state.previewSceneId = null;
    }
    if (command.type === 'set-audio') state.audio[command.channel].muted = command.muted;
    if (command.type === 'set-graphic') state.graphics[command.graphic] = command.visible;
    if (command.type === 'avatar-audio') state.avatars[0].muted = command.mute;
    if (command.type === 'avatar-floor') {
      state.avatars[0].cued = command.avatarId === 'marcus';
      state.avatars[0].muted = command.avatarId !== 'marcus';
    }
    if (command.type === 'source-frame') state.sources[0][command.format] = command.rect;
    if (command.type === 'source-color') state.sources[0].color = command.color;
    publish();
  });
  await once(host, 'open');
  publish();
  await page.getByText('Studio connected', { exact: true }).waitFor();
  await page.getByLabel('Cue a scene').selectOption('desk');
  await page.getByText('Preview cue: News Desk').waitFor();
  assert.match(await page.getByLabel('Studio status').innerText(), /Program: Opening/);
  await page.getByRole('button', { name: 'TAKE preview to Program' }).click();
  await page.getByText('Program: News Desk', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Mute Mic', exact: true }).click();
  await page.getByRole('button', { name: 'Unmute Mic', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Show lower third' }).click();
  await page.getByRole('button', { name: 'Hide lower third' }).waitFor();
  await page.getByRole('button', { name: 'Mute Marcus', exact: true }).click();
  await page.getByRole('button', { name: 'Unmute Marcus', exact: true }).waitFor();
  await page.getByText(/Shared listening enabled in Studio/).waitFor();
  await page.getByText('Host mic input', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Give Marcus the floor', exact: true }).click();
  await page.getByText('Cued', { exact: true }).waitFor();
  await page.getByLabel('Width %', { exact: true }).fill('70');
  await page.getByLabel('Left %', { exact: true }).fill('10');
  await page.getByRole('button', { name: 'Apply frame to Program' }).click();
  await page.getByText(/Sent: apply landscape frame/).waitFor();
  await page.getByLabel('Saturation %', { exact: true }).fill('80');
  await page.getByRole('button', { name: 'Apply color to Program' }).click();
  await page.getByText(/Sent: apply source color/).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Save 30s clip' }).isDisabled());
  await page.getByRole('button', { name: 'Save 15s clip' }).click();
  await page.getByText(/Sent: save 15s replay/).waitFor();
  await page.waitForFunction(() => document.documentElement.scrollWidth === innerWidth);
  state.locked = true;
  publish();
  await page.getByText(/Studio is locked/).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Unmute Mic', exact: true }).isDisabled());
  assert.deepEqual(commands.filter((command) => command.type !== 'ping'), [
    { type: 'select-scene', sceneId: 'desk' },
    { type: 'take' },
    { type: 'set-audio', channel: 'mic', muted: true },
    { type: 'set-graphic', graphic: 'lowerThird', visible: true },
    { type: 'avatar-audio', avatarId: 'marcus', mute: true },
    { type: 'avatar-floor', avatarId: 'marcus' },
    { type: 'source-frame', sceneId: 'desk', sourceId: 'host-cam', format: 'landscape', rect: { x: 0.1, y: 0, width: 0.7, height: 1 } },
    { type: 'source-color', sceneId: 'desk', sourceId: 'host-cam', color: { brightness: 1, contrast: 1, saturation: 0.8 } },
    { type: 'save-clip', seconds: 15 },
  ]);
  revokeDirectorTokens('fixture-owner', room);
  await page.getByRole('button', { name: 'Reconnect' }).waitFor({ timeout: 12_000 });
  assert.ok(await page.getByRole('button', { name: 'Unmute Mic', exact: true }).count() === 0);
  console.log('Director browser smoke passed: mobile layout, relay vs. Studio, Preview/TAKE, audio, avatars, frame and color commands, graphics, replay limits, lock and revocation.');
} finally {
  host?.close();
  await browser?.close();
  for (const peer of sockets.clients) peer.terminate();
  sockets.close();
  server.close();
}

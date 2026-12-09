#!/usr/bin/env node
// Renders the grid's replay as a short video: node clip/render.mjs [--hours 24] [--seconds 20] [--fps 24] [--out file.mp4]
// Opens the local grid page in headless Chrome, asks it for one frame at a time (window.__city.clipFrame) and pipes the
// frames into ffmpeg. Read-only like the page itself: it only talks to the grid server on this machine.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const hours = +arg('hours', 24), seconds = +arg('seconds', 20), fps = +arg('fps', 24);
const width = +arg('width', 1280), height = +arg('height', 720);
const url = arg('url', 'http://127.0.0.1:9130/');
const out = resolve(arg('out', 'grid-clip.mp4'));
const gl = arg('gl', 'metal');                   // 'metal' uses the Mac's GPU; 'swiftshader' is the slow software fallback
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FFMPEG = process.env.FFMPEG || '/opt/homebrew/bin/ffmpeg';
const log = (...a) => console.error('[clip]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const profile = mkdtempSync(join(tmpdir(), 'grid-clip-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${width},${height}`,
  '--force-device-scale-factor=1', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ...(gl === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=metal']),
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let ffmpeg = null;
const cleanup = () => { try { chrome.kill('SIGKILL'); } catch {} try { ffmpeg?.kill('SIGKILL'); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} };
process.on('exit', cleanup);
const fail = msg => { log(msg); process.exit(1); };
const watchdog = setTimeout(() => fail('gave up after 20 minutes'), 20 * 60e3);

// Chrome prints the DevTools address on stderr once it is listening.
const port = await new Promise((res, rej) => {
  let buf = '';
  chrome.stderr.on('data', d => { buf += d; const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) res(+m[1]); });
  chrome.on('exit', c => rej(new Error('Chrome exited early (' + c + ')')));
  setTimeout(() => rej(new Error('Chrome did not start')), 20e3);
}).catch(e => fail(e.message));

const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('DevTools socket failed')); });
let seq = 0; const waiting = new Map();
ws.onmessage = ev => { const m = JSON.parse(ev.data); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } };
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async expression => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

try {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  // The city is ready once every area has its buildings and the streets are laid.
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    await sleep(500);
    ready = await evaluate(`!!(window.__city && window.__city.districts.size && window.__city.agents.size && window.__city.railLen)`).catch(() => false);
  }
  if (!ready) throw new Error('the grid page did not finish loading at ' + url);
  await sleep(1500);
  const info = await evaluate(`window.__city.startClip(${JSON.stringify({ hours, seconds, fps })})`);
  log(`rendering ${info.frames} frames at ${info.width}x${info.height}`);

  mkdirSync(dirname(out), { recursive: true });
  ffmpeg = spawn(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '28', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'inherit'] });
  const done = new Promise((res, rej) => ffmpeg.on('exit', c => c === 0 ? res() : rej(new Error('ffmpeg failed (' + c + ')'))));
  const t0 = Date.now();
  for (let i = 0; i < info.frames; i++) {
    const data = await evaluate('window.__city.clipFrame()');
    if (!data) throw new Error('the page stopped producing frames at ' + i);
    const jpg = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
    if (!ffmpeg.stdin.write(jpg)) await new Promise(r => ffmpeg.stdin.once('drain', r));
    if (i % 60 === 59) log(`${i + 1}/${info.frames} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  ffmpeg.stdin.end();
  await done; ffmpeg = null;
  log(`wrote ${out} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  console.log(out);
  clearTimeout(watchdog);
  process.exit(0);
} catch (e) { fail(e.message); }

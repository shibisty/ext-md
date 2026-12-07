// Regenerates the README screenshots (docs/screenshots/*.png) from the real
// extension: builds nothing itself, expects dist/chrome (npm run build:chrome).
// The demo page and its pictures are generated here — no third-party content.
//   node scripts/screenshots.mjs        (CHROMIUM_PATH=… to pick a browser)
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const EXT = join(root, 'dist/chrome');
const OUT = join(root, 'docs/screenshots');
const FIX = join(root, 'tests/fixtures');
mkdirSync(OUT, { recursive: true });

// name, width, height, type, palette (sky top, sky bottom, sun, far hills, near hills)
const PICTURES = [
  ['sunrise-valley.jpg', 1600, 1067, 'image/jpeg', ['#27345f', '#f6a56b', '#ffe9b0', '#6a4c7d', '#2b2440']],
  ['green-hills.jpg', 1280, 853, 'image/jpeg', ['#7fc4ee', '#e4f4fb', '#ffffff', '#5fa868', '#2f6b3f']],
  ['desert-noon.png', 1200, 800, 'image/png', ['#f2b260', '#fde7b8', '#fff7dc', '#c9713d', '#7a3b22']],
  ['night-lake.webp', 1920, 1080, 'image/webp', ['#0b1030', '#34407e', '#e8ecff', '#1d2a57', '#0a0f25']],
  ['autumn-ridge.jpg', 1024, 683, 'image/jpeg', ['#f3d9a4', '#fbeed3', '#fff4d6', '#c96a2b', '#6b2f1a']],
  ['coast-evening.jpg', 800, 1200, 'image/jpeg', ['#3b2a63', '#f08a7b', '#ffd2a6', '#24507a', '#102a44']],
  ['logo-mark.png', 256, 256, 'image/png', ['#1e293b', '#334155', '#f59e0b', '#475569', '#0f172a']],
  ['hero-banner.webp', 2400, 900, 'image/webp', ['#134e4a', '#99f6e4', '#fef9c3', '#0f766e', '#042f2e']],
];

const files = new Map();
const server = createServer((req, res) => {
  const url = (req.url ?? '/').split('?')[0];
  if (url === '/' ) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  } else if (url === '/blank') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>blank</title>');
  } else if (files.has(url)) {
    const f = files.get(url);
    res.writeHead(200, { 'content-type': f.type });
    res.end(f.body);
  } else if (url.startsWith('/seg/') || url === '/media/trailer.mp4') {
    const name = url === '/media/trailer.mp4' ? 'h264-elst.mp4' : url.slice(5).replace('~', '.');
    res.writeHead(200, { 'content-type': url.startsWith('/seg/') ? 'application/octet-stream' : 'video/mp4' });
    res.end(readFileSync(join(FIX, name)));
  } else res.writeHead(404).end();
});

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Landscapes — demo gallery</title>
<style>
  body { font: 16px system-ui, sans-serif; margin: 0; background: #f5f2ea; color: #222; }
  header { height: 220px; background: url(/photos/hero-banner.webp) center/cover; display: flex; align-items: end; }
  header h1 { margin: 0; padding: 16px 28px; color: #fff; text-shadow: 0 1px 6px #0008; }
  main { padding: 24px 28px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
  main img, main video { width: 100%; height: 190px; object-fit: cover; border-radius: 8px; display: block; }
  .brand { position: absolute; top: 14px; right: 20px; width: 44px; height: 44px; border-radius: 10px; }
</style></head><body>
<header><h1>Landscapes</h1></header><img class="brand" src="/photos/logo-mark.png" alt="">
<main>
${PICTURES.filter((p) => !/hero|logo/.test(p[0])).map((p) => `<img src="/photos/${p[0]}" alt="">`).join('\n')}
<video src="/media/trailer.mp4" muted></video>
<video id="stream" muted></video>
</main>
<script>
  // A stream video the way big sites play it: MediaSource + appendBuffer.
  const ms = new MediaSource();
  document.getElementById('stream').src = URL.createObjectURL(ms);
  ms.addEventListener('sourceopen', async () => {
    const feed = async (file, mime, part) => {
      const sb = ms.addSourceBuffer(mime);
      const all = new Uint8Array(await (await fetch('/seg/' + file.replace('.', '~'))).arrayBuffer());
      const end = Math.floor(all.length * part);
      for (let o = 0; o < end; o += 17000) {
        sb.appendBuffer(all.subarray(o, Math.min(end, o + 17000)));
        await new Promise((r) => sb.addEventListener('updateend', r, { once: true }));
      }
    };
    await Promise.all([feed('vp9.webm', 'video/webm; codecs="vp9"', 0.67), feed('opus.webm', 'audio/webm; codecs="opus"', 0.67)]);
    window.streamDone = true;
  }, { once: true });
</script></body></html>`;

await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = mkdtempSync(join(tmpdir(), 'mg-shots-'));
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
  deviceScaleFactor: 2,
  locale: 'en-US',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--lang=en-US'],
});

try {
  // 1. Paint the demo pictures on a canvas and hand them to the server.
  const painter = await context.newPage();
  await painter.goto(`${origin}/blank`);
  for (const [name, w, h, type, pal] of PICTURES) {
    const dataUrl = await painter.evaluate(([w, h, type, pal, seed]) => {
      const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const g = c.getContext('2d');
      let s = seed;
      const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      const sky = g.createLinearGradient(0, 0, 0, h * 0.75);
      sky.addColorStop(0, pal[0]); sky.addColorStop(1, pal[1]);
      g.fillStyle = sky; g.fillRect(0, 0, w, h);
      const sx = w * (0.25 + rnd() * 0.5), sy = h * (0.3 + rnd() * 0.2), sr = Math.min(w, h) * 0.09;
      const glow = g.createRadialGradient(sx, sy, sr * 0.2, sx, sy, sr * 4);
      glow.addColorStop(0, pal[2]); glow.addColorStop(0.25, pal[2] + 'aa'); glow.addColorStop(1, pal[2] + '00');
      g.fillStyle = glow; g.fillRect(0, 0, w, h);
      g.fillStyle = pal[2]; g.beginPath(); g.arc(sx, sy, sr, 0, 7); g.fill();
      const ridge = (base, amp, color) => {
        g.fillStyle = color; g.beginPath(); g.moveTo(0, h);
        const a = rnd() * 6, b = rnd() * 6;
        for (let x = 0; x <= w; x += 4) {
          const t = x / w;
          g.lineTo(x, h * base - amp * h * (Math.sin(t * 5 + a) * 0.5 + Math.sin(t * 13 + b) * 0.25 + Math.sin(t * 31 + a) * 0.08));
        }
        g.lineTo(w, h); g.fill();
      };
      ridge(0.62, 0.12, pal[3] + 'aa'); ridge(0.72, 0.1, pal[3]); ridge(0.86, 0.08, pal[4]);
      return c.toDataURL(type, 0.9);
    }, [w, h, type, pal, name.length * 7919 + w]);
    files.set(`/photos/${name}`, { type, body: Buffer.from(dataUrl.split(',')[1], 'base64') });
  }
  await painter.close();

  // 2. The extension.
  const sw = context.serviceWorkers().find((x) => x.url().endsWith('/background.js')) ?? (await context.waitForEvent('serviceworker'));
  for (let i = 0; i < 50; i++) {
    if (await sw.evaluate(() => typeof chrome !== 'undefined' && !!chrome.storage?.local).catch(() => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const id = new URL(sw.url()).host;
  const set = (v) => sw.evaluate((v) => chrome.storage.local.set(v), v);
  await set({ mg_lang: 'en', mg_theme: 'light' });
  await new Promise((r) => setTimeout(r, 500)); // the stream hook registers on startup

  const site = await context.newPage();
  await site.setViewportSize({ width: 1100, height: 480 });
  await site.goto(`${origin}/`);
  await site.waitForFunction(() => window.streamDone === true);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]?.id, site.url());

  const open = async (height = 640) => {
    const p = await context.newPage();
    await p.setViewportSize({ width: 440, height });
    await p.goto(`chrome-extension://${id}/popup.html?tabId=${tabId}`);
    return p;
  };
  // The popup is as tall as its content; fit the window to it so the shots
  // have no empty band underneath.
  const fit = async (p) => {
    const h = await p.evaluate(() => {
      const card = document.querySelector('.tour-card');
      const bottom = card ? card.getBoundingClientRect().bottom + 12 : 0;
      return Math.ceil(Math.max(document.body.getBoundingClientRect().height, bottom));
    });
    await p.setViewportSize({ width: 440, height: Math.min(Math.max(h, 200), 640) });
  };
  const shot = async (p, name, { refit = true } = {}) => {
    if (refit) await fit(p);
    await p.screenshot({ path: join(OUT, name) });
  };
  const rows = (p) => p.locator('#tableBody tr');

  // Welcome screen (first run) and one tour step.
  let p = await open();
  await p.locator('.tour-card').waitFor();
  await rows(p).first().waitFor();
  await shot(p, 'welcome.png');
  await p.click('#tourNext'); await p.click('#tourNext');
  await p.waitForTimeout(300);
  await shot(p, 'tour.png');
  await p.keyboard.press('Escape');

  // The list: a few rows picked by hand.
  await p.click('#selectAllCheckbox');
  if ((await p.locator('#tableBody tr.selected').count()) > 0) await p.click('#selectAllCheckbox');
  for (const i of [0, 1, 3, 4, 8]) await rows(p).nth(i).locator('.col-size').click({ modifiers: ['Control'] });
  await p.evaluate(() => document.querySelector('#tableWrap')?.scrollTo(0, 0));
  await p.mouse.move(430, 5);
  await p.waitForTimeout(200);
  await shot(p, 'list.png');

  // Videos tab — a file and a stream being recorded.
  await p.click('.tab[data-filter="video"]');
  await p.waitForTimeout(200);
  await shot(p, 'videos.png');
  await p.setViewportSize({ width: 440, height: 640 });
  await p.click('.tab[data-filter="all"]');
  await fit(p);

  // Preview.
  await rows(p).first().dblclick();
  await p.locator('#lightboxContent img').waitFor();
  await p.waitForTimeout(300);
  await shot(p, 'preview.png', { refit: false });
  await p.click('#lightboxClose');

  // Settings inside the popup.
  await p.setViewportSize({ width: 440, height: 640 });
  await p.click('#settingsBtn');
  await p.waitForTimeout(200);
  await shot(p, 'settings.png', { refit: false });
  await p.close();

  // The element behind a hovered row is outlined on the page.
  p = await open();
  await rows(p).first().waitFor();
  await rows(p).nth(1).hover();
  await site.bringToFront();
  await site.waitForTimeout(300);
  await site.screenshot({ path: join(OUT, 'highlight.png') });
  await p.close();

  // Dark theme + high contrast + larger targets.
  await set({ mg_theme: 'dark', mg_a11y_contrast: true, mg_a11y_targets: true });
  p = await open();
  await rows(p).first().waitFor();
  await p.mouse.move(430, 5);
  await p.waitForTimeout(200);
  await shot(p, 'dark-contrast.png');
  await p.close();
} finally {
  await context.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log('screenshots →', OUT);

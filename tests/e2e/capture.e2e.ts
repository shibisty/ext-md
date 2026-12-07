// Stream recording, end to end: a real MSE player in the page, the
// page-world recorder, the muxer in the content script, and each download
// mode. ffprobe (when installed) confirms the saved file really has both
// tracks and every frame.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

const HAVE_FFPROBE = spawnSync('ffprobe', ['-version']).status === 0;

const WEBM = 'v=vp9.webm&vm=' + encodeURIComponent('video/webm; codecs="vp9"') + '&a=opus.webm&am=' + encodeURIComponent('audio/webm; codecs="opus"');
const MP4 = 'v=av1.mp4&vm=' + encodeURIComponent('video/mp4; codecs="av01.0.00M.08"') + '&a=opus.mp4&am=' + encodeURIComponent('audio/mp4; codecs="opus"');

async function recorderRegistered(sw: Worker, expected: boolean): Promise<void> {
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id)))
    .toEqual(expected ? ['mg-stream-recorder'] : []);
}

async function playStream(page: Page, origin: string, query: string): Promise<void> {
  await page.goto(`${origin}/mse.html?${query}`);
  await page.waitForFunction(() => {
    const w = window as unknown as { mseDone?: boolean; mseError?: string };
    if (w.mseError) throw new Error(w.mseError);
    return w.mseDone === true;
  });
}

function ffprobe(file: string): { codec: string; frames: number }[] {
  const p = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,nb_read_frames', '-of', 'json', file]);
  const json = JSON.parse(p.stdout.toString()) as { streams: { codec_name: string; nb_read_frames: string }[] };
  return json.streams.map((s) => ({ codec: s.codec_name, frames: Number(s.nb_read_frames) }));
}

test('a MediaSource video (VP9 + Opus, like YouTube) is recorded and saved as one WebM with sound', async ({ context, servers, openPopup, worker }) => {
  const sw = await worker();
  await sw.evaluate(() => chrome.storage.local.set({ mg_download_mode: 'downloads' }));
  await recorderRegistered(sw, true);

  const page = await context.newPage();
  await playStream(page, servers.page, WEBM);
  // The page itself must be undisturbed: the video is playable to the end.
  expect(await page.evaluate(() => (document.getElementById('v') as HTMLVideoElement).buffered.end(0))).toBeGreaterThan(5.9);

  const popup = await openPopup(page);
  const row = popup.locator('#tableBody tr').first();
  await expect(row.locator('.col-format')).toHaveText('WEBM');
  await expect(row.locator('.col-size')).toContainText('⏺ 6s / 6s');
  await expect(popup.locator('#countVideos')).toHaveText('1');

  // Preview in the popup plays the recorded file.
  await row.dblclick();
  await expect(popup.locator('#lightboxContent video')).toHaveAttribute('src', /^data:video\/webm;base64,/);
  await popup.click('#lightboxClose');

  const pending = page.waitForEvent('download');
  await popup.click('#downloadBtn');
  const download = await pending;
  expect(download.suggestedFilename()).toBe('video_1.webm');
  await expect(popup.locator('#statusLine')).toHaveClass(/success/);

  const file = await download.path();
  const bytes = readFileSync(file);
  expect(bytes.readUInt32BE(0)).toBe(0x1a45dfa3);
  expect(bytes.length).toBeGreaterThan(80_000);
  if (HAVE_FFPROBE) expect(ffprobe(file)).toEqual([{ codec: 'vp9', frames: 180 }, { codec: 'opus', frames: expect.any(Number) }]);
});

test('fMP4 stream (AV1 + Opus) → plain MP4, through the .zip mode', async ({ context, servers, openPopup, worker }) => {
  const sw = await worker();
  await sw.evaluate(() => chrome.storage.local.set({ mg_download_mode: 'zip' }));
  await recorderRegistered(sw, true);

  const page = await context.newPage();
  await playStream(page, servers.page, MP4);
  const popup = await openPopup(page);
  await expect(popup.locator('#tableBody tr').first().locator('.col-format')).toHaveText('MP4');
  await popup.click('#downloadBtn');
  await expect(popup.locator('#statusLine')).toHaveClass(/success/, { timeout: 20_000 });

  const zipPath = await sw.evaluate(async () => {
    for (let i = 0; i < 50; i++) {
      const [d] = await chrome.downloads.search({});
      if (d?.state === 'complete') return d.filename;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  });
  const zip = readFileSync(zipPath!);
  const nameLen = zip.readUInt16LE(26);
  const size = zip.readUInt32LE(18);
  expect(zip.subarray(30, 30 + nameLen).toString()).toBe('01_video_1.mp4');
  const mp4 = zip.subarray(30 + nameLen, 30 + nameLen + size);
  expect(mp4.subarray(4, 8).toString()).toBe('ftyp');
  // Not fragmented: no moof boxes left.
  expect(mp4.includes(Buffer.from('moof'))).toBe(false);
  expect(mp4.includes(Buffer.from('stco'))).toBe(true);
});

test('a partly loaded stream shows how much was recorded, and that part is saved', async ({ context, servers, openPopup, worker }) => {
  const sw = await worker();
  await sw.evaluate(() => chrome.storage.local.set({ mg_download_mode: 'downloads' }));
  await recorderRegistered(sw, true);

  const page = await context.newPage();
  await playStream(page, servers.page, `${WEBM}&part=0.5`);
  const popup = await openPopup(page);
  const size = popup.locator('#tableBody tr').first().locator('.col-size');
  await expect(size).toContainText(/⏺ [23]s \/ 6s/);
  await expect(size).toHaveAttribute('title', /.+/);

  const pending = page.waitForEvent('download');
  await popup.click('#downloadBtn');
  const file = await (await pending).path();
  if (HAVE_FFPROBE) {
    const [video] = ffprobe(file);
    expect(video!.frames).toBeGreaterThan(60);
    expect(video!.frames).toBeLessThan(120);
  }
});

test('with recording switched off nothing is injected, and the row explains what to do', async ({ context, servers, openPopup, worker }) => {
  const sw = await worker();
  await recorderRegistered(sw, true);
  await sw.evaluate(() => chrome.storage.local.set({ mg_capture: false, mg_download_mode: 'downloads' }));
  await recorderRegistered(sw, false);

  const page = await context.newPage();
  await playStream(page, servers.page, WEBM);
  expect(await page.evaluate(() => MediaSource.prototype.addSourceBuffer.toString())).toContain('[native code]');

  const popup = await openPopup(page);
  const row = popup.locator('#tableBody tr').first();
  await expect(row.locator('.col-format')).toHaveText('STREAM');
  await popup.click('#downloadBtn');
  await expect(popup.locator('#statusLine')).toHaveClass(/error/);
  await expect(popup.locator('#statusLine')).toContainText('1');

  // Turning it back on from the settings view re-registers the recorder.
  await popup.click('#settingsBtn');
  await popup.check('#captureToggle');
  await recorderRegistered(sw, true);
});

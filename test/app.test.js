const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { parseInstagramInput, parseMediaInput } = require('../src/urlParser');
const {
  buildVideoQualityOptions,
  buildMp3QualityOptions,
} = require('../src/universalExtractor');
const {
  shortcodeToMediaId,
  pickHighestResolution,
  parseDashManifest,
  normalizeGraphqlMedia,
  normalizeApiV1Item,
} = require('../src/instagramExtractor');
const { createApp, isAllowedMediaUrl } = require('../server');

describe('parseInstagramInput', () => {
  it('parses reel URLs', () => {
    const res = parseInstagramInput('https://www.instagram.com/reel/C8abc123XYZ/?igsh=123');
    assert.equal(res.type, 'reel');
    assert.equal(res.shortcode, 'C8abc123XYZ');
  });

  it('parses post URLs and carousel img_index', () => {
    const res = parseInstagramInput('https://instagram.com/p/ABC_def-1/?img_index=3');
    assert.equal(res.type, 'post');
    assert.equal(res.shortcode, 'ABC_def-1');
    assert.equal(res.imgIndex, 3);
  });

  it('parses story and highlight URLs', () => {
    const story = parseInstagramInput('https://www.instagram.com/stories/nasa/3344556677/');
    assert.equal(story.type, 'story');
    assert.equal(story.username, 'nasa');
    assert.equal(story.storyId, '3344556677');

    const highlight = parseInstagramInput('https://www.instagram.com/stories/highlights/1799123456/');
    assert.equal(highlight.type, 'highlight');
    assert.equal(highlight.highlightId, '1799123456');
  });

  it('parses profile URLs and @usernames', () => {
    const profUrl = parseInstagramInput('https://www.instagram.com/natgeo/');
    assert.equal(profUrl.type, 'profile');
    assert.equal(profUrl.username, 'natgeo');

    const handle = parseInstagramInput('@natgeo', 'profile');
    assert.equal(handle.type, 'profile');
    assert.equal(handle.username, 'natgeo');
  });

  it('rejects non-instagram URLs', () => {
    assert.throws(() => parseInstagramInput('https://example.com/p/123'), /instagram\.com/i);
  });
});

describe('instagramExtractor helpers', () => {
  it('converts shortcode to numeric media ID', () => {
    // Known Instagram shortcode conversion
    assert.equal(shortcodeToMediaId('B'), '1');
    assert.equal(shortcodeToMediaId('BA'), '64');
  });

  it('picks highest resolution candidate', () => {
    const best = pickHighestResolution([
      { url: 'https://cdninstagram.com/low.jpg', width: 320, height: 320 },
      { url: 'https://cdninstagram.com/high.jpg', width: 1080, height: 1350 },
      { url: 'https://cdninstagram.com/mid.jpg', width: 640, height: 800 },
    ]);
    assert.equal(best.url, 'https://cdninstagram.com/high.jpg');
    assert.equal(best.width, 1080);
    assert.equal(best.height, 1350);
  });

  it('normalizes GraphQL carousel posts with all slides', () => {
    const normalized = normalizeGraphqlMedia(
      {
        owner: { username: 'creator' },
        edge_sidecar_to_children: {
          edges: [
            {
              node: {
                is_video: false,
                display_resources: [
                  { src: 'https://cdninstagram.com/1_low.jpg', config_width: 640, config_height: 640 },
                  { src: 'https://cdninstagram.com/1_hd.jpg', config_width: 1080, config_height: 1080 },
                ],
              },
            },
            {
              node: {
                is_video: true,
                video_url: 'https://cdninstagram.com/2_hd.mp4',
                display_url: 'https://cdninstagram.com/2_thumb.jpg',
                dimensions: { width: 1080, height: 1920 },
              },
            },
          ],
        },
      },
      { type: 'post', shortcode: 'XYZ', imgIndex: 2 }
    );

    assert.equal(normalized.isCarousel, true);
    assert.equal(normalized.requestedIndex, 2);
    assert.equal(normalized.items.length, 2);
    assert.equal(normalized.items[0].url, 'https://cdninstagram.com/1_hd.jpg');
    assert.equal(normalized.items[1].mediaType, 'video');
    assert.equal(normalized.items[1].url, 'https://cdninstagram.com/2_hd.mp4');
  });

  it('normalizes API v1 carousel items', () => {
    const normalized = normalizeApiV1Item(
      {
        code: 'CAR1',
        user: { username: 'tester' },
        carousel_media: [
          {
            image_versions2: {
              candidates: [
                { url: 'https://cdninstagram.com/a_sm.jpg', width: 480, height: 480 },
                { url: 'https://cdninstagram.com/a_lg.jpg', width: 1440, height: 1440 },
              ],
            },
          },
          {
            video_versions: [
              { url: 'https://cdninstagram.com/b_sd.mp4', width: 480, height: 600 },
              { url: 'https://cdninstagram.com/b_hd.mp4', width: 1080, height: 1350 },
            ],
            image_versions2: {
              candidates: [{ url: 'https://cdninstagram.com/b_thumb.jpg', width: 1080, height: 1350 }],
            },
          },
        ],
      },
      { type: 'post', shortcode: 'CAR1' }
    );

    assert.equal(normalized.isCarousel, true);
    assert.equal(normalized.items.length, 2);
    assert.equal(normalized.items[0].url, 'https://cdninstagram.com/a_lg.jpg');
    assert.equal(normalized.items[1].url, 'https://cdninstagram.com/b_hd.mp4');
  });

  it('parses DASH manifest and prefers 1080p DASH over 720p progressive', () => {
    const manifest = `
      <MPD>
        <Period>
          <AdaptationSet contentType="video">
            <Representation id="1" bandwidth="1200000" codecs="vp09.00.31" mimeType="video/mp4" width="1280" height="720">
              <BaseURL>https://cdninstagram.com/720p.mp4?a=1&amp;b=2</BaseURL>
            </Representation>
            <Representation id="2" bandwidth="3100000" codecs="vp09.00.40" mimeType="video/mp4" width="1920" height="1080">
              <BaseURL>https://cdninstagram.com/1080p.mp4?a=1&amp;b=2</BaseURL>
            </Representation>
          </AdaptationSet>
          <AdaptationSet contentType="audio">
            <Representation id="3" bandwidth="64000" codecs="mp4a.40.5" mimeType="audio/mp4">
              <BaseURL>https://cdninstagram.com/audio.mp4?a=1&amp;b=2</BaseURL>
            </Representation>
          </AdaptationSet>
        </Period>
      </MPD>
    `;

    const dash = parseDashManifest(manifest);
    assert.equal(dash.video.url, 'https://cdninstagram.com/1080p.mp4?a=1&b=2');
    assert.equal(dash.video.width, 1920);
    assert.equal(dash.video.height, 1080);
    assert.equal(dash.audio.url, 'https://cdninstagram.com/audio.mp4?a=1&b=2');

    const normalized = normalizeApiV1Item(
      {
        code: 'REEL1080',
        original_width: 1920,
        original_height: 1080,
        user: { username: 'marvleditss' },
        video_versions: [{ type: 101, url: 'https://cdninstagram.com/prog_720p.mp4' }],
        video_dash_manifest: manifest,
      },
      { type: 'reel', shortcode: 'REEL1080' }
    );

    assert.equal(normalized.items.length, 1);
    assert.equal(normalized.items[0].width, 1920);
    assert.equal(normalized.items[0].height, 1080);
    assert.equal(normalized.items[0].url, 'https://cdninstagram.com/1080p.mp4?a=1&b=2');
    assert.equal(normalized.items[0].audioUrl, 'https://cdninstagram.com/audio.mp4?a=1&b=2');
    assert.equal(normalized.items[0].fallbackUrl, 'https://cdninstagram.com/prog_720p.mp4');
  });
});

describe('Express server & PWA endpoints', () => {
  const app = createApp();
  const server = http.createServer(app);
  let baseUrl;

  it('starts server and serves health + PWA manifest', async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    const manifestRes = await fetch(`${baseUrl}/manifest.json`);
    assert.equal(manifestRes.status, 200);
    const manifestJson = await manifestRes.json();
    assert.equal(manifestJson.display, 'standalone');

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
  });

  it('validates allowed media CDN URLs', () => {
    assert.equal(isAllowedMediaUrl('https://scontent.cdninstagram.com/v/t51/img.jpg'), true);
    assert.equal(isAllowedMediaUrl('https://video.fbcdn.net/v/video.mp4'), true);
    assert.equal(isAllowedMediaUrl('https://evil.example.com/payload.exe'), false);
    assert.equal(isAllowedMediaUrl('file:///etc/passwd'), false);
  });

  it('returns 400 for invalid URL on /api/extract and /api/universal-download', async () => {
    const res = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'ftp://not-http.example/video' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.ok, false);

    const dlRes = await fetch(`${baseUrl}/api/universal-download?url=http://127.0.0.1/secret`);
    assert.equal(dlRes.status, 400);
  });

  after(() => {
    server.close();
  });
});

describe('Universal URL parser & quality options', () => {
  it('routes YouTube, TikTok, and X URLs to universal and Instagram URLs to instagram', () => {
    const yt = parseMediaInput('https://youtu.be/aqz-KE-bpKQ');
    assert.equal(yt.type, 'universal');
    assert.equal(yt.platform, 'youtube');

    const tt = parseMediaInput('https://www.tiktok.com/@user/video/123456');
    assert.equal(tt.type, 'universal');
    assert.equal(tt.platform, 'tiktok');

    const ig = parseMediaInput('https://www.instagram.com/reel/DgzVfwUs7fu/');
    assert.equal(ig.type, 'reel');
    assert.equal(ig.platform, 'instagram');
  });

  it('builds deduplicated video and MP3 quality lists', () => {
    const videoOpts = buildVideoQualityOptions(
      [
        { vcodec: 'avc1', acodec: 'none', height: 720, width: 1280, tbr: 1500 },
        { vcodec: 'vp09', acodec: 'none', height: 1080, width: 1920, tbr: 3200 },
        { vcodec: 'avc1', acodec: 'none', height: 1080, width: 1920, tbr: 2400 },
        { vcodec: 'none', acodec: 'mp4a', tbr: 128 },
      ],
      60
    );

    assert.equal(videoOpts.length, 2);
    assert.equal(videoOpts[0].quality, '1080');
    assert.match(videoOpts[0].label, /1080p \(Full HD\)/);
    assert.equal(videoOpts[1].quality, '720');

    const mp3Opts = buildMp3QualityOptions(60);
    assert.equal(mp3Opts[0].quality, '320');
    assert.match(mp3Opts[0].label, /320 kbps \(Best\)/);
    assert.equal(mp3Opts.some((o) => o.quality === '128'), true);
  });
});

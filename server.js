const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Readable } = require('stream');
const express = require('express');
const JSZip = require('jszip');

const { parseMediaInput } = require('./src/urlParser');
const { extractInstagramMedia } = require('./src/instagramExtractor');
const { extractUniversalMedia, downloadUniversalMedia } = require('./src/universalExtractor');
const { CDN_HEADERS, muxDashToTempFile } = require('./src/dashMuxer');

const ALLOWED_MEDIA_HOSTS = [
  'cdninstagram.com',
  'fbcdn.net',
  'instagram.com',
];

function isAllowedMediaUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_MEDIA_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

function isValidPublicHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return host.includes('.');
  } catch {
    return false;
  }
}

function sanitizeFilename(name, fallback = 'instagram_media') {
  const cleaned = String(name || fallback).replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned || fallback;
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Serve PWA static assets
  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: 'ready' });
  });

  /**
   * Extract media metadata and highest-resolution URLs / quality options from any supported link.
   */
  app.post('/api/extract', async (req, res) => {
    try {
      const { url, mode = 'auto', sessionId = '' } = req.body || {};
      const target = parseMediaInput(url, mode);
      const result =
        target.type === 'universal'
          ? await extractUniversalMedia(target)
          : await extractInstagramMedia(target, { sessionId });
      res.json({ ok: true, target, result });
    } catch (err) {
      const status = err.code === 'AUTH_REQUIRED' ? 401 : 400;
      res.status(status).json({
        ok: false,
        error: err.message || 'Failed to extract media.',
        code: err.code || 'EXTRACTION_FAILED',
      });
    }
  });

  /**
   * Preview proxy (for thumbnails/images that block hotlinking/CORS).
   */
  app.get('/api/proxy', async (req, res) => {
    const targetUrl = req.query.url;
    if (!targetUrl || !isValidPublicHttpUrl(targetUrl)) {
      return res.status(400).json({ ok: false, error: 'Invalid or disallowed media URL.' });
    }

    try {
      const upstream = await fetch(targetUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: 'https://www.instagram.com/',
        },
      });
      if (!upstream.ok) {
        return res.status(upstream.status).send('Failed to fetch preview.');
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');

      Readable.fromWeb(upstream.body).pipe(res);
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message });
    }
  });

  async function streamDirectMedia(mediaUrl, filename, res) {
    const upstream = await fetch(mediaUrl, { headers: CDN_HEADERS });

    if (!upstream.ok) {
      return res.status(upstream.status).json({
        ok: false,
        error: `Upstream CDN returned HTTP ${upstream.status}`,
      });
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const contentLength = upstream.headers.get('content-length');

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }

    Readable.fromWeb(upstream.body).pipe(res);
  }

  /**
   * Lossless original-quality download proxy.
   * Muxes separate DASH video+audio streams via ffmpeg (-c copy) when `audioUrl` is provided,
   * or streams raw bytes directly from Instagram CDN with Content-Disposition: attachment.
   */
  app.get('/api/download', async (req, res) => {
    const targetUrl = req.query.url;
    const audioUrl = req.query.audioUrl;
    const fallbackUrl = req.query.fallbackUrl;
    const filename = sanitizeFilename(req.query.filename, 'instagram_media.bin');

    if (!targetUrl || !isAllowedMediaUrl(targetUrl)) {
      return res.status(400).json({ ok: false, error: 'Invalid or disallowed media URL.' });
    }
    if (audioUrl && !isAllowedMediaUrl(audioUrl)) {
      return res.status(400).json({ ok: false, error: 'Invalid or disallowed audio URL.' });
    }
    if (fallbackUrl && !isAllowedMediaUrl(fallbackUrl)) {
      return res.status(400).json({ ok: false, error: 'Invalid or disallowed fallback URL.' });
    }

    try {
      if (audioUrl) {
        try {
          const { outPath, size, cleanup } = await muxDashToTempFile(targetUrl, audioUrl);
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
          res.setHeader('Content-Length', size);

          const stream = fs.createReadStream(outPath);
          const done = () => {
            cleanup();
          };
          res.on('close', done);
          stream.on('error', done);
          stream.pipe(res);
          return;
        } catch (muxErr) {
          if (muxErr.code === 'FFMPEG_NOT_FOUND' && fallbackUrl) {
            await streamDirectMedia(fallbackUrl, filename, res);
            return;
          }
          throw muxErr;
        }
      }

      await streamDirectMedia(targetUrl, filename, res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(err.status || 502).json({ ok: false, error: err.message });
      }
    }
  });

  /**
   * Universal video/MP3 download endpoint (YouTube, TikTok, X, Facebook, etc.).
   * Supports `mode=video` (MP4 at selected resolution) and `mode=mp3` (MP3 at selected kbps).
   */
  app.get('/api/universal-download', async (req, res) => {
    const targetUrl = req.query.url;
    const mode = req.query.mode === 'mp3' ? 'mp3' : 'video';
    const quality = req.query.quality || (mode === 'mp3' ? '320' : '1080');
    const fallbackName = mode === 'mp3' ? 'audio.mp3' : 'video.mp4';
    const filename = sanitizeFilename(req.query.filename, fallbackName);

    if (!targetUrl || !isValidPublicHttpUrl(targetUrl)) {
      return res.status(400).json({ ok: false, error: 'Invalid or disallowed video URL.' });
    }

    try {
      const { outPath, size, contentType, cleanup } = await downloadUniversalMedia({
        url: targetUrl,
        mode,
        quality,
      });

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', size);

      const stream = fs.createReadStream(outPath);
      const done = () => {
        cleanup();
      };
      res.on('close', done);
      stream.on('error', done);
      stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({ ok: false, error: err.message });
      }
    }
  });

  /**
   * Bundle multiple carousel/story items into a single lossless ZIP archive.
   */
  app.post('/api/download-zip', async (req, res) => {
    const { items = [], zipName = 'instagram_carousel.zip' } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ ok: false, error: 'No items provided for ZIP download.' });
    }

    const safeZipName = sanitizeFilename(zipName, 'instagram_carousel.zip');
    const zip = new JSZip();

    try {
      await Promise.all(
        items.map(async (item, idx) => {
          if (!item?.url || !isAllowedMediaUrl(item.url)) {
            throw new Error(`Invalid media URL at index ${idx}`);
          }
          if (item.audioUrl && !isAllowedMediaUrl(item.audioUrl)) {
            throw new Error(`Invalid audio URL at index ${idx}`);
          }
          if (item.fallbackUrl && !isAllowedMediaUrl(item.fallbackUrl)) {
            throw new Error(`Invalid fallback URL at index ${idx}`);
          }

          let fileBuffer = null;
          if (item.audioUrl) {
            let muxed = null;
            try {
              muxed = await muxDashToTempFile(item.url, item.audioUrl);
              fileBuffer = await fsp.readFile(muxed.outPath);
            } catch (muxErr) {
              if (muxErr.code !== 'FFMPEG_NOT_FOUND' || !item.fallbackUrl) {
                throw muxErr;
              }
            } finally {
              if (muxed) await muxed.cleanup();
            }
          }

          if (!fileBuffer) {
            const fetchUrl = item.audioUrl && item.fallbackUrl ? item.fallbackUrl : item.url;
            const upstream = await fetch(fetchUrl, { headers: CDN_HEADERS });
            if (!upstream.ok) {
              throw new Error(`Failed to fetch item ${idx + 1}: HTTP ${upstream.status}`);
            }
            fileBuffer = Buffer.from(await upstream.arrayBuffer());
          }

          const name = sanitizeFilename(item.filename, `item_${idx + 1}.bin`);
          zip.file(name, fileBuffer, { compression: 'STORE' });
        })
      );

      const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safeZipName}"`);
      res.setHeader('Content-Length', zipBuffer.length);
      res.send(zipBuffer);
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message });
    }
  });

  // Fallback for SPA/PWA routes
  app.use((_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const app = createApp();
  app.listen(PORT, () => {
    console.log(`InstaVault PWA server running at http://localhost:${PORT}`);
  });
}

const app = createApp();
app.createApp = createApp;
app.isAllowedMediaUrl = isAllowedMediaUrl;

module.exports = app;

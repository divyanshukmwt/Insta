const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const MP3_BITRATES = [
  { quality: '320', label: '320 kbps (Best)', kbps: 320 },
  { quality: '256', label: '256 kbps (High)', kbps: 256 },
  { quality: '192', label: '192 kbps (Standard)', kbps: 192 },
  { quality: '128', label: '128 kbps (Compact)', kbps: 128 },
  { quality: '96', label: '96 kbps (Small)', kbps: 96 },
];

const QUALITY_TAGS = {
  2160: '4K',
  1440: '2K',
  1080: 'Full HD',
  720: 'HD',
  480: 'SD',
};

let cachedRunner = null;

function execPromise(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 25 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ stdout, stderr });
    });
  });
}

async function runYtDlp(args) {
  if (!cachedRunner) {
    try {
      await execPromise('yt-dlp', ['--version']);
      cachedRunner = { cmd: 'yt-dlp', prefixArgs: [] };
    } catch {
      try {
        await execPromise('python', ['-m', 'yt_dlp', '--version']);
        cachedRunner = { cmd: 'python', prefixArgs: ['-m', 'yt_dlp'] };
      } catch {
        const err = new Error('yt-dlp is not installed on this server. Run: python -m pip install -U yt-dlp');
        err.code = 'YTDLP_NOT_FOUND';
        throw err;
      }
    }
  }

  try {
    return await execPromise(cachedRunner.cmd, [...cachedRunner.prefixArgs, ...args]);
  } catch (err) {
    const msg = (err.stderr || err.message || 'yt-dlp execution failed').trim();
    throw new Error(msg.split('\n').slice(-2).join(' '));
  }
}

function sanitizeFilenamePart(str) {
  return String(str || 'video')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 60);
}

function formatBytesShort(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function estimateFormatSize(fmt, durationSec) {
  if (fmt.filesize && fmt.filesize > 0) return fmt.filesize;
  if (fmt.filesize_approx && fmt.filesize_approx > 0) return fmt.filesize_approx;
  if (fmt.tbr && durationSec && durationSec > 0) {
    return Math.round(((fmt.tbr * 1000) / 8) * durationSec);
  }
  return 0;
}

/**
 * Build deduplicated video quality options sorted highest-to-lowest.
 * @param {Array<object>} formats
 * @param {number} [durationSec]
 */
function buildVideoQualityOptions(formats, durationSec) {
  if (!Array.isArray(formats) || formats.length === 0) {
    return [{ quality: 'best', label: 'Best Available Quality (MP4)' }];
  }

  const audioFormats = formats.filter(
    (f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none')
  );
  const bestAudioSize = audioFormats.reduce((max, f) => {
    const s = estimateFormatSize(f, durationSec);
    return s > max ? s : max;
  }, 0);

  const byHeight = new Map();
  for (const f of formats) {
    if (!f.vcodec || f.vcodec === 'none') continue;
    const h = Number(f.height || 0);
    if (h < 144) continue;

    const videoSize = estimateFormatSize(f, durationSec);
    const hasMuxedAudio = f.acodec && f.acodec !== 'none';
    const totalSize = videoSize > 0 ? videoSize + (hasMuxedAudio ? 0 : bestAudioSize) : 0;
    const tbr = Number(f.tbr || f.vbr || 0);

    const prev = byHeight.get(h);
    if (!prev || tbr > prev.tbr) {
      byHeight.set(h, {
        quality: String(h),
        height: h,
        width: Number(f.width || 0) || undefined,
        tbr,
        fps: f.fps ? Math.round(f.fps) : undefined,
        sizeBytes: totalSize || undefined,
      });
    }
  }

  if (byHeight.size === 0) {
    return [{ quality: 'best', label: 'Best Available Quality (MP4)' }];
  }

  return [...byHeight.values()]
    .sort((a, b) => b.height - a.height)
    .map((entry) => {
      const tag = QUALITY_TAGS[entry.height];
      const fpsText = entry.fps && entry.fps > 30 ? ` ${entry.fps}fps` : '';
      const sizeText = entry.sizeBytes ? ` · ~${formatBytesShort(entry.sizeBytes)}` : '';
      const label = `${entry.height}p${tag ? ` (${tag})` : ''}${fpsText}${sizeText}`;
      return {
        quality: entry.quality,
        height: entry.height,
        width: entry.width,
        label,
        sizeBytes: entry.sizeBytes,
      };
    });
}

/**
 * Build MP3 audio quality options with estimated sizes when duration is known.
 * @param {number} [durationSec]
 */
function buildMp3QualityOptions(durationSec) {
  return MP3_BITRATES.map((opt) => {
    const sizeBytes =
      durationSec && durationSec > 0
        ? Math.round(((opt.kbps * 1000) / 8) * durationSec)
        : undefined;
    const sizeText = sizeBytes ? ` · ~${formatBytesShort(sizeBytes)}` : '';
    return {
      quality: opt.quality,
      label: `${opt.label}${sizeText}`,
      sizeBytes,
    };
  });
}

/**
 * Extract metadata & available video/MP3 quality options for any URL via yt-dlp.
 * @param {{ platform: string, canonicalUrl: string }} target
 */
async function extractUniversalMedia(target) {
  const { stdout } = await runYtDlp([
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    target.canonicalUrl,
  ]);

  let info;
  try {
    info = JSON.parse(stdout);
  } catch {
    throw new Error('Failed to parse video metadata from extractor.');
  }

  const entry = Array.isArray(info.entries) && info.entries.length > 0 ? info.entries[0] : info;
  const duration = Number(entry.duration || 0) || undefined;
  const videoQualities = buildVideoQualityOptions(entry.formats, duration);
  const audioQualities = buildMp3QualityOptions(duration);
  const topQuality = videoQualities[0];

  const uploaderName = entry.uploader || entry.channel || target.platform;
  const username = entry.uploader_id || entry.channel_id || uploaderName;
  const title = entry.title || `${uploaderName} Video`;
  const baseName = sanitizeFilenamePart(title);

  return {
    type: 'universal',
    platform: target.platform,
    isCarousel: false,
    title,
    author: {
      username: String(username).replace(/^@/, ''),
      fullName: uploaderName,
    },
    caption: entry.description || '',
    duration,
    items: [
      {
        index: 1,
        mediaType: 'video',
        isUniversal: true,
        sourceUrl: entry.webpage_url || target.canonicalUrl,
        url: entry.webpage_url || target.canonicalUrl,
        thumbnailUrl: entry.thumbnail || '',
        width: topQuality?.width || entry.width || undefined,
        height: topQuality?.height || entry.height || undefined,
        duration,
        filename: `${baseName}.mp4`,
        mp3Filename: `${baseName}.mp3`,
        videoQualities,
        audioQualities,
      },
    ],
    sourceStrategy: `yt-dlp (${entry.extractor_key || target.platform})`,
  };
}

/**
 * Download video (MP4 at selected resolution) or audio-only (MP3 at selected bitrate)
 * into a temporary directory using yt-dlp + ffmpeg.
 */
async function downloadUniversalMedia({ url, mode = 'video', quality = '1080' }) {
  const workDir = path.join(os.tmpdir(), `instavault_uni_${crypto.randomBytes(8).toString('hex')}`);
  await fsp.mkdir(workDir, { recursive: true });

  const cleanup = async () => {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    const outTemplate = path.join(workDir, 'media.%(ext)s');
    const safeMode = mode === 'mp3' ? 'mp3' : 'video';

    let args;
    if (safeMode === 'mp3') {
      const validBitrates = new Set(MP3_BITRATES.map((b) => b.quality));
      const kbps = validBitrates.has(String(quality)) ? String(quality) : '192';
      args = [
        '--no-playlist',
        '--no-warnings',
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', `${kbps}K`,
        '-o', outTemplate,
        url,
      ];
    } else {
      const isNumericHeight = /^\d{3,4}$/.test(String(quality || ''));
      const formatSelector = isNumericHeight
        ? `bv*[height<=${quality}]+ba/b[height<=${quality}]/b`
        : 'bv*+ba/b';
      args = [
        '--no-playlist',
        '--no-warnings',
        '-f', formatSelector,
        '--merge-output-format', 'mp4',
        '-o', outTemplate,
        url,
      ];
    }

    await runYtDlp(args);

    const files = await fsp.readdir(workDir);
    const mediaFile = files.find((f) => f.startsWith('media.')) || files[0];
    if (!mediaFile) {
      throw new Error('Download completed but no output file was produced.');
    }

    const outPath = path.join(workDir, mediaFile);
    const stat = await fsp.stat(outPath);
    const ext = path.extname(mediaFile).toLowerCase();
    const contentType = ext === '.mp3' ? 'audio/mpeg' : 'video/mp4';

    return { outPath, size: stat.size, contentType, ext, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

module.exports = {
  buildVideoQualityOptions,
  buildMp3QualityOptions,
  extractUniversalMedia,
  downloadUniversalMedia,
};

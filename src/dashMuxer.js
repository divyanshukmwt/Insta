const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const CDN_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://www.instagram.com/',
};

async function fetchUrlToFile(url, destPath) {
  const res = await fetch(url, { headers: CDN_HEADERS });
  if (!res.ok) {
    const err = new Error(`Upstream CDN returned HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath));
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', args, { windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') {
          const notFound = new Error('ffmpeg is not installed on this server.');
          notFound.code = 'FFMPEG_NOT_FOUND';
          return reject(notFound);
        }
        return reject(new Error(`ffmpeg muxing failed: ${stderr || err.message}`));
      }
      resolve();
    });
  });
}

/**
 * Download separate DASH video and audio streams and losslessly mux them into
 * a single faststart MP4 temp file using `ffmpeg -c copy` (no re-encoding).
 * Caller must invoke `cleanup()` when finished reading `outPath`.
 * @param {string} videoUrl
 * @param {string} audioUrl
 * @returns {Promise<{ outPath: string, size: number, cleanup: () => Promise<void> }>}
 */
async function muxDashToTempFile(videoUrl, audioUrl) {
  const workDir = path.join(os.tmpdir(), `instavault_${crypto.randomBytes(8).toString('hex')}`);
  await fsp.mkdir(workDir, { recursive: true });

  const videoPath = path.join(workDir, 'video.mp4');
  const audioPath = path.join(workDir, 'audio.mp4');
  const outPath = path.join(workDir, 'muxed.mp4');

  const cleanup = async () => {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    await Promise.all([
      fetchUrlToFile(videoUrl, videoPath),
      fetchUrlToFile(audioUrl, audioPath),
    ]);

    await runFfmpeg([
      '-y',
      '-i', videoPath,
      '-i', audioPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      outPath,
    ]);

    const stat = await fsp.stat(outPath);
    return { outPath, size: stat.size, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

module.exports = {
  CDN_HEADERS,
  muxDashToTempFile,
};

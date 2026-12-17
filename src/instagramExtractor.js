/**
 * Instagram media extractor with multi-strategy fallback.
 * Always selects the highest-resolution original media URL without re-encoding.
 */

const IG_APP_ID = '936619743392459';
const SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const CRAWLER_GOOGLE_UA =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const CRAWLER_FB_UA =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  'X-IG-App-ID': IG_APP_ID,
  'X-ASBD-ID': '129477',
  'Sec-Fetch-Site': 'same-origin',
};

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#064;/g, '@')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/**
 * Extract a balanced JSON object starting at the first '{' after `marker`.
 */
function extractBalancedJson(text, marker) {
  const markerIdx = text.indexOf(marker);
  if (markerIdx === -1) return null;
  const start = text.indexOf('{', markerIdx + marker.length);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Convert an Instagram shortcode to its numeric media ID (using BigInt).
 * @param {string} shortcode
 * @returns {string}
 */
function shortcodeToMediaId(shortcode) {
  let id = 0n;
  for (const ch of shortcode) {
    const idx = SHORTCODE_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Invalid character in shortcode: ${ch}`);
    }
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

/**
 * Pick the candidate with the highest pixel area (width * height).
 * @param {Array<{url?: string, src?: string, width?: number, height?: number, config_width?: number, config_height?: number}>} candidates
 */
function pickHighestResolution(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  let best = null;
  let bestScore = -1;

  for (const item of candidates) {
    const url = item?.url || item?.src;
    if (!url) continue;
    const w = Number(item.width ?? item.config_width ?? 0);
    const h = Number(item.height ?? item.config_height ?? 0);
    const score = w * h;
    if (score > bestScore || best === null) {
      bestScore = score;
      best = { url, width: w || undefined, height: h || undefined };
    }
  }
  return best;
}

function buildHeaders(sessionId, extra = {}) {
  const headers = { ...DEFAULT_HEADERS, ...extra };
  if (sessionId && typeof sessionId === 'string' && sessionId.trim()) {
    headers.Cookie = `sessionid=${sessionId.trim()};`;
  }
  return headers;
}

function sanitizeFilenamePart(str) {
  return String(str || 'instagram')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 40);
}

/**
 * Parse an Instagram DASH MPD manifest and return the highest-resolution video
 * representation and highest-bandwidth audio representation.
 * @param {string} manifestXml
 */
function parseDashManifest(manifestXml) {
  if (!manifestXml || typeof manifestXml !== 'string') return null;

  const getAttr = (attrs, name) => {
    const match = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
    return match ? match[1] : '';
  };

  let bestVideo = null;
  let bestAudio = null;

  const adaptationRegex = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  for (const adaptMatch of manifestXml.matchAll(adaptationRegex)) {
    const adaptAttrs = adaptMatch[1];
    const adaptBody = adaptMatch[2];
    const contentType = getAttr(adaptAttrs, 'contentType').toLowerCase();
    const adaptMime = getAttr(adaptAttrs, 'mimeType').toLowerCase();

    const repRegex = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
    for (const repMatch of adaptBody.matchAll(repRegex)) {
      const repAttrs = repMatch[1];
      const repBody = repMatch[2];
      const baseUrlMatch = repBody.match(/<BaseURL[^>]*>([\s\S]*?)<\/BaseURL>/i);
      if (!baseUrlMatch) continue;

      const url = decodeHtmlEntities(baseUrlMatch[1].trim());
      if (!url) continue;

      const mime = (getAttr(repAttrs, 'mimeType') || adaptMime).toLowerCase();
      const bandwidth = Number(getAttr(repAttrs, 'bandwidth') || 0);
      const width = Number(getAttr(repAttrs, 'width') || 0);
      const height = Number(getAttr(repAttrs, 'height') || 0);
      const codecs = getAttr(repAttrs, 'codecs');

      const isAudio = contentType === 'audio' || mime.startsWith('audio/');
      const isVideo = contentType === 'video' || mime.startsWith('video/') || (width > 0 && height > 0);

      if (isAudio && !isVideo) {
        if (!bestAudio || bandwidth > bestAudio.bandwidth) {
          bestAudio = { url, bandwidth, codecs };
        }
      } else if (isVideo) {
        const pixels = width * height;
        const bestPixels = bestVideo ? bestVideo.width * bestVideo.height : -1;
        if (!bestVideo || pixels > bestPixels || (pixels === bestPixels && bandwidth > bestVideo.bandwidth)) {
          bestVideo = { url, width, height, bandwidth, codecs };
        }
      }
    }
  }

  if (!bestVideo) return null;
  return { video: bestVideo, audio: bestAudio };
}

/**
 * Choose the highest-resolution video stream between progressive `video_versions`
 * and DASH `video_dash_manifest`. Returns `{ url, audioUrl, fallbackUrl, width, height }`.
 */
function selectBestVideoStream(bestProgressive, dashManifest, fallbackWidth, fallbackHeight) {
  const dash = parseDashManifest(dashManifest);
  const progWidth = bestProgressive?.width || 0;
  const progHeight = bestProgressive?.height || 0;
  const progPixels = progWidth * progHeight;

  if (dash?.video?.url) {
    const dashPixels = (dash.video.width || 0) * (dash.video.height || 0);
    // Prefer DASH whenever it has higher resolution than progressive (or progressive lacks explicit dimensions)
    if (!bestProgressive?.url || dashPixels > progPixels || (progPixels === 0 && dashPixels > 0)) {
      return {
        url: dash.video.url,
        audioUrl: dash.audio?.url,
        fallbackUrl: bestProgressive?.url,
        width: dash.video.width || fallbackWidth || undefined,
        height: dash.video.height || fallbackHeight || undefined,
      };
    }
  }

  if (!bestProgressive?.url) return null;
  return {
    url: bestProgressive.url,
    width: progWidth || fallbackWidth || undefined,
    height: progHeight || fallbackHeight || undefined,
  };
}

/**
 * Normalize a GraphQL `xdt_shortcode_media` or `shortcode_media` object.
 */
function normalizeGraphqlMedia(media, target) {
  const owner = media.owner || {};
  const username = owner.username || target.username || 'instagram';
  const caption =
    media.edge_media_to_caption?.edges?.[0]?.node?.text ||
    media.caption?.text ||
    '';

  const extractSingleNode = (node, index) => {
    const isVideo = Boolean(node.is_video || node.video_url);
    let bestUrl;
    let audioUrl;
    let fallbackUrl;
    let width = node.dimensions?.width;
    let height = node.dimensions?.height;

    if (isVideo && (node.video_url || node.dash_info?.video_dash_manifest || node.video_dash_manifest)) {
      const selected = selectBestVideoStream(
        node.video_url ? { url: node.video_url, width, height } : null,
        node.dash_info?.video_dash_manifest || node.video_dash_manifest,
        width,
        height
      );
      if (selected) {
        bestUrl = selected.url;
        audioUrl = selected.audioUrl;
        fallbackUrl = selected.fallbackUrl;
        width = selected.width || width;
        height = selected.height || height;
      }
    } else {
      const bestImg =
        pickHighestResolution(node.display_resources) ||
        (node.display_url ? { url: node.display_url, width, height } : null);
      bestUrl = bestImg?.url;
      width = bestImg?.width || width;
      height = bestImg?.height || height;
    }

    const thumb =
      pickHighestResolution(node.display_resources)?.url ||
      node.display_url ||
      node.thumbnail_src ||
      bestUrl;

    const ext = isVideo ? 'mp4' : 'jpg';
    const item = {
      index,
      mediaType: isVideo ? 'video' : 'image',
      url: bestUrl,
      thumbnailUrl: thumb,
      width,
      height,
      filename: `${sanitizeFilenamePart(username)}_${target.shortcode || 'media'}_${index}.${ext}`,
    };
    if (audioUrl) item.audioUrl = audioUrl;
    if (fallbackUrl) item.fallbackUrl = fallbackUrl;
    return item;
  };

  const sidecarEdges = media.edge_sidecar_to_children?.edges;
  let items = [];
  if (Array.isArray(sidecarEdges) && sidecarEdges.length > 0) {
    items = sidecarEdges
      .map((edge, idx) => extractSingleNode(edge.node, idx + 1))
      .filter((item) => Boolean(item.url));
  } else {
    const single = extractSingleNode(media, 1);
    if (single.url) items = [single];
  }

  return {
    type: target.type,
    isCarousel: items.length > 1,
    requestedIndex: target.imgIndex,
    title: `${username} - ${target.type === 'reel' ? 'Reel' : 'Post'}`,
    author: {
      username,
      fullName: owner.full_name || undefined,
      avatarUrl: owner.profile_pic_url || undefined,
    },
    caption,
    items,
  };
}

/**
 * Normalize an Instagram Private API v1 media item (supports carousel_media, image_versions2, video_versions).
 */
function normalizeApiV1Item(raw, target, fallbackIndex = 1) {
  const user = raw.user || {};
  const username = user.username || target.username || 'instagram';

  const extractMediaPart = (part, idx) => {
    const hasVideo =
      (Array.isArray(part.video_versions) && part.video_versions.length > 0) ||
      Boolean(part.video_dash_manifest);
    const bestProgressiveVideo = hasVideo ? pickHighestResolution(part.video_versions) : null;
    const selectedVideo = hasVideo
      ? selectBestVideoStream(
          bestProgressiveVideo,
          part.video_dash_manifest,
          part.original_width,
          part.original_height
        )
      : null;
    const bestImage = pickHighestResolution(part.image_versions2?.candidates);

    const isVideo = Boolean(selectedVideo?.url);
    const chosen = isVideo ? selectedVideo : bestImage;
    if (!chosen?.url) return null;

    const ext = isVideo ? 'mp4' : 'jpg';
    const item = {
      index: idx,
      mediaType: isVideo ? 'video' : 'image',
      url: chosen.url,
      thumbnailUrl: bestImage?.url || chosen.url,
      width: chosen.width || part.original_width,
      height: chosen.height || part.original_height,
      filename: `${sanitizeFilenamePart(username)}_${raw.code || part.pk || 'media'}_${idx}.${ext}`,
    };
    if (selectedVideo?.audioUrl) item.audioUrl = selectedVideo.audioUrl;
    if (selectedVideo?.fallbackUrl) item.fallbackUrl = selectedVideo.fallbackUrl;
    return item;
  };

  let items = [];
  if (Array.isArray(raw.carousel_media) && raw.carousel_media.length > 0) {
    items = raw.carousel_media
      .map((part, i) => extractMediaPart(part, i + 1))
      .filter(Boolean);
  } else {
    const single = extractMediaPart(raw, fallbackIndex);
    if (single) items = [single];
  }

  return {
    type: target.type,
    isCarousel: items.length > 1,
    requestedIndex: target.imgIndex,
    title: `${username} - ${target.type}`,
    author: {
      username,
      fullName: user.full_name || undefined,
      avatarUrl: user.profile_pic_url || undefined,
    },
    caption: raw.caption?.text || '',
    items,
  };
}

async function fetchJsonSafe(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} from Instagram`);
    err.status = res.status;
    err.body = text.slice(0, 300);
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Instagram returned non-JSON response (possibly rate-limited or login wall).');
  }
}

/**
 * Strategy 1 (Authenticated): Private API v1 /media/{id}/info/
 */
async function extractPostViaApiV1(target, sessionId) {
  const mediaId = shortcodeToMediaId(target.shortcode);
  const url = `https://i.instagram.com/api/v1/media/${mediaId}/info/`;
  const data = await fetchJsonSafe(url, {
    headers: buildHeaders(sessionId, { Accept: 'application/json' }),
  });
  const item = data?.items?.[0];
  if (!item) throw new Error('Media item not found in API v1 response.');
  const normalized = normalizeApiV1Item(item, target);
  normalized.sourceStrategy = 'api_v1';
  return normalized;
}

/**
 * Fetch anonymous CSRF + LSD tokens from Instagram to authenticate GraphQL queries.
 */
async function fetchWebTokens(sessionId, pageUrl = 'https://www.instagram.com/') {
  const res = await fetch(pageUrl, {
    headers: buildHeaders(sessionId, { Accept: 'text/html,application/xhtml+xml' }),
  });
  const html = await res.text();
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const cookiePairs = setCookies.map((c) => c.split(';')[0]).filter(Boolean);
  if (sessionId && sessionId.trim()) {
    cookiePairs.push(`sessionid=${sessionId.trim()}`);
  }
  const lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"/)?.[1] || '';
  const csrf = html.match(/"csrf_token":"([^"]+)"/)?.[1] || '';
  return { csrf, lsd, cookieHeader: cookiePairs.join('; ') };
}

/**
 * Strategy 2: Public GraphQL queries for posts & reels.
 * Prefers PolarisLoggedOutDesktopWWWPostRootContentQuery (/api/graphql) which returns
 * full desktop DASH manifests (up to 1080p VP9), falling back to legacy /graphql/query.
 */
async function extractPostViaGraphql(target, sessionId) {
  const { csrf, lsd, cookieHeader } = await fetchWebTokens(sessionId, target.canonicalUrl);
  const mediaId = shortcodeToMediaId(target.shortcode);

  const sharedHeaders = buildHeaders(sessionId, {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: '*/*',
    Referer: target.canonicalUrl,
    Origin: 'https://www.instagram.com',
  });
  if (csrf) sharedHeaders['X-CSRFToken'] = csrf;
  if (lsd) sharedHeaders['X-FB-LSD'] = lsd;
  if (cookieHeader) sharedHeaders.Cookie = cookieHeader;

  // Modern desktop GraphQL query (returns 1080p VP9 DASH manifest when available)
  try {
    const modernBody = new URLSearchParams({
      ...(lsd ? { lsd } : {}),
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: 'PolarisLoggedOutDesktopWWWPostRootContentQuery',
      server_timestamps: 'true',
      variables: JSON.stringify({ media_id: mediaId }),
      doc_id: '27130156389949648',
    });

    const modernData = await fetchJsonSafe('https://www.instagram.com/api/graphql', {
      method: 'POST',
      headers: {
        ...sharedHeaders,
        'X-FB-Friendly-Name': 'PolarisLoggedOutDesktopWWWPostRootContentQuery',
        'X-Requested-With': 'XMLHttpRequest',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
      },
      body: modernBody.toString(),
    });

    const polarisInfo = modernData?.data?.xig_polaris_media?.if_not_gated_logged_out;
    if (polarisInfo) {
      const normalized = normalizeApiV1Item(polarisInfo, target);
      if (normalized.items.length > 0) {
        normalized.sourceStrategy = 'graphql_polaris';
        return normalized;
      }
    }
  } catch {
    // Fall through to legacy GraphQL query
  }

  const body = new URLSearchParams({
    variables: JSON.stringify({ shortcode: target.shortcode }),
    doc_id: '8845758582119845',
    ...(lsd ? { lsd } : {}),
  });

  const data = await fetchJsonSafe('https://www.instagram.com/graphql/query', {
    method: 'POST',
    headers: sharedHeaders,
    body: body.toString(),
  });

  const media = data?.data?.xdt_shortcode_media;
  if (!media) throw new Error('GraphQL response missing xdt_shortcode_media.');
  const normalized = normalizeGraphqlMedia(media, target);
  normalized.sourceStrategy = 'graphql';
  return normalized;
}

/**
 * Pick the highest-width URL from an HTML srcset attribute.
 */
function pickHighestSrcsetUrl(srcset) {
  if (!srcset) return null;
  let bestUrl = null;
  let bestWidth = -1;
  for (const part of srcset.split(',')) {
    const trimmed = part.trim();
    const match = trimmed.match(/^(\S+)\s+(\d+)w$/);
    if (match) {
      const w = parseInt(match[2], 10);
      if (w > bestWidth) {
        bestWidth = w;
        bestUrl = decodeHtmlEntities(match[1]);
      }
    }
  }
  return bestUrl;
}

/**
 * Strategy 3: Public SSR Embed page HTML parser (uses crawler UA to receive SSR HTML).
 */
async function extractPostViaEmbed(target) {
  const embedUrl = `https://www.instagram.com/p/${target.shortcode}/embed/captioned/`;
  const res = await fetch(embedUrl, {
    headers: {
      'User-Agent': CRAWLER_GOOGLE_UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!res.ok) {
    throw new Error(`Embed endpoint returned HTTP ${res.status}`);
  }
  const html = await res.text();

  // 1. Try balanced JSON extraction for gql_data / shortcode_media
  const gqlData = extractBalancedJson(html, '"gql_data":');
  if (gqlData?.shortcode_media) {
    const normalized = normalizeGraphqlMedia(gqlData.shortcode_media, target);
    if (normalized.items.length > 0) {
      normalized.sourceStrategy = 'embed_gql';
      return normalized;
    }
  }

  // 1b. Try stringified contextJSON ("contextJSON":"{...}")
  const ctxMatch = html.match(/"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/);
  if (ctxMatch) {
    try {
      const ctxObj = JSON.parse(JSON.parse(ctxMatch[1]));
      if (ctxObj?.gql_data?.shortcode_media) {
        const normalized = normalizeGraphqlMedia(ctxObj.gql_data.shortcode_media, target);
        if (normalized.items.length > 0) {
          normalized.sourceStrategy = 'embed_context_json';
          return normalized;
        }
      }
    } catch {
      // Continue to HTML fallback
    }
  }

  // 2. Parse SSR HTML elements (EmbeddedMediaImage, video_url, UsernameText)
  const videoMatch =
    html.match(/"video_url"\s*:\s*"([^"]+)"/) ||
    html.match(/<video[^>]*src="([^"]+)"/i);
  const imgTagMatch = html.match(/<img[^>]*class="[^"]*EmbeddedMediaImage[^"]*"[^>]*>/i);
  const imgSrcMatch = imgTagMatch
    ? imgTagMatch[0].match(/\bsrc="([^"]+)"/i)
    : html.match(/<img[^>]*src="([^"]+)"[^>]*class="[^"]*EmbeddedMediaImage[^"]*"/i);
  const imgSrcsetMatch = imgTagMatch
    ? imgTagMatch[0].match(/\bsrcset="([^"]+)"/i)
    : null;

  const usernameMatch = html.match(/class="UsernameText"[^>]*>([^<]+)</i);
  const username = usernameMatch ? decodeHtmlEntities(usernameMatch[1].trim()) : 'instagram';

  const bestImageUrl =
    (imgSrcsetMatch ? pickHighestSrcsetUrl(imgSrcsetMatch[1]) : null) ||
    (imgSrcMatch ? decodeHtmlEntities(imgSrcMatch[1]) : null);

  if (videoMatch) {
    const videoUrl = decodeHtmlEntities(videoMatch[1]);
    const thumbUrl = bestImageUrl || videoUrl;
    return {
      type: target.type,
      isCarousel: false,
      requestedIndex: target.imgIndex,
      title: `${username} - ${target.type}`,
      author: { username },
      caption: '',
      items: [
        {
          index: 1,
          mediaType: 'video',
          url: videoUrl,
          thumbnailUrl: thumbUrl,
          filename: `${sanitizeFilenamePart(username)}_${target.shortcode}_1.mp4`,
        },
      ],
      sourceStrategy: 'embed_html',
    };
  }

  if (bestImageUrl) {
    return {
      type: target.type,
      isCarousel: false,
      requestedIndex: target.imgIndex,
      title: `${username} - Post`,
      author: { username },
      caption: '',
      items: [
        {
          index: 1,
          mediaType: 'image',
          url: bestImageUrl,
          thumbnailUrl: bestImageUrl,
          filename: `${sanitizeFilenamePart(username)}_${target.shortcode}_1.jpg`,
        },
      ],
      sourceStrategy: 'embed_html',
    };
  }

  throw new Error('Could not find media in embed HTML.');
}

/**
 * Strategy 4: OpenGraph meta extraction via Facebook crawler UA.
 */
async function extractPostViaOpenGraph(target) {
  const res = await fetch(target.canonicalUrl, {
    headers: {
      'User-Agent': CRAWLER_FB_UA,
      Accept: 'text/html',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!res.ok) {
    throw new Error(`OpenGraph endpoint returned HTTP ${res.status}`);
  }
  const html = await res.text();
  const ogVideo =
    html.match(/<meta[^>]+property="og:video:secure_url"[^>]+content="([^"]+)"/i)?.[1] ||
    html.match(/<meta[^>]+property="og:video"[^>]+content="([^"]+)"/i)?.[1];
  const ogImage = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1];
  const ogTitle = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1];

  const isVideo = Boolean(ogVideo);
  const mediaUrl = decodeHtmlEntities(ogVideo || ogImage);
  const thumbUrl = decodeHtmlEntities(ogImage || ogVideo);

  if (!mediaUrl) {
    throw new Error('No OpenGraph media tags found.');
  }

  return {
    type: target.type,
    isCarousel: false,
    requestedIndex: target.imgIndex,
    title: ogTitle ? decodeHtmlEntities(ogTitle) : `Instagram ${target.type}`,
    author: { username: target.username || 'instagram' },
    caption: '',
    items: [
      {
        index: 1,
        mediaType: isVideo ? 'video' : 'image',
        url: mediaUrl,
        thumbnailUrl: thumbUrl,
        filename: `${sanitizeFilenamePart(target.username || 'instagram')}_${target.shortcode}_1.${
          isVideo ? 'mp4' : 'jpg'
        }`,
      },
    ],
    sourceStrategy: 'opengraph',
  };
}

/**
 * Extract HD Profile Picture and profile metadata (with OpenGraph fallback on 429).
 */
async function extractProfile(target, sessionId) {
  try {
    const url = `https://i.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(
      target.username
    )}`;
    const data = await fetchJsonSafe(url, {
      headers: buildHeaders(sessionId, {
        Accept: 'application/json',
        Referer: `https://www.instagram.com/${target.username}/`,
      }),
    });

    const user = data?.data?.user;
    if (!user) {
      throw new Error(`Profile "${target.username}" not found.`);
    }

    const bestPic =
      pickHighestResolution(user.hd_profile_pic_versions) ||
      (user.hd_profile_pic_url_info?.url
        ? {
            url: user.hd_profile_pic_url_info.url,
            width: user.hd_profile_pic_url_info.width,
            height: user.hd_profile_pic_url_info.height,
          }
        : null) ||
      (user.profile_pic_url_hd
        ? { url: user.profile_pic_url_hd }
        : { url: user.profile_pic_url });

    return {
      type: 'profile',
      isCarousel: false,
      title: `${user.full_name || user.username} (@${user.username})`,
      author: {
        username: user.username,
        fullName: user.full_name || undefined,
        avatarUrl: bestPic.url,
      },
      caption: user.biography || '',
      items: [
        {
          index: 1,
          mediaType: 'image',
          url: bestPic.url,
          thumbnailUrl: bestPic.url,
          width: bestPic.width,
          height: bestPic.height,
          filename: `${sanitizeFilenamePart(user.username)}_profile_hd.jpg`,
        },
      ],
      sourceStrategy: 'web_profile_info',
    };
  } catch (apiErr) {
    // Fallback to OpenGraph profile page when anonymous API is rate-limited (HTTP 429)
    const res = await fetch(`https://www.instagram.com/${encodeURIComponent(target.username)}/`, {
      headers: {
        'User-Agent': CRAWLER_FB_UA,
        Accept: 'text/html',
      },
    });
    if (!res.ok) throw apiErr;
    const html = await res.text();
    const ogImg = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1];
    const ogTitle = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1];
    if (!ogImg) throw apiErr;

    const picUrl = decodeHtmlEntities(ogImg);
    return {
      type: 'profile',
      isCarousel: false,
      title: ogTitle ? decodeHtmlEntities(ogTitle) : `@${target.username}`,
      author: {
        username: target.username,
        avatarUrl: picUrl,
      },
      caption: '',
      items: [
        {
          index: 1,
          mediaType: 'image',
          url: picUrl,
          thumbnailUrl: picUrl,
          filename: `${sanitizeFilenamePart(target.username)}_profile_hd.jpg`,
        },
      ],
      sourceStrategy: 'opengraph_profile',
    };
  }
}

/**
 * Extract Stories for a user (requires sessionId because Instagram Stories are auth-gated).
 */
async function extractStories(target, sessionId) {
  if (!sessionId || !sessionId.trim()) {
    const err = new Error(
      'Instagram requires a session cookie (sessionid) to download Stories. Open Settings (gear icon) to add your sessionid locally.'
    );
    err.code = 'AUTH_REQUIRED';
    throw err;
  }

  // First resolve username -> user ID
  const profileUrl = `https://i.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(
    target.username
  )}`;
  const profileData = await fetchJsonSafe(profileUrl, {
    headers: buildHeaders(sessionId, { Accept: 'application/json' }),
  });
  const user = profileData?.data?.user;
  if (!user?.id) {
    throw new Error(`User "${target.username}" not found.`);
  }

  const storyUrl = `https://i.instagram.com/api/v1/feed/user/${user.id}/story/`;
  const storyData = await fetchJsonSafe(storyUrl, {
    headers: buildHeaders(sessionId, { Accept: 'application/json' }),
  });

  const reelItems = storyData?.reel?.items || [];
  if (reelItems.length === 0) {
    throw new Error(`No active stories found for @${target.username}.`);
  }

  const items = [];
  let requestedIndex;
  reelItems.forEach((rawItem, idx) => {
    const normalized = normalizeApiV1Item(rawItem, target, idx + 1);
    if (normalized.items[0]) {
      normalized.items[0].index = items.length + 1;
      if (target.storyId && String(rawItem.pk) === String(target.storyId)) {
        requestedIndex = normalized.items[0].index;
      }
      items.push(normalized.items[0]);
    }
  });

  return {
    type: 'story',
    isCarousel: items.length > 1,
    requestedIndex,
    title: `@${user.username} - Stories (${items.length})`,
    author: {
      username: user.username,
      fullName: user.full_name || undefined,
      avatarUrl: user.profile_pic_url_hd || user.profile_pic_url,
    },
    caption: '',
    items,
    sourceStrategy: 'story_api_v1',
  };
}

/**
 * Extract Story Highlights (requires sessionId).
 */
async function extractHighlight(target, sessionId) {
  if (!sessionId || !sessionId.trim()) {
    const err = new Error(
      'Instagram requires a session cookie (sessionid) to download Highlights. Open Settings (gear icon) to add your sessionid locally.'
    );
    err.code = 'AUTH_REQUIRED';
    throw err;
  }

  const url = `https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(
    `highlight:${target.highlightId}`
  )}`;
  const data = await fetchJsonSafe(url, {
    headers: buildHeaders(sessionId, { Accept: 'application/json' }),
  });

  const reel = data?.reels?.[`highlight:${target.highlightId}`] || data?.reels_media?.[0];
  const rawItems = reel?.items || [];
  if (rawItems.length === 0) {
    throw new Error('No media found in this Highlight.');
  }

  const owner = reel.user || {};
  const items = [];
  rawItems.forEach((rawItem, idx) => {
    const normalized = normalizeApiV1Item(rawItem, { ...target, username: owner.username }, idx + 1);
    if (normalized.items[0]) {
      normalized.items[0].index = items.length + 1;
      items.push(normalized.items[0]);
    }
  });

  return {
    type: 'highlight',
    isCarousel: items.length > 1,
    title: `${reel.title || 'Highlight'} (${items.length})`,
    author: {
      username: owner.username || 'instagram',
      fullName: owner.full_name || undefined,
      avatarUrl: owner.profile_pic_url || undefined,
    },
    caption: '',
    items,
    sourceStrategy: 'highlight_api_v1',
  };
}

/**
 * Strategy 2 (Primary anonymous): Fetch the post/reel SSR page with crawler UA
 * and extract the embedded full media JSON (supports Reels video_versions & Carousels).
 */
async function extractPostViaSsrPage(target) {
  const res = await fetch(target.canonicalUrl, {
    headers: {
      'User-Agent': CRAWLER_GOOGLE_UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!res.ok) {
    throw new Error(`SSR page returned HTTP ${res.status}`);
  }
  const html = await res.text();

  const findMediaNode = (node, requireExactCode) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findMediaNode(item, requireExactCode);
        if (found) return found;
      }
      return null;
    }
    const hasMediaFields = Boolean(
      node.video_versions || node.carousel_media || node.image_versions2
    );
    if (hasMediaFields && (node.code || node.pk)) {
      if (!requireExactCode || node.code === target.shortcode) {
        return node;
      }
    }
    for (const val of Object.values(node)) {
      const found = findMediaNode(val, requireExactCode);
      if (found) return found;
    }
    return null;
  };

  const scripts = [...html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)];
  let fallbackMedia = null;

  for (const match of scripts) {
    const rawJson = match[1];
    if (
      !rawJson.includes('video_versions') &&
      !rawJson.includes('carousel_media') &&
      !rawJson.includes('image_versions2')
    ) {
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      continue;
    }

    const exact = findMediaNode(parsed, true);
    if (exact) {
      const normalized = normalizeApiV1Item(exact, target);
      if (normalized.items.length > 0) {
        normalized.sourceStrategy = 'ssr_page';
        return normalized;
      }
    }

    if (!fallbackMedia) {
      fallbackMedia = findMediaNode(parsed, false);
    }
  }

  if (fallbackMedia) {
    const normalized = normalizeApiV1Item(fallbackMedia, target);
    if (normalized.items.length > 0) {
      normalized.sourceStrategy = 'ssr_page';
      return normalized;
    }
  }

  throw new Error('Could not find media JSON in SSR page.');
}

/**
 * Main extraction entry point.
 * @param {ReturnType<import('./urlParser').parseInstagramInput>} target
 * @param {{ sessionId?: string }} [options]
 */
async function extractInstagramMedia(target, options = {}) {
  const sessionId = options.sessionId || '';

  if (target.type === 'profile') {
    return extractProfile(target, sessionId);
  }
  if (target.type === 'story') {
    return extractStories(target, sessionId);
  }
  if (target.type === 'highlight') {
    return extractHighlight(target, sessionId);
  }

  // Post or Reel: try strategies in order of reliability & highest quality
  const errors = [];

  if (sessionId) {
    try {
      const res = await extractPostViaApiV1(target, sessionId);
      if (res.items.length > 0) return res;
    } catch (err) {
      errors.push(`API v1: ${err.message}`);
    }
  }

  try {
    const res = await extractPostViaGraphql(target, sessionId);
    if (res.items.length > 0) return res;
  } catch (err) {
    errors.push(`GraphQL: ${err.message}`);
  }

  try {
    const res = await extractPostViaSsrPage(target);
    if (res.items.length > 0) return res;
  } catch (err) {
    errors.push(`SSR Page: ${err.message}`);
  }

  try {
    const res = await extractPostViaEmbed(target);
    if (res.items.length > 0) return res;
  } catch (err) {
    errors.push(`Embed: ${err.message}`);
  }

  try {
    const res = await extractPostViaOpenGraph(target);
    if (res.items.length > 0) return res;
  } catch (err) {
    errors.push(`OpenGraph: ${err.message}`);
  }

  const combined = new Error(
    `Unable to extract media from Instagram. ${
      !sessionId
        ? 'If this is a private/age-gated post or Instagram is rate-limiting anonymous requests, try adding your sessionid in Settings. '
        : ''
    }Details: ${errors.join(' | ')}`
  );
  combined.details = errors;
  throw combined;
}

module.exports = {
  shortcodeToMediaId,
  pickHighestResolution,
  parseDashManifest,
  normalizeGraphqlMedia,
  normalizeApiV1Item,
  extractInstagramMedia,
};

/**
 * Parses Instagram URLs and usernames into structured targets.
 * Supports posts, carousels (including ?img_index=N), reels, stories, highlights, and profiles.
 */

const RESERVED_PATHS = new Set([
  'p',
  'reel',
  'reels',
  'tv',
  'stories',
  'explore',
  'direct',
  'accounts',
  'about',
  'legal',
  'developer',
  'privacy',
  'terms',
]);

/**
 * Normalize an input string (URL or @username) and classify its Instagram resource type.
 * @param {string} rawInput
 * @param {'auto'|'reel'|'post'|'profile'|'story'} [modeHint='auto']
 * @returns {{
 *   type: 'reel'|'post'|'story'|'highlight'|'profile',
 *   shortcode?: string,
 *   username?: string,
 *   storyId?: string,
 *   highlightId?: string,
 *   imgIndex?: number,
 *   canonicalUrl: string
 * }}
 */
function parseInstagramInput(rawInput, modeHint = 'auto') {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('Please provide an Instagram URL or username.');
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Please provide an Instagram URL or username.');
  }

  // Handle plain @username or username (especially in profile/story mode)
  if (!trimmed.includes('/') && !trimmed.includes('.')) {
    const cleanUser = trimmed.replace(/^@/, '').trim();
    if (!/^[a-zA-Z0-9._]{1,30}$/.test(cleanUser)) {
      throw new Error('Invalid Instagram username format.');
    }
    if (modeHint === 'story') {
      return {
        type: 'story',
        username: cleanUser,
        canonicalUrl: `https://www.instagram.com/stories/${cleanUser}/`,
      };
    }
    return {
      type: 'profile',
      username: cleanUser,
      canonicalUrl: `https://www.instagram.com/${cleanUser}/`,
    };
  }

  let url;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    url = new URL(withProto);
  } catch {
    throw new Error('Invalid URL format. Please paste a valid Instagram link.');
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host !== 'instagram.com' && host !== 'instagr.am') {
    throw new Error('Please provide a valid instagram.com link.');
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('The link does not point to a specific Instagram post, reel, story, or profile.');
  }

  const imgIndexParam = url.searchParams.get('img_index');
  const parsedImgIndex = imgIndexParam && /^\d+$/.test(imgIndexParam)
    ? Math.max(1, parseInt(imgIndexParam, 10))
    : undefined;

  const first = segments[0].toLowerCase();

  // Reel: /reel/<code>/ or /reels/<code>/
  if ((first === 'reel' || first === 'reels') && segments[1]) {
    const shortcode = segments[1];
    return {
      type: 'reel',
      shortcode,
      canonicalUrl: `https://www.instagram.com/reel/${shortcode}/`,
    };
  }

  // Post or IGTV: /p/<code>/ or /tv/<code>/
  if ((first === 'p' || first === 'tv') && segments[1]) {
    const shortcode = segments[1];
    return {
      type: 'post',
      shortcode,
      imgIndex: parsedImgIndex,
      canonicalUrl: `https://www.instagram.com/p/${shortcode}/`,
    };
  }

  // Stories: /stories/highlights/<id>/ or /stories/<username>/<storyId?>/
  if (first === 'stories' && segments[1]) {
    if (segments[1].toLowerCase() === 'highlights' && segments[2]) {
      const highlightId = segments[2];
      return {
        type: 'highlight',
        highlightId,
        canonicalUrl: `https://www.instagram.com/stories/highlights/${highlightId}/`,
      };
    }
    const username = segments[1];
    const storyId = segments[2] && /^\d+$/.test(segments[2]) ? segments[2] : undefined;
    return {
      type: 'story',
      username,
      storyId,
      canonicalUrl: storyId
        ? `https://www.instagram.com/stories/${username}/${storyId}/`
        : `https://www.instagram.com/stories/${username}/`,
    };
  }

  // Username-prefixed post/reel URL: /<username>/p/<code>/ or /<username>/reel/<code>/
  if (segments.length >= 3) {
    const second = segments[1].toLowerCase();
    if (second === 'p' || second === 'tv') {
      return {
        type: 'post',
        username: segments[0],
        shortcode: segments[2],
        imgIndex: parsedImgIndex,
        canonicalUrl: `https://www.instagram.com/p/${segments[2]}/`,
      };
    }
    if (second === 'reel' || second === 'reels') {
      return {
        type: 'reel',
        username: segments[0],
        shortcode: segments[2],
        canonicalUrl: `https://www.instagram.com/reel/${segments[2]}/`,
      };
    }
  }

  // Profile: /<username>/
  if (!RESERVED_PATHS.has(first) && /^[a-zA-Z0-9._]{1,30}$/.test(segments[0])) {
    const username = segments[0];
    if (modeHint === 'story') {
      return {
        type: 'story',
        username,
        canonicalUrl: `https://www.instagram.com/stories/${username}/`,
      };
    }
    return {
      type: 'profile',
      username,
      canonicalUrl: `https://www.instagram.com/${username}/`,
    };
  }

  throw new Error('Unsupported Instagram URL. Supported: Posts, Reels, Stories, and Profiles.');
}

function detectPlatform(hostname) {
  const host = hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host === 'instagram.com' || host === 'instagr.am') return 'instagram';
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') return 'youtube';
  if (host === 'tiktok.com' || host === 'vm.tiktok.com' || host === 'vt.tiktok.com') return 'tiktok';
  if (host === 'twitter.com' || host === 'x.com') return 'twitter';
  if (host === 'facebook.com' || host === 'fb.watch' || host === 'fb.com') return 'facebook';
  if (host === 'reddit.com' || host === 'redd.it') return 'reddit';
  if (host === 'vimeo.com' || host === 'player.vimeo.com') return 'vimeo';
  if (host === 'twitch.tv' || host === 'clips.twitch.tv') return 'twitch';
  return 'web';
}

/**
 * Parse any supported video/social URL (Instagram, YouTube, TikTok, X, Facebook, etc.)
 * or Instagram @username into a structured extraction target.
 * @param {string} rawInput
 * @param {'auto'|'reel'|'post'|'profile'|'story'} [modeHint='auto']
 */
function parseMediaInput(rawInput, modeHint = 'auto') {
  if (!rawInput || typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new Error('Please provide a video URL or Instagram @username.');
  }

  const trimmed = rawInput.trim();
  if (!trimmed.includes('/') && !trimmed.includes('.')) {
    return { ...parseInstagramInput(trimmed, modeHint), platform: 'instagram' };
  }

  let url;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    url = new URL(withProto);
  } catch {
    throw new Error('Invalid URL format. Please paste a valid video link.');
  }

  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname.includes('.')) {
    throw new Error('Invalid URL format. Please paste a valid http/https video link.');
  }

  const platform = detectPlatform(url.hostname);
  if (platform === 'instagram') {
    return { ...parseInstagramInput(trimmed, modeHint), platform: 'instagram' };
  }

  return {
    type: 'universal',
    platform,
    canonicalUrl: url.toString(),
  };
}

module.exports = {
  parseInstagramInput,
  parseMediaInput,
  detectPlatform,
};

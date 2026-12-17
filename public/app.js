(() => {
  const SESSION_KEY = 'instavault_sessionid';

  const TYPE_LABELS = {
    reel: '🎬 Detected: Instagram Reel',
    post: '🖼️ Detected: Instagram Post',
    profile: '👤 Detected: Instagram Profile',
    story: '⏱️ Detected: Instagram Story',
    highlight: '✨ Detected: Instagram Highlight',
    youtube: '▶️ Detected: YouTube (Video & MP3)',
    tiktok: '🎵 Detected: TikTok Video',
    twitter: '𝕏 Detected: X / Twitter Video',
    facebook: '📘 Detected: Facebook Video',
    reddit: '🤖 Detected: Reddit Video',
    vimeo: '🎞️ Detected: Vimeo Video',
    twitch: '🎮 Detected: Twitch Clip',
    web: '🌐 Detected: Video Link',
  };

  // DOM Elements
  const detectedBadge = document.getElementById('detectedBadge');
  const extractForm = document.getElementById('extractForm');
  const urlInput = document.getElementById('urlInput');
  const clearBtn = document.getElementById('clearBtn');
  const pasteBtn = document.getElementById('pasteBtn');
  const fetchBtn = document.getElementById('fetchBtn');
  const btnText = fetchBtn.querySelector('.btn-text');
  const spinner = fetchBtn.querySelector('.spinner');
  const statusBanner = document.getElementById('statusBanner');

  const resultsSection = document.getElementById('resultsSection');
  const authorAvatar = document.getElementById('authorAvatar');
  const resultTitle = document.getElementById('resultTitle');
  const resultMeta = document.getElementById('resultMeta');

  const carouselPrompt = document.getElementById('carouselPrompt');
  const carouselCount = document.getElementById('carouselCount');
  const carouselSubtext = document.getElementById('carouselSubtext');
  const selectedSlideNum = document.getElementById('selectedSlideNum');
  const downloadAllZipBtn = document.getElementById('downloadAllZipBtn');
  const downloadAllFilesBtn = document.getElementById('downloadAllFilesBtn');
  const downloadOnlyThisBtn = document.getElementById('downloadOnlyThisBtn');
  const mediaGrid = document.getElementById('mediaGrid');

  const installBtn = document.getElementById('installBtn');
  const settingsBtn = document.getElementById('settingsBtn');
  const settingsModal = document.getElementById('settingsModal');
  const closeSettingsBtn = document.getElementById('closeSettingsBtn');
  const sessionIdInput = document.getElementById('sessionIdInput');
  const saveSessionBtn = document.getElementById('saveSessionBtn');
  const clearSessionBtn = document.getElementById('clearSessionBtn');

  let currentResult = null;
  let selectedIndex = 1; // 1-based slide index for "Only This One"
  let deferredInstallPrompt = null;

  function detectLinkType(raw) {
    const val = (raw || '').trim();
    if (!val) return null;
    if (!val.includes('/') && !val.includes('.')) {
      return /^@?[a-zA-Z0-9._]{1,30}$/.test(val) ? 'profile' : null;
    }
    try {
      const u = new URL(/^https?:\/\//i.test(val) ? val : `https://${val}`);
      const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
      if (!host.includes('.')) return null;

      if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') return 'youtube';
      if (host === 'tiktok.com' || host === 'vm.tiktok.com' || host === 'vt.tiktok.com') return 'tiktok';
      if (host === 'twitter.com' || host === 'x.com') return 'twitter';
      if (host === 'facebook.com' || host === 'fb.watch' || host === 'fb.com') return 'facebook';
      if (host === 'reddit.com' || host === 'redd.it') return 'reddit';
      if (host === 'vimeo.com' || host === 'player.vimeo.com') return 'vimeo';
      if (host === 'twitch.tv' || host === 'clips.twitch.tv') return 'twitch';

      if (host !== 'instagram.com' && host !== 'instagr.am') return 'web';
      const segs = u.pathname.split('/').filter(Boolean);
      if (!segs.length) return null;
      const first = segs[0].toLowerCase();
      if (first === 'reel' || first === 'reels') return 'reel';
      if (first === 'p' || first === 'tv') return 'post';
      if (first === 'stories') return segs[1]?.toLowerCase() === 'highlights' ? 'highlight' : 'story';
      if (segs.length >= 3) {
        const second = segs[1].toLowerCase();
        if (second === 'reel' || second === 'reels') return 'reel';
        if (second === 'p' || second === 'tv') return 'post';
      }
      return 'profile';
    } catch {
      return null;
    }
  }

  function updateDetectedBadge(raw) {
    const type = detectLinkType(raw);
    if (type && TYPE_LABELS[type]) {
      detectedBadge.textContent = TYPE_LABELS[type];
      detectedBadge.classList.remove('hidden');
    } else {
      detectedBadge.classList.add('hidden');
    }
  }

  // Register Service Worker for PWA
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Handle PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.classList.remove('hidden');
  });

  installBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.classList.add('hidden');
  });

  // Input helpers
  urlInput.addEventListener('input', () => {
    clearBtn.classList.toggle('hidden', !urlInput.value.trim());
    updateDetectedBadge(urlInput.value);
  });

  clearBtn.addEventListener('click', () => {
    urlInput.value = '';
    clearBtn.classList.add('hidden');
    updateDetectedBadge('');
    hideStatus();
    urlInput.focus();
  });

  pasteBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        urlInput.value = text.trim();
        clearBtn.classList.remove('hidden');
        updateDetectedBadge(urlInput.value);
      }
    } catch {
      showStatus('Clipboard permission denied. Please paste manually with Ctrl+V.', 'info');
    }
  });

  // Settings Modal
  settingsBtn.addEventListener('click', () => {
    sessionIdInput.value = localStorage.getItem(SESSION_KEY) || '';
    settingsModal.classList.remove('hidden');
  });

  closeSettingsBtn.addEventListener('click', () => {
    settingsModal.classList.add('hidden');
  });

  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) settingsModal.classList.add('hidden');
  });

  saveSessionBtn.addEventListener('click', () => {
    const val = sessionIdInput.value.trim();
    if (val) {
      localStorage.setItem(SESSION_KEY, val);
    } else {
      localStorage.removeItem(SESSION_KEY);
    }
    settingsModal.classList.add('hidden');
    showStatus('Session cookie saved locally.', 'info');
  });

  clearSessionBtn.addEventListener('click', () => {
    sessionIdInput.value = '';
    localStorage.removeItem(SESSION_KEY);
    settingsModal.classList.add('hidden');
    showStatus('Session cookie cleared.', 'info');
  });

  // Status & Loading Helpers
  function showStatus(message, type = 'error') {
    statusBanner.textContent = message;
    statusBanner.className = `status-banner ${type}`;
    statusBanner.classList.remove('hidden');
  }

  function hideStatus() {
    statusBanner.classList.add('hidden');
  }

  function setLoading(isLoading) {
    fetchBtn.disabled = isLoading;
    spinner.classList.toggle('hidden', !isLoading);
    btnText.textContent = isLoading ? 'Fetching...' : 'Fetch & Download';
  }

  // Build Lossless Download URL
  function getDownloadUrl(item) {
    const params = new URLSearchParams({
      url: item.url,
      filename: item.filename,
    });
    if (item.audioUrl) params.set('audioUrl', item.audioUrl);
    if (item.fallbackUrl) params.set('fallbackUrl', item.fallbackUrl);
    return `/api/download?${params.toString()}`;
  }

  function getProxyUrl(rawUrl) {
    return `/api/proxy?url=${encodeURIComponent(rawUrl)}`;
  }

  function triggerSingleDownload(item) {
    const a = document.createElement('a');
    a.href = getDownloadUrl(item);
    a.download = item.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const isIOS =
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  async function fetchItemAsFile(item) {
    const res = await fetch(getDownloadUrl(item));
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    const blob = await res.blob();
    const fallbackMime = item.mediaType === 'video' ? 'video/mp4' : 'image/jpeg';
    const mimeType = blob.type && blob.type !== 'application/octet-stream' ? blob.type : fallbackMime;
    return new File([blob], item.filename, { type: mimeType });
  }

  async function saveToGalleryOrDownload(items, btnEl) {
    if (!isIOS || !navigator.share) {
      items.forEach((item, idx) => {
        setTimeout(() => triggerSingleDownload(item), idx * 450);
      });
      return;
    }

    const originalText = btnEl.textContent;

    // If a file was already fetched and waiting for a fresh user tap on iOS
    if (btnEl._pendingFiles) {
      const files = btnEl._pendingFiles;
      btnEl._pendingFiles = null;
      try {
        await navigator.share({ files });
        btnEl.textContent = originalText;
        return;
      } catch (err) {
        if (err.name === 'AbortError') {
          btnEl.textContent = originalText;
          return;
        }
      }
    }

    btnEl.disabled = true;
    btnEl.textContent = items.length > 1 ? `Preparing ${items.length} items...` : 'Preparing...';

    try {
      const files = await Promise.all(items.map(fetchItemAsFile));
      if (navigator.canShare && navigator.canShare({ files })) {
        try {
          await navigator.share({ files });
          btnEl.textContent = originalText;
          return;
        } catch (err) {
          if (err.name === 'AbortError') {
            btnEl.textContent = originalText;
            return;
          }
          if (err.name === 'NotAllowedError') {
            // iOS user-gesture timer expired during download; cache files for immediate next tap
            btnEl._pendingFiles = files;
            btnEl.textContent = 'Tap to Save to Photos';
            showStatus('Ready! Tap "Tap to Save to Photos" and choose Save Image / Save Video.', 'info');
            return;
          }
        }
      }
      // Fallback to standard Files download if Web Share files not supported
      items.forEach((item, idx) => {
        setTimeout(() => triggerSingleDownload(item), idx * 450);
      });
      btnEl.textContent = originalText;
    } catch (err) {
      showStatus(err.message, 'error');
      btnEl.textContent = originalText;
    } finally {
      btnEl.disabled = false;
    }
  }

  // Render Extraction Results
  function renderResults(result) {
    currentResult = result;
    resultsSection.classList.remove('hidden');

    resultTitle.textContent = result.title || 'Instagram Media';
    const countLabel = result.items.length === 1 ? '1 item' : `${result.items.length} items`;
    resultMeta.textContent = `@${result.author?.username || 'instagram'} · ${countLabel} · Source: ${result.sourceStrategy || 'direct'}`;

    if (result.author?.avatarUrl) {
      authorAvatar.src = getProxyUrl(result.author.avatarUrl);
      authorAvatar.classList.remove('hidden');
    } else {
      authorAvatar.classList.add('hidden');
    }

    // Default selected slide for "Only This One"
    selectedIndex =
      result.requestedIndex && result.requestedIndex <= result.items.length
        ? result.requestedIndex
        : 1;

    // Show Carousel "All or Only This One" Prompt when > 1 item
    if (result.isCarousel && result.items.length > 1) {
      carouselPrompt.classList.remove('hidden');
      carouselCount.textContent = String(result.items.length);
      selectedSlideNum.textContent = String(selectedIndex);
      carouselSubtext.textContent = result.requestedIndex
        ? `Your link pointed to Slide #${result.requestedIndex}. Download all ${result.items.length} items or only Slide #${selectedIndex}?`
        : 'Click any slide below to select it, or download all items at original quality.';
    } else {
      carouselPrompt.classList.add('hidden');
    }

    renderMediaCards();
  }

  async function downloadUniversalItem(item, mode, quality, btnEl) {
    const originalText = btnEl.textContent;
    btnEl.disabled = true;
    btnEl.textContent = mode === 'mp3' ? 'Converting to MP3...' : 'Preparing Full HD MP4...';
    hideStatus();

    try {
      const filename = mode === 'mp3' ? (item.mp3Filename || 'audio.mp3') : (item.filename || 'video.mp4');
      const params = new URLSearchParams({
        url: item.sourceUrl || item.url,
        mode,
        quality,
        filename,
      });

      const res = await fetch(`/api/universal-download?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Download failed (HTTP ${res.status})`);
      }

      const blob = await res.blob();
      if (isIOS && navigator.share) {
        const mimeType = mode === 'mp3' ? 'audio/mpeg' : 'video/mp4';
        const file = new File([blob], filename, { type: mimeType });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file] });
          return;
        }
      }

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      if (err.name !== 'AbortError') {
        showStatus(err.message || 'Failed to download media.', 'error');
      }
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = originalText;
    }
  }

  function renderMediaCards() {
    mediaGrid.innerHTML = '';
    if (!currentResult?.items?.length) return;

    currentResult.items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'media-card';
      if (currentResult.isCarousel && item.index === selectedIndex) {
        card.classList.add('selected');
      }

      const isLandscape = Boolean(item.isUniversal && (!item.height || (item.width && item.width >= item.height)));
      const resText =
        item.width && item.height
          ? `${item.width} × ${item.height} · Max Original ${item.mediaType.toUpperCase()}`
          : `Original ${item.mediaType.toUpperCase()} (Max Quality)`;

      const defaultBtnLabel = item.isUniversal
        ? 'Download Video (MP4)'
        : isIOS
          ? 'Save to Photos'
          : 'Download';

      const formatControlsHtml = item.isUniversal
        ? `
          <div class="format-controls">
            <div class="format-tabs" role="tablist">
              <button type="button" class="format-tab active" data-mode="video">🎬 Video (MP4)</button>
              <button type="button" class="format-tab" data-mode="mp3">🎵 Only MP3</button>
            </div>
            <select class="quality-select" aria-label="Select quality"></select>
          </div>
        `
        : '';

      card.innerHTML = `
        <div class="media-thumb-wrap ${isLandscape ? 'landscape' : ''}">
          <img class="media-thumb" src="${getProxyUrl(item.thumbnailUrl)}" alt="Slide ${item.index}" loading="lazy" />
          <span class="badge-top-left">${item.index} / ${currentResult.items.length}</span>
          <span class="badge-top-right">${item.isUniversal ? (currentResult.platform || 'VIDEO').toUpperCase() : item.mediaType === 'video' ? 'VIDEO' : 'PHOTO'}</span>
        </div>
        <div class="media-card-body">
          <p class="media-res">${resText}</p>
          ${formatControlsHtml}
          <div class="media-card-actions">
            <button class="btn btn-primary card-download-btn" type="button">
              ${defaultBtnLabel}
            </button>
          </div>
        </div>
      `;

      const cardBtn = card.querySelector('.card-download-btn');

      if (item.isUniversal) {
        let selectedMode = 'video';
        const tabs = card.querySelectorAll('.format-tab');
        const qualitySelect = card.querySelector('.quality-select');

        const populateQualities = (mode) => {
          const list = mode === 'mp3' ? (item.audioQualities || []) : (item.videoQualities || []);
          qualitySelect.innerHTML = list
            .map((q) => `<option value="${q.quality}">${q.label}</option>`)
            .join('');
          // Default to 1080p Full HD if available for video, or 320 kbps for MP3
          if (mode === 'video') {
            const has1080 = list.some((q) => q.quality === '1080');
            if (has1080) qualitySelect.value = '1080';
          }
          cardBtn.textContent = mode === 'mp3' ? 'Download MP3 Audio' : 'Download Video (MP4)';
        };

        populateQualities('video');

        tabs.forEach((tab) => {
          tab.addEventListener('click', (e) => {
            e.stopPropagation();
            selectedMode = tab.dataset.mode;
            tabs.forEach((t) => t.classList.toggle('active', t === tab));
            populateQualities(selectedMode);
          });
        });

        qualitySelect.addEventListener('click', (e) => e.stopPropagation());

        cardBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          downloadUniversalItem(item, selectedMode, qualitySelect.value, cardBtn);
        });
      } else {
        cardBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          saveToGalleryOrDownload([item], cardBtn);
        });
      }

      // Clicking card selects it for "Only This One"
      card.addEventListener('click', (e) => {
        if (e.target.closest('button') || e.target.closest('select')) return;
        selectedIndex = item.index;
        selectedSlideNum.textContent = String(selectedIndex);
        renderMediaCards();
      });

      mediaGrid.appendChild(card);
    });
  }

  // Carousel Actions
  if (isIOS) {
    downloadAllFilesBtn.textContent = 'Save All to Photos';
  }

  downloadOnlyThisBtn.addEventListener('click', () => {
    if (!currentResult) return;
    const item = currentResult.items.find((i) => i.index === selectedIndex) || currentResult.items[0];
    if (item) saveToGalleryOrDownload([item], downloadOnlyThisBtn);
  });

  downloadAllFilesBtn.addEventListener('click', () => {
    if (!currentResult?.items?.length) return;
    saveToGalleryOrDownload(currentResult.items, downloadAllFilesBtn);
  });

  downloadAllZipBtn.addEventListener('click', async () => {
    if (!currentResult?.items?.length) return;
    const originalText = downloadAllZipBtn.textContent;
    downloadAllZipBtn.disabled = true;
    downloadAllZipBtn.textContent = 'Creating ZIP...';

    try {
      const zipName = `${currentResult.author?.username || 'instagram'}_carousel.zip`;
      const res = await fetch('/api/download-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: currentResult.items.map((i) => ({
            url: i.url,
            filename: i.filename,
            ...(i.audioUrl ? { audioUrl: i.audioUrl } : {}),
            ...(i.fallbackUrl ? { fallbackUrl: i.fallbackUrl } : {}),
          })),
          zipName,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to build ZIP archive.');
      }

      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = zipName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      showStatus(err.message, 'error');
    } finally {
      downloadAllZipBtn.disabled = false;
      downloadAllZipBtn.textContent = originalText;
    }
  });

  // Extract Form Submit
  async function handleExtract(e) {
    if (e) e.preventDefault();
    const rawUrl = urlInput.value.trim();
    if (!rawUrl) return;

    hideStatus();
    setLoading(true);

    try {
      const sessionId = localStorage.getItem(SESSION_KEY) || '';
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: rawUrl,
          mode: 'auto',
          sessionId,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data.code === 'AUTH_REQUIRED') {
          showStatus(data.error, 'error');
          settingsModal.classList.remove('hidden');
        } else {
          showStatus(data.error || 'Could not extract media from this link.', 'error');
        }
        return;
      }

      renderResults(data.result);
    } catch (err) {
      showStatus(`Network error: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }

  extractForm.addEventListener('submit', handleExtract);

  // Support Web Share Target (?url=... or ?text=...)
  const params = new URLSearchParams(window.location.search);
  const sharedUrl = params.get('url') || params.get('text');
  if (sharedUrl && sharedUrl.includes('instagram.com')) {
    const match = sharedUrl.match(/https?:\/\/[^\s]+instagram\.com[^\s]*/i);
    if (match) {
      urlInput.value = match[0];
      clearBtn.classList.remove('hidden');
      handleExtract();
    }
  }
})();

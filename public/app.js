(() => {
  const SESSION_KEY = 'instavault_sessionid';

  const TYPE_LABELS = {
    reel: '🎬 Detected: Reel',
    post: '🖼️ Detected: Post / Carousel',
    profile: '👤 Detected: Profile Picture',
    story: '⏱️ Detected: Story',
    highlight: '✨ Detected: Highlight',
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
      if (host !== 'instagram.com' && host !== 'instagr.am') return null;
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

  function renderMediaCards() {
    mediaGrid.innerHTML = '';
    if (!currentResult?.items?.length) return;

    currentResult.items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'media-card';
      if (currentResult.isCarousel && item.index === selectedIndex) {
        card.classList.add('selected');
      }

      const resText =
        item.width && item.height
          ? `${item.width} × ${item.height} · Original ${item.mediaType.toUpperCase()}`
          : `Original ${item.mediaType.toUpperCase()} (Max Quality)`;

      card.innerHTML = `
        <div class="media-thumb-wrap">
          <img class="media-thumb" src="${getProxyUrl(item.thumbnailUrl)}" alt="Slide ${item.index}" loading="lazy" />
          <span class="badge-top-left">${item.index} / ${currentResult.items.length}</span>
          <span class="badge-top-right">${item.mediaType === 'video' ? 'VIDEO' : 'PHOTO'}</span>
        </div>
        <div class="media-card-body">
          <p class="media-res">${resText}</p>
          <div class="media-card-actions">
            <a class="btn btn-primary" href="${getDownloadUrl(item)}" download="${item.filename}">
              Download
            </a>
          </div>
        </div>
      `;

      // Clicking card selects it for "Only This One"
      card.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        selectedIndex = item.index;
        selectedSlideNum.textContent = String(selectedIndex);
        renderMediaCards();
      });

      mediaGrid.appendChild(card);
    });
  }

  // Carousel Actions
  downloadOnlyThisBtn.addEventListener('click', () => {
    if (!currentResult) return;
    const item = currentResult.items.find((i) => i.index === selectedIndex) || currentResult.items[0];
    if (item) triggerSingleDownload(item);
  });

  downloadAllFilesBtn.addEventListener('click', () => {
    if (!currentResult?.items?.length) return;
    currentResult.items.forEach((item, idx) => {
      setTimeout(() => triggerSingleDownload(item), idx * 450);
    });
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
          items: currentResult.items.map((i) => ({ url: i.url, filename: i.filename })),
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

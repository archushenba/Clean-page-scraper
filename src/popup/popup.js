(function () {
  'use strict';

  const state = {
    activeTab: 'reader',
    aiPreset: 'rewrite',
    scrapeMode: 'url', // 'url' (deterministic across all browsers) | 'live' (active tab DOM)
    activeTabId: null,
    activeTabUrl: '',
    result: null,
  };

  const els = {
    modeUrlBtn: document.getElementById('modeUrlBtn'),
    modeLiveBtn: document.getElementById('modeLiveBtn'),
    rescrapeBtn: document.getElementById('rescrapeBtn'),
    urlForm: document.getElementById('urlForm'),
    urlInput: document.getElementById('urlInput'),
    pageTitle: document.getElementById('pageTitle'),
    domainBadge: document.getElementById('domainBadge'),
    siteVerifyBadge: document.getElementById('siteVerifyBadge'),
    wordStat: document.getElementById('wordStat'),
    readStat: document.getElementById('readStat'),
    noiseStat: document.getElementById('noiseStat'),
    loadingState: document.getElementById('loadingState'),
    errorState: document.getElementById('errorState'),
    errorTitle: document.getElementById('errorTitle'),
    errorMsg: document.getElementById('errorMsg'),
    readerView: document.getElementById('readerView'),
    codeView: document.getElementById('codeView'),
    promptView: document.getElementById('promptView'),
    promptPreview: document.getElementById('promptPreview'),
    presetBtns: Array.from(document.querySelectorAll('.preset-btn')),
    aiOutputInput: document.getElementById('aiOutputInput'),
    verifySeoBtn: document.getElementById('verifySeoBtn'),
    clearVerifyBtn: document.getElementById('clearVerifyBtn'),
    seoVerifyResult: document.getElementById('seoVerifyResult'),
    copyBtn: document.getElementById('copyBtn'),
    tabs: Array.from(document.querySelectorAll('.tab')),
    exportBtns: Array.from(document.querySelectorAll('.export-btn')),
    menuToggle: document.getElementById('popupMenuToggle'),
    menuDropdown: document.getElementById('popupMenuDropdown'),
  };

  function setControlsEnabled(enabled) {
    els.copyBtn.disabled = !enabled;
    els.exportBtns.forEach((btn) => {
      btn.disabled = !enabled;
    });
  }

  function updateModeButtons(mode) {
    state.scrapeMode = mode;
    els.modeUrlBtn.classList.toggle('active', mode === 'url');
    els.modeLiveBtn.classList.toggle('active', mode === 'live');
  }

  function showLoading() {
    els.loadingState.classList.remove('hidden');
    els.errorState.classList.add('hidden');
    els.readerView.classList.add('hidden');
    els.codeView.classList.add('hidden');
    els.promptView.classList.add('hidden');
    els.seoVerifyResult.classList.add('hidden');
    els.seoVerifyResult.replaceChildren();
    els.siteVerifyBadge.classList.add('hidden');
    els.siteVerifyBadge.classList.remove('stat-verified', 'stat-invalid', 'stat-partial', 'stat-pending');
    els.siteVerifyBadge.textContent = '';
    setControlsEnabled(false);
  }

  function showError(title, message) {
    els.loadingState.classList.add('hidden');
    els.errorState.classList.remove('hidden');
    els.readerView.classList.add('hidden');
    els.codeView.classList.add('hidden');
    els.promptView.classList.add('hidden');
    els.siteVerifyBadge.classList.add('hidden');
    els.siteVerifyBadge.classList.remove('stat-verified', 'stat-invalid', 'stat-partial', 'stat-pending');
    els.siteVerifyBadge.textContent = '';
    els.errorTitle.textContent = title;
    els.errorMsg.textContent = message;
    els.pageTitle.textContent = title;
    setControlsEnabled(false);
  }

  function renderReaderBlocks(blocks) {
    const frag = document.createDocumentFragment();

    if (!blocks || blocks.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = 'No readable article blocks were detected on this page.';
      frag.appendChild(empty);
      els.readerView.replaceChildren(frag);
      return;
    }

    for (const block of blocks) {
      if (block.type === 'heading') {
        const lvl = Math.min(6, Math.max(1, Number(block.level) || 2));
        const h = document.createElement(`h${lvl}`);
        h.textContent = block.text;
        frag.appendChild(h);
      } else if (block.type === 'paragraph') {
        const p = document.createElement('p');
        p.textContent = block.text;
        frag.appendChild(p);
      } else if (block.type === 'blockquote') {
        const bq = document.createElement('blockquote');
        bq.textContent = block.text;
        frag.appendChild(bq);
      } else if (block.type === 'code') {
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = block.text;
        pre.appendChild(code);
        frag.appendChild(pre);
      } else if (block.type === 'list') {
        const listEl = document.createElement(block.ordered ? 'ol' : 'ul');
        for (const item of block.items || []) {
          const li = document.createElement('li');
          li.textContent = item;
          listEl.appendChild(li);
        }
        frag.appendChild(listEl);
      } else if (block.type === 'table') {
        const table = document.createElement('table');
        if (block.headers && block.headers.length > 0) {
          const thead = document.createElement('thead');
          const tr = document.createElement('tr');
          for (const hText of block.headers) {
            const th = document.createElement('th');
            th.textContent = hText;
            tr.appendChild(th);
          }
          thead.appendChild(tr);
          table.appendChild(thead);
        }
        const tbody = document.createElement('tbody');
        for (const row of block.rows || []) {
          const tr = document.createElement('tr');
          for (const cellText of row) {
            const td = document.createElement('td');
            td.textContent = cellText;
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        frag.appendChild(table);
      }
    }

    els.readerView.replaceChildren(frag);
  }

  function buildJsonPayload(result) {
    return JSON.stringify(
      {
        title: result.title,
        url: result.url,
        domain: result.domain,
        mode: result.sourceMode || state.scrapeMode,
        wordCount: result.wordCount,
        readingTimeMinutes: result.readingTimeMinutes,
        readingTimeSeconds: result.readingTimeSeconds,
        readingTimeLabel: result.readingTimeLabel,
        siteVerification: result.siteVerification || null,
        seo: result.seo || null,
        blocks: result.blocks,
      },
      null,
      2
    );
  }

  function buildAiPromptText(result) {
    if (!result) return '';
    if (typeof window.CleanPageExtractor?.buildSeoLockedAiPrompt === 'function') {
      return window.CleanPageExtractor.buildSeoLockedAiPrompt(result, state.aiPreset);
    }
    return result.markdown || '';
  }

  function renderSeoVerification() {
    if (!state.result) return;
    const aiOutput = els.aiOutputInput.value.trim();
    const verification = window.CleanPageExtractor.verifySeoPreservation(
      state.result,
      aiOutput || buildAiPromptText(state.result)
    );
    const box = els.seoVerifyResult;
    box.classList.remove('hidden', 'pass', 'fail');

    if (!verification || !verification.ok) {
      box.classList.add('fail');
      const msg = document.createElement('div');
      msg.className = 'seo-verify-summary';
      msg.textContent = verification?.error || 'Unable to verify SEO.';
      box.replaceChildren(msg);
      return;
    }

    box.classList.add(verification.passed ? 'pass' : 'fail');
    const frag = document.createDocumentFragment();
    const summary = document.createElement('div');
    summary.className = 'seo-verify-summary';
    summary.textContent = verification.passed
      ? `✅ ${aiOutput ? '' : 'Generated prompt — '}${verification.summary}`
      : `⚠️ ${aiOutput ? '' : 'Generated prompt — '}${verification.summary}`;
    frag.appendChild(summary);

    const list = document.createElement('ul');
    list.className = 'seo-verify-list';
    for (const check of verification.checks) {
      const li = document.createElement('li');
      li.className = `seo-verify-item ${check.status}`;
      const icon = check.status === 'pass' ? '✔' : '✖';
      li.textContent = `${icon} ${check.label}: ${check.detail}`;
      list.appendChild(li);
    }
    frag.appendChild(list);
    box.replaceChildren(frag);
  }

  function getActiveCopyContent() {
    if (!state.result) return { label: 'Copy Markdown', text: '' };
    if (state.activeTab === 'text') {
      return { label: 'Copy Plain Text', text: state.result.plainText || '' };
    }
    if (state.activeTab === 'json') {
      return { label: 'Copy JSON', text: buildJsonPayload(state.result) };
    }
    if (state.activeTab === 'prompt') {
      return { label: 'Copy AI Prompt', text: buildAiPromptText(state.result) };
    }
    return { label: 'Copy Markdown', text: state.result.markdown || '' };
  }

  function renderActiveTab() {
    if (!state.result) return;
    els.loadingState.classList.add('hidden');
    els.errorState.classList.add('hidden');

    if (state.activeTab === 'reader') {
      els.codeView.classList.add('hidden');
      els.promptView.classList.add('hidden');
      els.readerView.classList.remove('hidden');
      renderReaderBlocks(state.result.blocks);
    } else if (state.activeTab === 'prompt') {
      els.readerView.classList.add('hidden');
      els.codeView.classList.add('hidden');
      els.promptView.classList.remove('hidden');
      els.promptPreview.textContent = buildAiPromptText(state.result);
    } else {
      els.readerView.classList.add('hidden');
      els.promptView.classList.add('hidden');
      els.codeView.classList.remove('hidden');
      if (state.activeTab === 'markdown') {
        els.codeView.textContent = state.result.markdown || '';
      } else if (state.activeTab === 'text') {
        els.codeView.textContent = state.result.plainText || '';
      } else if (state.activeTab === 'json') {
        els.codeView.textContent = buildJsonPayload(state.result);
      }
    }

    const { label } = getActiveCopyContent();
    els.copyBtn.textContent = label;
  }

  const VERIFIED_SITES_KEY = 'cleanpage_verified_sites_v1';
  const COMPANION_SESSION_KEY = 'cleanpage_companion_session_v1';

  function loadVerifiedSiteRecords() {
    try {
      const raw = window.localStorage.getItem(VERIFIED_SITES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_err) {
      return [];
    }
  }

  function saveVerifiedSiteRecord(result, verification) {
    if (!verification || verification.status !== 'verified' || !verification.contentHash || !result?.url) {
      return;
    }
    try {
      const records = loadVerifiedSiteRecords();
      const exists = records.some(
        (rec) => rec.url === result.url && rec.contentHash === verification.contentHash
      );
      if (exists) return;
      const updated = [
        {
          url: result.url,
          domain: result.domain || '',
          contentHash: verification.contentHash,
          savedAt: Date.now(),
        },
        ...records,
      ].slice(0, 200);
      window.localStorage.setItem(VERIFIED_SITES_KEY, JSON.stringify(updated));
    } catch (_err) {
      // Ignore storage quota errors
    }
  }

  async function runSiteCrossCheck(result) {
    const records = loadVerifiedSiteRecords();
    const local = window.CleanPageExtractor.verifySiteOrigin(result, records);
    let verification = {
      ...local,
      status: local.status === 'invalid' ? 'verification_failed' : 'partially_verified',
      label: local.status === 'invalid' ? 'Verification Failed' : 'Partially Verified',
      source: 'local',
      verifiedAt: new Date().toISOString(),
    };

    try {
      const session = await window.CleanPageAPI.getSessionStorage(COMPANION_SESSION_KEY);
      if (session?.baseUrl && session?.token) {
        const response = await fetch(`${session.baseUrl}/api/verify/site`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            url: result.url,
            domain: result.domain,
            title: result.title,
            canonical: result.seo?.canonical || '',
            ogUrl: result.seo?.openGraph?.url || '',
            contentHash: local.contentHash,
            localStatus: local.status === 'verified' ? 'verified' : 'verification_failed',
          }),
          cache: 'no-store',
        });
        const crossCheck = await response.json();
        if (!response.ok) throw new Error(crossCheck.error || `Verification API returned HTTP ${response.status}.`);
        verification = {
          ...local,
          status: crossCheck.status,
          label: crossCheck.status === 'verified' ? 'Verified' :
            crossCheck.status === 'partially_verified' ? 'Partially Verified' :
              crossCheck.status === 'verification_failed' ? 'Verification Failed' : 'Pending',
          reason: crossCheck.message || local.reason,
          source: 'local+mcp',
          mcpResults: crossCheck.mcpResults,
          verifiedAt: new Date().toISOString(),
        };
      }
    } catch (error) {
      verification = {
        ...verification,
        status: 'partially_verified',
        label: 'Partially Verified',
        reason: `Local checks passed, but independent verification failed: ${error.message}`,
      };
    }

    if (verification.status === 'verified') {
      saveVerifiedSiteRecord(result, verification);
    }
    result.siteVerification = verification;
    return verification;
  }

  function updateMeta(result) {
    els.pageTitle.textContent = result.title || 'Untitled Page';
    els.domainBadge.textContent = result.domain || 'local page';
    els.wordStat.textContent = `${result.wordCount} words`;
    els.readStat.textContent = `${result.readingTimeLabel || `${result.readingTimeMinutes} min`} read`;
    els.noiseStat.textContent = `${result.strippedCount} noise stripped`;

    const sv = result.siteVerification;
    if (sv) {
      els.siteVerifyBadge.classList.remove('hidden', 'stat-verified', 'stat-invalid', 'stat-partial', 'stat-pending');
      const statusClass = sv.status === 'verified' ? 'stat-verified' :
        sv.status === 'verification_failed' || sv.status === 'invalid' ? 'stat-invalid' :
          sv.status === 'pending' ? 'stat-pending' : 'stat-partial';
      els.siteVerifyBadge.classList.add(statusClass);
      els.siteVerifyBadge.textContent = sv.label || 'Partially Verified';
      els.siteVerifyBadge.title = sv.reason || '';
    } else {
      els.siteVerifyBadge.classList.add('hidden');
    }

    if (result.url) {
      els.urlInput.value = result.url;
    }
  }

  async function scrapeLiveTab(tabId) {
    const result = await window.CleanPageAPI.executeScriptFile(tabId, 'src/content/extractor.js');
    if (result && result.ok) {
      result.sourceMode = 'live';
    }
    return result;
  }

  function isAuthenticatedSpaUrl(rawUrl) {
    try {
      const hostname = new URL(rawUrl).hostname.toLowerCase();
      return hostname === 'chatgpt.com' || hostname === 'chat.openai.com';
    } catch (_error) {
      return false;
    }
  }

  async function scrapeByUrl(targetUrl, allowLiveFallback) {
    const { html, finalUrl } = await window.CleanPageAPI.fetchUrlHtml(targetUrl);
    const result = window.CleanPageExtractor.extractFromHtmlString(html, finalUrl);

    // If the URL serves an empty client-rendered SPA shell, fall back to live DOM when on active tab
    if (allowLiveFallback && state.activeTabId && (!result?.ok || result.wordCount < 15)) {
      const liveResult = await scrapeLiveTab(state.activeTabId);
      if (liveResult && liveResult.ok && liveResult.wordCount > (result?.wordCount || 0)) {
        updateModeButtons('live');
        return liveResult;
      }
    }
    return result;
  }

  async function runScrape({ targetUrl, mode } = {}) {
    showLoading();
    try {
      const activeMode = mode || state.scrapeMode;
      const urlToScrape = targetUrl !== undefined ? targetUrl : els.urlInput.value.trim();

      let result = null;
      if (activeMode === 'url') {
        const canFallbackToLive =
          Boolean(state.activeTabId) &&
          Boolean(state.activeTabUrl) &&
          window.CleanPageExtractor.cleanCanonicalUrl(urlToScrape) ===
            window.CleanPageExtractor.cleanCanonicalUrl(state.activeTabUrl);

        if (canFallbackToLive && isAuthenticatedSpaUrl(state.activeTabUrl)) {
          result = await scrapeLiveTab(state.activeTabId);
          updateModeButtons('live');
        } else {
          try {
            result = await scrapeByUrl(urlToScrape, canFallbackToLive);
          } catch (fetchErr) {
            if (canFallbackToLive) {
              result = await scrapeLiveTab(state.activeTabId);
              updateModeButtons('live');
            } else {
              throw fetchErr;
            }
          }
        }
      } else {
        if (!state.activeTabId || window.CleanPageAPI.isRestrictedUrl(state.activeTabUrl)) {
          showError(
            'Restricted browser page',
            'Browser internal pages cannot be scraped in Live mode. Enter an http/https URL above to scrape directly.'
          );
          return;
        }
        result = await scrapeLiveTab(state.activeTabId);
      }

      if (!result || !result.ok) {
        showError(
          'Extraction failed',
          result?.error || 'Could not extract readable content from this URL.'
        );
        return;
      }

      await runSiteCrossCheck(result);
      state.result = result;
      updateMeta(result);
      setControlsEnabled(true);
      renderActiveTab();
    } catch (err) {
      showError('Unable to scrape URL', err.message || String(err));
    }
  }

  async function initPopup() {
    showLoading();
    try {
      const tab = await window.CleanPageAPI.getActiveTab();
      state.activeTabId = tab.id;
      state.activeTabUrl = tab.url || '';

      if (window.CleanPageAPI.isRestrictedUrl(state.activeTabUrl)) {
        els.urlInput.value = '';
        showError(
          'Restricted browser page',
          'Enter any http:// or https:// URL in the bar above to scrape its clean content.'
        );
        return;
      }

      const cleanUrl = window.CleanPageExtractor.cleanCanonicalUrl(state.activeTabUrl);
      els.urlInput.value = cleanUrl;

      if (/^https?:\/\//i.test(cleanUrl)) {
        updateModeButtons('url');
        await runScrape({ targetUrl: cleanUrl, mode: 'url' });
      } else {
        updateModeButtons('live');
        await runScrape({ targetUrl: cleanUrl, mode: 'live' });
      }
    } catch (err) {
      showError('Unable to initialize', err.message || String(err));
    }
  }

  async function copyToClipboard() {
    const { label, text } = getActiveCopyContent();
    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
    } catch (_err) {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.className = 'clipboard-buffer';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }

    els.copyBtn.textContent = 'Copied!';
    setTimeout(() => {
      els.copyBtn.textContent = label;
    }, 1400);
  }

  function makeSafeFilename(title, ext) {
    const slug = String(title || 'clean-page')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return `${slug || 'clean-page'}.${ext}`;
  }

  function downloadExport(format) {
    if (!state.result) return;

    let content = '';
    let mime = 'text/plain;charset=utf-8';

    if (format === 'md') {
      content = state.result.markdown || '';
      mime = 'text/markdown;charset=utf-8';
    } else if (format === 'json') {
      content = buildJsonPayload(state.result);
      mime = 'application/json;charset=utf-8';
    } else {
      content = state.result.plainText || '';
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = makeSafeFilename(state.result.title, format);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  els.tabs.forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      state.activeTab = tabBtn.dataset.tab;
      els.tabs.forEach((t) => {
        const isActive = t === tabBtn;
        t.classList.toggle('active', isActive);
        t.setAttribute('aria-selected', String(isActive));
      });
      renderActiveTab();
    });
  });

  els.modeUrlBtn.addEventListener('click', () => {
    updateModeButtons('url');
    runScrape({ mode: 'url' });
  });

  els.modeLiveBtn.addEventListener('click', () => {
    updateModeButtons('live');
    runScrape({ mode: 'live' });
  });

  els.urlForm.addEventListener('submit', (e) => {
    e.preventDefault();
    updateModeButtons('url');
    runScrape({ targetUrl: els.urlInput.value.trim(), mode: 'url' });
  });

  els.presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiPreset = btn.dataset.preset || 'rewrite';
      els.presetBtns.forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (state.result && state.activeTab === 'prompt') {
        els.promptPreview.textContent = buildAiPromptText(state.result);
      }
    });
  });

  els.verifySeoBtn.addEventListener('click', renderSeoVerification);
  els.clearVerifyBtn.addEventListener('click', () => {
    els.aiOutputInput.value = '';
    els.seoVerifyResult.classList.add('hidden');
    els.seoVerifyResult.replaceChildren();
  });

  els.rescrapeBtn.addEventListener('click', () => runScrape());
  els.copyBtn.addEventListener('click', copyToClipboard);
  els.exportBtns.forEach((btn) => {
    btn.addEventListener('click', () => downloadExport(btn.dataset.format));
  });

  els.menuToggle.addEventListener('click', () => {
    const expanded = els.menuToggle.getAttribute('aria-expanded') === 'true';
    els.menuToggle.setAttribute('aria-expanded', String(!expanded));
    els.menuDropdown.classList.toggle('hidden', expanded);
    if (!expanded) els.menuDropdown.querySelector('button')?.focus();
  });
  els.menuDropdown.addEventListener('focusout', (event) => {
    if (!event.relatedTarget?.closest?.('.popup-menu-wrap')) {
      els.menuDropdown.classList.add('hidden');
      els.menuToggle.setAttribute('aria-expanded', 'false');
    }
  });
  els.menuDropdown.querySelectorAll('button[data-section]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await window.CleanPageAPI.openSettings(btn.dataset.section);
      } catch (err) {
        showError('Unable to open settings', err.message || String(err));
      }
      els.menuDropdown.classList.add('hidden');
      els.menuToggle.setAttribute('aria-expanded', 'false');
    });
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.popup-menu-wrap')) {
      els.menuDropdown.classList.add('hidden');
      els.menuToggle.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !els.menuDropdown.classList.contains('hidden')) {
      els.menuDropdown.classList.add('hidden');
      els.menuToggle.setAttribute('aria-expanded', 'false');
      els.menuToggle.focus();
    }
    if (event.key === 'ArrowDown' && document.activeElement === els.menuToggle) {
      event.preventDefault();
      els.menuDropdown.classList.remove('hidden');
      els.menuToggle.setAttribute('aria-expanded', 'true');
      els.menuDropdown.querySelector('button')?.focus();
    }
  });

  document.addEventListener('DOMContentLoaded', initPopup);
})();

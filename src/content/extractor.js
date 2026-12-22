/**
 * CleanPage DOM Content Extractor
 *
 * Extracts only the main human-readable content from a live webpage while
 * stripping SEO metadata, JSON-LD schemas, navigation, sidebars, ads,
 * cookie/consent banners, newsletter boxes, and hidden keyword stuffing.
 *
 * Designed to run zero-dependency across Google Chrome, Microsoft Edge (Chromium),
 * and Node.js unit test environments.
 */
(function (root) {
  'use strict';

  const HARD_NOISE_TAGS = new Set([
    'script',
    'style',
    'noscript',
    'template',
    'iframe',
    'object',
    'embed',
    'svg',
    'canvas',
    'video',
    'audio',
    'picture',
    'source',
    'map',
    'area',
    'button',
    'input',
    'select',
    'textarea',
    'option',
    'label',
    'dialog',
    'menu',
    'menuitem',
    'link',
    'meta',
    'base',
  ]);

  const STRUCTURAL_NOISE_TAGS = new Set(['nav', 'footer', 'aside']);

  const BOILERPLATE_ROLES = new Set([
    'navigation',
    'banner',
    'contentinfo',
    'complementary',
    'search',
    'dialog',
    'alertdialog',
    'menu',
    'menubar',
    'toolbar',
  ]);

  const NEGATIVE_PATTERN =
    /(?:^|[\s_-])(nav|navbar|navigation|menu|sidebar|side-bar|footer|foot|cookie|cookies|gdpr|consent|onetrust|cmp|ad|ads|advert|advertisement|sponsored|promo|promotion|outbrain|taboola|newsletter|subscribe|subscription|signup|sign-up|paywall|modal|popup|pop-up|toast|share|sharing|social|socials|comment|comments|disqus|related|recommended|trending|most-read|popular-posts|breadcrumb|breadcrumbs|tag-cloud|tags|seo|schema|widget|widgets|toc|table-of-contents|skip-link|sr-only|visually-hidden)(?:$|[\s_-])/i;

  const POSITIVE_PATTERN =
    /(?:^|[\s_-])(article|article-body|content|entry|entry-content|post|post-content|story|prose|markdown|markdown-body|main-content|page-content|rich-text|text-body|blog-post)(?:$|[\s_-])/i;

  const BOILERPLATE_LINE_PATTERN =
    /^(?:advertisement|sponsored|promoted|skip to (?:main )?content|read more|read also|related articles?|you might also like|share this(?: article| post)?|subscribe(?: now)?|sign up for|cookies? policy|accept all cookies|loading\.{0,3}|table of contents)$/i;

  const INLINE_TAGS = new Set([
    'a',
    'abbr',
    'b',
    'bdi',
    'bdo',
    'br',
    'cite',
    'code',
    'data',
    'del',
    'dfn',
    'em',
    'i',
    'ins',
    'kbd',
    'mark',
    'q',
    's',
    'samp',
    'small',
    'span',
    'strong',
    'sub',
    'sup',
    'time',
    'u',
    'var',
    'wbr',
  ]);

  const WORDS_PER_MINUTE = 200;

  const TRACKING_QUERY_PARAMS = new Set([
    'fbclid',
    'gclid',
    'dclid',
    'msclkid',
    'yclid',
    'mc_cid',
    'mc_eid',
    'igshid',
    '_hsenc',
    '_hsmi',
    'ref_src',
    'ref_url',
    'spm',
  ]);

  function normalizeWhitespace(text) {
    const raw = String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return typeof raw.normalize === 'function' ? raw.normalize('NFKC') : raw;
  }

  function getTag(el) {
    return (el && el.tagName ? el.tagName : '').toLowerCase();
  }

  function getClassAndId(el) {
    if (!el) return '';
    const cls = typeof el.className === 'string' ? el.className : '';
    const id = typeof el.id === 'string' ? el.id : '';
    return `${cls} ${id}`.trim();
  }

  function isElementHidden(el, win) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute && el.hasAttribute('hidden')) return true;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;

    const styleAttr = el.getAttribute ? (el.getAttribute('style') || '').toLowerCase() : '';
    if (
      /display\s*:\s*none/.test(styleAttr) ||
      /visibility\s*:\s*hidden/.test(styleAttr) ||
      /opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)/.test(styleAttr)
    ) {
      return true;
    }

    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const computed = win.getComputedStyle(el);
        if (
          computed &&
          (computed.display === 'none' ||
            computed.visibility === 'hidden' ||
            Number.parseFloat(computed.opacity) === 0)
        ) {
          return true;
        }
      } catch (_err) {
        // Ignore cross-context style read errors
      }
    }

    return false;
  }

  function hasStructuralContentChild(el) {
    if (!el || !el.querySelector) return false;
    try {
      return Boolean(el.querySelector('article, main, [role="main"]'));
    } catch (_err) {
      return false;
    }
  }

  function isInsideArticle(el) {
    let curr = el ? el.parentElement : null;
    while (curr) {
      const t = getTag(curr);
      if (t === 'article' || t === 'main') return true;
      curr = curr.parentElement;
    }
    return false;
  }

  function shouldStripElement(el, win) {
    const tag = getTag(el);
    if (!tag || HARD_NOISE_TAGS.has(tag)) return true;
    if (STRUCTURAL_NOISE_TAGS.has(tag)) return true;

    if (isElementHidden(el, win)) return true;

    const role = (el.getAttribute && el.getAttribute('role')) || '';
    if (role && BOILERPLATE_ROLES.has(role.toLowerCase())) return true;

    // Strip site-level <header>, but keep article-level <header> (often contains the h1)
    if (tag === 'header' && !isInsideArticle(el)) {
      return true;
    }

    // Never strip primary landmark tags solely by class/id pattern
    if (tag === 'body' || tag === 'main' || tag === 'article') {
      return false;
    }

    const classAndId = getClassAndId(el);
    if (classAndId && NEGATIVE_PATTERN.test(classAndId) && !POSITIVE_PATTERN.test(classAndId)) {
      if (!hasStructuralContentChild(el)) {
        return true;
      }
    }

    // Strip forms that look like search/newsletter/login
    if (tag === 'form') {
      return true;
    }

    return false;
  }

  /**
   * Builds a clean shadow clone tree from the live DOM without mutating the page.
   */
  function buildCleanTree(liveRoot, doc, win, stats) {
    function cloneNodeClean(node) {
      if (!node) return null;
      if (node.nodeType === 3) {
        return doc.createTextNode(node.nodeValue || '');
      }
      if (node.nodeType !== 1) {
        return null;
      }

      if (shouldStripElement(node, win)) {
        stats.strippedCount += 1;
        return null;
      }

      const tag = getTag(node);
      let clone;
      try {
        clone = doc.createElement(tag);
      } catch (_err) {
        clone = doc.createElement('div');
      }

      // Preserve only safe structural attributes needed for extraction
      if (node.className && typeof node.className === 'string') {
        clone.className = node.className;
      }
      if (node.id) {
        clone.id = node.id;
      }
      const role = node.getAttribute && node.getAttribute('role');
      if (role) clone.setAttribute('role', role);

      if (tag === 'a') {
        const href = node.getAttribute && node.getAttribute('href');
        if (href) clone.setAttribute('href', href);
      } else if (tag === 'ol') {
        const start = node.getAttribute && node.getAttribute('start');
        if (start) clone.setAttribute('start', start);
      }

      const children = node.childNodes || [];
      for (let i = 0; i < children.length; i += 1) {
        const cleanChild = cloneNodeClean(children[i]);
        if (cleanChild) {
          clone.appendChild(cleanChild);
        }
      }

      return clone;
    }

    return cloneNodeClean(liveRoot);
  }

  function getTextStats(el) {
    let totalChars = 0;
    let linkChars = 0;
    let paragraphCount = 0;
    let meaningfulParagraphChars = 0;
    let headingCount = 0;

    function walk(node, insideLink) {
      if (!node) return;
      if (node.nodeType === 3) {
        const len = normalizeWhitespace(node.nodeValue).length;
        totalChars += len;
        if (insideLink) linkChars += len;
        return;
      }
      if (node.nodeType !== 1) return;

      const tag = getTag(node);
      const isLink = insideLink || tag === 'a';

      if (tag === 'p') {
        const pLen = normalizeWhitespace(node.textContent).length;
        if (pLen >= 25) {
          paragraphCount += 1;
          meaningfulParagraphChars += pLen;
        }
      } else if (/^h[1-3]$/.test(tag)) {
        headingCount += 1;
      }

      const children = node.childNodes || [];
      for (let i = 0; i < children.length; i += 1) {
        walk(children[i], isLink);
      }
    }

    walk(el, false);
    const linkDensity = totalChars > 0 ? linkChars / totalChars : 0;
    return {
      totalChars,
      linkChars,
      linkDensity,
      paragraphCount,
      meaningfulParagraphChars,
      headingCount,
    };
  }

  function scoreCandidate(el) {
    const tag = getTag(el);
    const stats = getTextStats(el);
    if (stats.totalChars < 40) return -1000;

    let score = 0;
    if (tag === 'article') score += 45;
    else if (tag === 'main' || el.getAttribute?.('role') === 'main') score += 35;
    else if (tag === 'section') score += 10;

    const classAndId = getClassAndId(el);
    if (POSITIVE_PATTERN.test(classAndId)) score += 28;
    if (NEGATIVE_PATTERN.test(classAndId)) score -= 35;

    // Reward sustained readable prose
    score += Math.min(stats.paragraphCount * 12, 120);
    score += Math.min(stats.meaningfulParagraphChars / 25, 160);
    score += Math.min(stats.totalChars / 60, 80);
    score += Math.min(stats.headingCount * 5, 20);

    // Penalize link farms / nav-like blocks heavily
    if (stats.linkDensity > 0.45) {
      score -= 120 * stats.linkDensity;
    } else if (stats.linkDensity > 0.25) {
      score -= 40 * stats.linkDensity;
    }

    return score;
  }

  function selectMainNodes(cleanBody) {
    if (!cleanBody) return [];

    const candidates = [];
    function collectCandidates(el) {
      if (!el || el.nodeType !== 1) return;
      const tag = getTag(el);
      if (tag === 'article' || tag === 'main' || tag === 'section' || tag === 'div') {
        candidates.push(el);
      }
      const children = el.children || [];
      for (let i = 0; i < children.length; i += 1) {
        collectCandidates(children[i]);
      }
    }
    collectCandidates(cleanBody);

    let bestEl = cleanBody;
    let bestScore = scoreCandidate(cleanBody);

    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      const sc = scoreCandidate(el);
      if (sc > bestScore) {
        bestScore = sc;
        bestEl = el;
      }
    }

    // Drill down if bestEl is a broad wrapper whose single child holds >= 92% of the content
    let refined = bestEl;
    while (refined && refined.children && refined.children.length > 0) {
      const parentStats = getTextStats(refined);
      if (parentStats.totalChars === 0) break;

      let dominantChild = null;
      for (let i = 0; i < refined.children.length; i += 1) {
        const child = refined.children[i];
        const childTag = getTag(child);
        if (childTag !== 'article' && childTag !== 'main' && childTag !== 'section' && childTag !== 'div') {
          continue;
        }
        const childStats = getTextStats(child);
        if (childStats.totalChars / parentStats.totalChars >= 0.92 && childStats.linkDensity <= 0.4) {
          dominantChild = child;
          break;
        }
      }
      if (!dominantChild) break;
      refined = dominantChild;
    }

    // Sibling merge for multi-part articles under the same parent
    const selected = [refined];
    if (refined && refined.parentElement && refined !== cleanBody) {
      const parent = refined.parentElement;
      const siblings = parent.children || [];
      const merged = [];
      for (let i = 0; i < siblings.length; i += 1) {
        const sib = siblings[i];
        if (sib === refined) {
          merged.push(sib);
          continue;
        }
        const sibClassAndId = getClassAndId(sib);
        if (sibClassAndId && NEGATIVE_PATTERN.test(sibClassAndId)) continue;
        const sibStats = getTextStats(sib);
        if (
          sibStats.meaningfulParagraphChars >= 120 &&
          sibStats.linkDensity < 0.3 &&
          scoreCandidate(sib) >= 20
        ) {
          merged.push(sib);
        }
      }
      if (merged.length > 1) return merged;
    }

    return selected;
  }

  /**
   * Prunes high link-density / boilerplate sub-blocks inside the selected content container.
   */
  function isInlineNoiseBlock(el) {
    const tag = getTag(el);
    if (tag === 'p' || tag === 'pre' || tag === 'blockquote' || /^h[1-6]$/.test(tag)) {
      const txt = normalizeWhitespace(el.textContent);
      return !txt || BOILERPLATE_LINE_PATTERN.test(txt);
    }

    if (tag === 'div' || tag === 'section' || tag === 'ul' || tag === 'ol') {
      const stats = getTextStats(el);
      if (stats.totalChars === 0) return true;
      // High link density small boxes (e.g., inline "related posts", tag pills, share links)
      if (stats.linkDensity > 0.65 && stats.paragraphCount === 0 && stats.totalChars < 400) {
        return true;
      }
      const txt = normalizeWhitespace(el.textContent);
      if (BOILERPLATE_LINE_PATTERN.test(txt)) return true;
    }

    return false;
  }

  function extractInlineText(node) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== 1) return '';

    const tag = getTag(node);
    if (tag === 'br') return '\n';
    if (tag === 'code') {
      const codeTxt = normalizeWhitespace(node.textContent);
      return codeTxt ? `\`${codeTxt}\`` : '';
    }

    let out = '';
    const children = node.childNodes || [];
    for (let i = 0; i < children.length; i += 1) {
      out += extractInlineText(children[i]);
    }
    return out;
  }

  function extractTable(tableEl) {
    const rows = [];
    const trNodes = tableEl.querySelectorAll ? tableEl.querySelectorAll('tr') : [];
    for (let i = 0; i < trNodes.length; i += 1) {
      const tr = trNodes[i];
      const cells = [];
      const children = tr.children || [];
      for (let j = 0; j < children.length; j += 1) {
        const cTag = getTag(children[j]);
        if (cTag === 'th' || cTag === 'td') {
          cells.push(normalizeWhitespace(children[j].textContent));
        }
      }
      if (cells.some(Boolean)) {
        rows.push(cells);
      }
    }
    if (rows.length === 0) return null;

    const firstRowHasTh = Boolean(tableEl.querySelector && tableEl.querySelector('thead th, tr:first-child th'));
    const headers = firstRowHasTh ? rows[0] : rows[0].map((_, idx) => `Col ${idx + 1}`);
    const bodyRows = firstRowHasTh ? rows.slice(1) : rows;
    return { type: 'table', headers, rows: bodyRows };
  }

  function extractList(listEl) {
    const ordered = getTag(listEl) === 'ol';
    const items = [];
    const children = listEl.children || [];
    for (let i = 0; i < children.length; i += 1) {
      const li = children[i];
      if (getTag(li) !== 'li') continue;
      const text = normalizeWhitespace(li.textContent);
      if (text && !BOILERPLATE_LINE_PATTERN.test(text)) {
        items.push(text);
      }
    }
    if (items.length === 0) return null;
    return { type: 'list', ordered, items };
  }

  function extractBlocksFromRoots(roots) {
    const blocks = [];
    const seenTexts = new Set();

    function pushBlock(block) {
      if (!block) return;
      if (block.text !== undefined) {
        const clean = normalizeWhitespace(block.text);
        if (!clean || BOILERPLATE_LINE_PATTERN.test(clean)) return;
        block.text = clean;
        // Deduplicate repeated headings/paragraphs that sometimes appear twice in responsive DOMs
        const key = `${block.type}:${block.level || ''}:${clean}`;
        if (seenTexts.has(key) && (block.type === 'heading' || clean.length < 160)) return;
        seenTexts.add(key);
      }
      blocks.push(block);
    }

    function walk(node) {
      if (!node || node.nodeType !== 1) return;
      if (isInlineNoiseBlock(node)) return;

      const tag = getTag(node);

      if (/^h[1-6]$/.test(tag)) {
        pushBlock({
          type: 'heading',
          level: Number(tag[1]),
          text: node.textContent,
        });
        return;
      }

      if (tag === 'p') {
        pushBlock({
          type: 'paragraph',
          text: extractInlineText(node),
        });
        return;
      }

      if (tag === 'blockquote') {
        pushBlock({
          type: 'blockquote',
          text: node.textContent,
        });
        return;
      }

      if (tag === 'pre') {
        const codeEl = node.querySelector ? node.querySelector('code') : null;
        const rawCode = (codeEl ? codeEl.textContent : node.textContent) || '';
        const trimmedCode = rawCode.replace(/^\n+|\n+$/g, '');
        if (trimmedCode.trim()) {
          const codeCls = typeof codeEl?.className === 'string' ? codeEl.className : '';
          const nodeCls = typeof node.className === 'string' ? node.className : '';
          const langMatch = (codeCls || nodeCls).match(/(?:language-|lang-)([a-z0-9_+-]+)/i);
          blocks.push({
            type: 'code',
            language: langMatch ? langMatch[1].toLowerCase() : '',
            text: trimmedCode,
          });
        }
        return;
      }

      if (tag === 'ul' || tag === 'ol') {
        const listBlock = extractList(node);
        if (listBlock) blocks.push(listBlock);
        return;
      }

      if (tag === 'table') {
        const tableBlock = extractTable(node);
        if (tableBlock) blocks.push(tableBlock);
        return;
      }

      // Handle bare text inside divs/sections that don't wrap text in <p>
      let inlineBuffer = '';
      const flushInlineBuffer = () => {
        const clean = normalizeWhitespace(inlineBuffer);
        inlineBuffer = '';
        if (clean && !BOILERPLATE_LINE_PATTERN.test(clean)) {
          pushBlock({ type: 'paragraph', text: clean });
        }
      };

      const children = node.childNodes || [];
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (child.nodeType === 3) {
          inlineBuffer += child.nodeValue || '';
        } else if (child.nodeType === 1) {
          const cTag = getTag(child);
          if (INLINE_TAGS.has(cTag)) {
            inlineBuffer += extractInlineText(child);
          } else {
            flushInlineBuffer();
            walk(child);
          }
        }
      }
      flushInlineBuffer();
    }

    for (let i = 0; i < roots.length; i += 1) {
      walk(roots[i]);
    }

    return blocks;
  }

  function cleanPageTitle(rawTitle, blocks) {
    const h1Block = blocks.find((b) => b.type === 'heading' && b.level === 1);
    const title = normalizeWhitespace(rawTitle);

    if (h1Block && h1Block.text.length >= 6 && h1Block.text.length <= 160) {
      return h1Block.text;
    }

    if (!title) return h1Block ? h1Block.text : 'Untitled Page';

    // Strip common SEO suffixes like "Article Name | Site Name" or "Article Name — Brand"
    const sepMatch = title.match(/^(.{8,}?)\s+(?:\||—|–|::|»)\s+[^|—–::»]{2,50}$/);
    if (sepMatch) {
      return normalizeWhitespace(sepMatch[1]);
    }
    const dashMatch = title.match(/^(.{12,}?)\s+-\s+[^-]{2,40}$/);
    if (dashMatch) {
      return normalizeWhitespace(dashMatch[1]);
    }

    return title;
  }

  function blocksToMarkdown(title, blocks) {
    const lines = [];
    const hasTopH1 = blocks.some((b) => b.type === 'heading' && b.level === 1);
    if (title && !hasTopH1) {
      lines.push(`# ${title}`, '');
    }

    for (const block of blocks) {
      if (block.type === 'heading') {
        lines.push(`${'#'.repeat(Math.min(6, Math.max(1, block.level)))} ${block.text}`, '');
      } else if (block.type === 'paragraph') {
        lines.push(block.text, '');
      } else if (block.type === 'blockquote') {
        const quoted = block.text
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n');
        lines.push(quoted, '');
      } else if (block.type === 'code') {
        lines.push(`\`\`\`${block.language || ''}`, block.text, '```', '');
      } else if (block.type === 'list') {
        block.items.forEach((item, idx) => {
          lines.push(block.ordered ? `${idx + 1}. ${item}` : `- ${item}`);
        });
        lines.push('');
      } else if (block.type === 'table') {
        const cols = block.headers.length;
        lines.push(`| ${block.headers.join(' | ')} |`);
        lines.push(`| ${new Array(cols).fill('---').join(' | ')} |`);
        for (const row of block.rows) {
          const padded = block.headers.map((_, idx) => row[idx] || '');
          lines.push(`| ${padded.join(' | ')} |`);
        }
        lines.push('');
      }
    }

    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function blocksToPlainText(title, blocks) {
    const parts = [];
    const hasTopH1 = blocks.some((b) => b.type === 'heading' && b.level === 1);
    if (title && !hasTopH1) {
      parts.push(title, '');
    }

    for (const block of blocks) {
      if (block.type === 'heading') {
        parts.push(block.text, '');
      } else if (block.type === 'paragraph') {
        parts.push(block.text.replace(/`([^`]+)`/g, '$1'), '');
      } else if (block.type === 'blockquote') {
        parts.push(`"${block.text}"`, '');
      } else if (block.type === 'code') {
        parts.push(block.text, '');
      } else if (block.type === 'list') {
        block.items.forEach((item, idx) => {
          parts.push(block.ordered ? `${idx + 1}. ${item}` : `• ${item}`);
        });
        parts.push('');
      } else if (block.type === 'table') {
        parts.push(block.headers.join(' | '));
        for (const row of block.rows) {
          parts.push(row.join(' | '));
        }
        parts.push('');
      }
    }

    return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function cleanCanonicalUrl(rawUrl) {
    const str = String(rawUrl || '').trim();
    if (!str) return '';
    try {
      const parsed = new URL(str);
      const keys = Array.from(parsed.searchParams.keys());
      for (const key of keys) {
        const lower = key.toLowerCase();
        if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
          parsed.searchParams.delete(key);
        }
      }
      parsed.hash = '';
      return parsed.toString();
    } catch (_err) {
      return str;
    }
  }

  function countWords(text) {
    const clean = normalizeWhitespace(text);
    if (!clean) return 0;
    try {
      const tokens = clean.match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu);
      return tokens ? tokens.length : 0;
    } catch (_err) {
      return clean.split(/\s+/).filter(Boolean).length;
    }
  }

  function computeReadingTime(wordCount) {
    if (!wordCount || wordCount <= 0) {
      return {
        readingTimeMinutes: 0,
        readingTimeSeconds: 0,
        readingTimeLabel: '0 sec',
      };
    }
    const totalSeconds = Math.max(1, Math.round((wordCount / WORDS_PER_MINUTE) * 60));
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / WORDS_PER_MINUTE));
    const readingTimeLabel =
      mins > 0 ? (secs > 0 ? `${mins} min ${secs} sec` : `${mins} min`) : `${secs} sec`;

    return {
      readingTimeMinutes,
      readingTimeSeconds: totalSeconds,
      readingTimeLabel,
    };
  }

  function collectTags(rootEl, tagName) {
    if (!rootEl) return [];
    if (typeof rootEl.querySelectorAll === 'function') {
      try {
        return Array.from(rootEl.querySelectorAll(tagName));
      } catch (_err) {
        // Fallback to manual traversal
      }
    }
    const target = tagName.toLowerCase();
    const out = [];
    const stack = [rootEl];
    while (stack.length > 0) {
      const curr = stack.pop();
      if (!curr) continue;
      if (curr.nodeType === 1 && getTag(curr) === target) {
        out.push(curr);
      }
      const children = curr.children || [];
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push(children[i]);
      }
    }
    return out;
  }

  function extractSeoSnapshot(doc, blocks) {
    const rootNode = doc?.head || doc?.documentElement || doc?.body?.parentElement || doc?.body;
    const rawTitle = normalizeWhitespace(doc?.title || '');

    let canonical = '';
    const linkEls = collectTags(rootNode, 'link');
    for (const linkEl of linkEls) {
      const rel = (linkEl.getAttribute?.('rel') || '').toLowerCase();
      if (rel.split(/\s+/).includes('canonical')) {
        const href = (linkEl.getAttribute?.('href') || '').trim();
        if (href) {
          canonical = href;
          break;
        }
      }
    }

    let description = '';
    let rawKeywords = '';
    let robots = '';
    const openGraph = {};
    const twitter = {};

    const metaEls = collectTags(rootNode, 'meta');
    for (const metaEl of metaEls) {
      const nameAttr = (metaEl.getAttribute?.('name') || '').trim().toLowerCase();
      const propAttr = (metaEl.getAttribute?.('property') || '').trim().toLowerCase();
      const content = normalizeWhitespace(metaEl.getAttribute?.('content') || '');
      if (!content) continue;

      if (nameAttr === 'description' && !description) {
        description = content;
      } else if (nameAttr === 'keywords' && !rawKeywords) {
        rawKeywords = content;
      } else if (nameAttr === 'robots' && !robots) {
        robots = content;
      }

      const ogKey = propAttr.startsWith('og:') ? propAttr.slice(3) : nameAttr.startsWith('og:') ? nameAttr.slice(3) : '';
      if (ogKey && !openGraph[ogKey]) {
        openGraph[ogKey] = content;
      }

      const twKey = nameAttr.startsWith('twitter:')
        ? nameAttr.slice(8)
        : propAttr.startsWith('twitter:')
          ? propAttr.slice(8)
          : '';
      if (twKey && !twitter[twKey]) {
        twitter[twKey] = content;
      }
    }

    const keywords = rawKeywords
      ? rawKeywords
          .split(',')
          .map((k) => normalizeWhitespace(k))
          .filter(Boolean)
      : [];

    const jsonLd = [];
    const scriptEls = collectTags(doc?.documentElement || doc?.body?.parentElement || doc?.body, 'script');
    for (const scriptEl of scriptEls) {
      const type = (scriptEl.getAttribute?.('type') || '').trim().toLowerCase();
      if (type === 'application/ld+json') {
        const rawJson = String(scriptEl.textContent || '').trim();
        if (rawJson) {
          jsonLd.push(rawJson);
        }
      }
    }

    const headings = (blocks || [])
      .filter((b) => b.type === 'heading')
      .map((b) => ({ level: b.level, text: b.text }));

    return {
      rawTitle,
      canonical,
      description,
      rawKeywords,
      keywords,
      robots,
      openGraph,
      twitter,
      headings,
      jsonLd,
    };
  }

  const AI_TASK_INSTRUCTIONS = {
    rewrite: 'Rewrite and polish the body paragraphs for clarity and readability.',
    grammar: 'Fix only grammar, spelling, and punctuation errors in the body content without changing tone or facts.',
    expand: 'Expand and clarify the body explanations using only facts and context present in the scraped content.',
    summarize: 'Summarize the body sections concisely while preserving the original heading structure and key details.',
  };

  function buildSeoLockedAiPrompt(result, taskPreset = 'rewrite') {
    if (!result || !result.ok) return '';
    const seo = result.seo || {};
    const presetKey = Object.prototype.hasOwnProperty.call(AI_TASK_INSTRUCTIONS, taskPreset)
      ? taskPreset
      : 'rewrite';
    const taskLine = AI_TASK_INSTRUCTIONS[presetKey];

    const lines = [
      `TASK: ${taskLine}`,
      'STRICT SEO RULES (DO NOT VIOLATE):',
      '1. Do NOT change, remove, or rephrase the SEO Title, Meta Description, Meta Keywords, Canonical URL, or OpenGraph/Twitter tags.',
      '2. Do NOT alter, reorder, or delete any original Heading (H1-H6) text or hierarchy.',
      '3. Keep all original SEO keywords present and natural when refining the body content.',
      '4. Base your response strictly on the scraped content below—do not invent facts.',
      '5. Include the preserved SEO Metadata block and Headings in your final output.',
      '',
      '## LOCKED SEO METADATA (KEEP UNCHANGED)',
      `- URL: ${result.url || ''}`,
      `- Title (<title>): ${seo.rawTitle || result.title || ''}`,
    ];

    if (seo.canonical) lines.push(`- Canonical: ${seo.canonical}`);
    if (seo.description) lines.push(`- Meta Description: ${seo.description}`);
    if (seo.keywords && seo.keywords.length > 0) {
      lines.push(`- Meta Keywords: ${seo.keywords.join(', ')}`);
    }
    if (seo.robots) lines.push(`- Robots: ${seo.robots}`);

    const ogEntries = Object.entries(seo.openGraph || {});
    if (ogEntries.length > 0) {
      lines.push('- OpenGraph:');
      for (const [k, v] of ogEntries) {
        lines.push(`  - og:${k}: ${v}`);
      }
    }

    const twEntries = Object.entries(seo.twitter || {});
    if (twEntries.length > 0) {
      lines.push('- Twitter:');
      for (const [k, v] of twEntries) {
        lines.push(`  - twitter:${k}: ${v}`);
      }
    }

    if (seo.headings && seo.headings.length > 0) {
      lines.push('- Locked Headings:');
      for (const h of seo.headings) {
        lines.push(`  - H${h.level}: ${h.text}`);
      }
    }

    lines.push('', '## SCRAPED PAGE CONTENT (MARKDOWN)', '', result.markdown || '');
    return lines.join('\n').trim();
  }

  function normalizeForMatch(text) {
    return normalizeWhitespace(text).toLowerCase();
  }

  function verifySeoPreservation(result, aiOutputText) {
    if (!result || !result.ok) {
      return { ok: false, error: 'No scraped page result available to verify against.' };
    }
    const rawOutput = String(aiOutputText || '').trim();
    if (!rawOutput) {
      return { ok: false, error: 'Paste the AI output text first to verify SEO.' };
    }

    const seo = result.seo || {};
    const hay = normalizeForMatch(rawOutput);
    const checks = [];

    const expectedTitle = seo.rawTitle || result.title || '';
    if (expectedTitle) {
      const titleMatch = hay.includes(normalizeForMatch(expectedTitle));
      checks.push({
        id: 'title',
        label: 'SEO Title',
        status: titleMatch ? 'pass' : 'fail',
        detail: titleMatch ? 'Exact title preserved' : `Missing or modified: "${expectedTitle}"`,
      });
    }

    if (seo.canonical) {
      const canonMatch = hay.includes(normalizeForMatch(seo.canonical));
      checks.push({
        id: 'canonical',
        label: 'Canonical URL',
        status: canonMatch ? 'pass' : 'fail',
        detail: canonMatch ? 'Canonical URL preserved' : `Missing: ${seo.canonical}`,
      });
    }

    if (seo.description) {
      const descMatch = hay.includes(normalizeForMatch(seo.description));
      checks.push({
        id: 'description',
        label: 'Meta Description',
        status: descMatch ? 'pass' : 'fail',
        detail: descMatch ? 'Meta description preserved' : 'Meta description missing or altered',
      });
    }

    const keywords = Array.isArray(seo.keywords) ? seo.keywords : [];
    const missingKeywords = [];
    if (keywords.length > 0) {
      for (const kw of keywords) {
        if (!hay.includes(normalizeForMatch(kw))) {
          missingKeywords.push(kw);
        }
      }
      checks.push({
        id: 'keywords',
        label: `Meta Keywords (${keywords.length - missingKeywords.length}/${keywords.length})`,
        status: missingKeywords.length === 0 ? 'pass' : 'fail',
        detail:
          missingKeywords.length === 0
            ? 'All meta keywords preserved'
            : `Missing keywords: ${missingKeywords.join(', ')}`,
      });
    }

    const headings = Array.isArray(seo.headings) ? seo.headings : [];
    const missingHeadings = [];
    if (headings.length > 0) {
      for (const h of headings) {
        if (!hay.includes(normalizeForMatch(h.text))) {
          missingHeadings.push(`H${h.level}: ${h.text}`);
        }
      }
      checks.push({
        id: 'headings',
        label: `Headings (${headings.length - missingHeadings.length}/${headings.length})`,
        status: missingHeadings.length === 0 ? 'pass' : 'fail',
        detail:
          missingHeadings.length === 0
            ? 'All original headings preserved'
            : `Missing/altered headings: ${missingHeadings.join(' | ')}`,
      });
    }

    const failedCount = checks.filter((c) => c.status === 'fail').length;
    const passed = failedCount === 0;

    return {
      ok: true,
      passed,
      totalChecks: checks.length,
      passedChecks: checks.length - failedCount,
      failedChecks: failedCount,
      missingKeywords,
      missingHeadings,
      checks,
      summary: passed
        ? `SEO 100% Intact (${checks.length}/${checks.length} checks passed)`
        : `SEO Warning: ${failedCount} of ${checks.length} check(s) failed`,
    };
  }

  function computeContentFingerprint(text) {
    const normalized = normalizeForMatch(text);
    if (!normalized) return '';
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < normalized.length; i += 1) {
      const ch = normalized.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= ch + (i & 255);
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}-${h2.toString(16).padStart(8, '0')}`;
  }

  function parseNormalizedSiteUrl(rawUrl, baseUrl) {
    const str = String(rawUrl || '').trim();
    if (!str) return null;
    try {
      const cleaned = cleanCanonicalUrl(baseUrl ? new URL(str, baseUrl).toString() : str);
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const rawPath = parsed.pathname || '/';
      const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
      return {
        host,
        path,
        key: `${host}${path}${parsed.search}`,
        normalized: `${parsed.protocol}//${host}${path}${parsed.search}`,
      };
    } catch (_err) {
      return null;
    }
  }

  function verifySiteOrigin(result, knownOriginRecords = []) {
    if (!result || !result.ok) {
      return {
        status: 'invalid',
        label: 'Invalid',
        reason: 'Unable to verify invalid scrape result.',
        contentHash: '',
        matchedOriginalUrl: null,
        source: 'local',
      };
    }

    const seo = result.seo || {};
    const scrapedInfo = parseNormalizedSiteUrl(result.url || result.rawUrl);
    const contentHash = computeContentFingerprint(result.plainText || '');

    if (scrapedInfo && seo.canonical) {
      const canonicalInfo = parseNormalizedSiteUrl(seo.canonical, scrapedInfo.normalized);
      if (canonicalInfo) {
        if (canonicalInfo.host !== scrapedInfo.host) {
          return {
            status: 'invalid',
            label: 'Invalid',
            reason: `Duplicate site: canonical points to ${canonicalInfo.host}`,
            contentHash,
            matchedOriginalUrl: canonicalInfo.normalized,
            source: 'canonical',
          };
        }
        if (canonicalInfo.path !== scrapedInfo.path) {
          return {
            status: 'invalid',
            label: 'Invalid',
            reason: `Duplicate page: canonical points to ${canonicalInfo.normalized}`,
            contentHash,
            matchedOriginalUrl: canonicalInfo.normalized,
            source: 'canonical',
          };
        }
      }
    }

    const ogUrl = seo.openGraph?.url;
    if (scrapedInfo && ogUrl) {
      const ogInfo = parseNormalizedSiteUrl(ogUrl, scrapedInfo.normalized);
      if (ogInfo) {
        if (ogInfo.host !== scrapedInfo.host) {
          return {
            status: 'invalid',
            label: 'Invalid',
            reason: `Duplicate site: og:url points to ${ogInfo.host}`,
            contentHash,
            matchedOriginalUrl: ogInfo.normalized,
            source: 'og:url',
          };
        }
        if (ogInfo.path !== scrapedInfo.path) {
          return {
            status: 'invalid',
            label: 'Invalid',
            reason: `Duplicate page: og:url points to ${ogInfo.normalized}`,
            contentHash,
            matchedOriginalUrl: ogInfo.normalized,
            source: 'og:url',
          };
        }
      }
    }

    if (contentHash && (result.wordCount || 0) >= 10 && Array.isArray(knownOriginRecords)) {
      for (const rec of knownOriginRecords) {
        if (!rec || rec.contentHash !== contentHash) continue;
        const recInfo = parseNormalizedSiteUrl(rec.url);
        if (scrapedInfo && recInfo && recInfo.key !== scrapedInfo.key) {
          return {
            status: 'invalid',
            label: 'Invalid',
            reason: `Duplicate content matches original site: ${rec.url}`,
            contentHash,
            matchedOriginalUrl: rec.url,
            source: 'fingerprint',
          };
        }
      }
    }

    return {
      status: 'verified',
      label: 'Verified',
      reason: 'Original site verified (canonical and content cross-check passed)',
      contentHash,
      matchedOriginalUrl: null,
      source: 'local',
    };
  }

  function extractCleanContent(doc, win, explicitUrl) {
    if (!doc || !doc.body) {
      return {
        ok: false,
        error: 'No document body available to scrape.',
      };
    }

    const stats = { strippedCount: 0 };
    const cleanBody = buildCleanTree(doc.body, doc, win, stats);
    const mainNodes = selectMainNodes(cleanBody);
    const blocks = extractBlocksFromRoots(mainNodes);

    const rawUrl = explicitUrl || doc.location?.href || win?.location?.href || '';
    const url = cleanCanonicalUrl(rawUrl);
    let domain = '';
    try {
      domain = url ? new URL(url).hostname.replace(/^www\./, '') : '';
    } catch (_err) {
      domain = '';
    }

    const title = cleanPageTitle(doc.title, blocks);
    const seo = extractSeoSnapshot(doc, blocks);
    const markdown = blocksToMarkdown(title, blocks);
    const plainText = blocksToPlainText(title, blocks);
    const wordCount = countWords(plainText);
    const { readingTimeMinutes, readingTimeSeconds, readingTimeLabel } =
      computeReadingTime(wordCount);

    return {
      ok: true,
      title,
      url,
      rawUrl,
      domain,
      wordCount,
      charCount: plainText.length,
      readingTimeMinutes,
      readingTimeSeconds,
      readingTimeLabel,
      strippedCount: stats.strippedCount,
      seo,
      blocks,
      markdown,
      plainText,
    };
  }

  function extractFromHtmlString(html, url) {
    if (typeof DOMParser === 'undefined') {
      return {
        ok: false,
        error: 'DOMParser is unavailable in this environment.',
      };
    }
    let parsedDoc = null;
    try {
      const parser = new DOMParser();
      parsedDoc = parser.parseFromString(String(html || ''), 'text/html');
    } catch (err) {
      return {
        ok: false,
        error: `Failed to parse HTML document: ${err?.message || String(err)}`,
      };
    }
    if (!parsedDoc || !parsedDoc.body) {
      return {
        ok: false,
        error: 'Parsed HTML document has no body element.',
      };
    }
    const result = extractCleanContent(parsedDoc, null, url);
    if (result && result.ok) {
      result.sourceMode = 'url';
    }
    return result;
  }

  const exported = {
    WORDS_PER_MINUTE,
    extractCleanContent,
    extractFromHtmlString,
    extractSeoSnapshot,
    buildSeoLockedAiPrompt,
    verifySeoPreservation,
    computeContentFingerprint,
    verifySiteOrigin,
    cleanPageTitle,
    cleanCanonicalUrl,
    countWords,
    computeReadingTime,
    blocksToMarkdown,
    blocksToPlainText,
    normalizeWhitespace,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  root.CleanPageExtractor = exported;
})(typeof globalThis !== 'undefined' ? globalThis : window);

// Return extraction result as final expression when executed via scripting.executeScript
typeof document !== 'undefined' &&
typeof window !== 'undefined' &&
!globalThis.__CLEANPAGE_TEST_MODE__ &&
document.documentElement?.dataset?.cleanpagePopup !== 'true'
  ? globalThis.CleanPageExtractor.extractCleanContent(document, window)
  : undefined;

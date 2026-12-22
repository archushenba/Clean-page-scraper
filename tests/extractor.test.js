'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDocumentFromHtml } = require('./dom-shim');

globalThis.__CLEANPAGE_TEST_MODE__ = true;
const {
  extractCleanContent,
  extractFromHtmlString,
  buildSeoLockedAiPrompt,
  verifySeoPreservation,
  verifySiteOrigin,
  cleanPageTitle,
  cleanCanonicalUrl,
  countWords,
  computeReadingTime,
} = require('../src/content/extractor');

test('strips SEO JSON-LD, meta tags, hidden keyword stuffing, nav, ads, and footer', () => {
  const html = `
    <html>
      <head>
        <title>Building Fast Web Scrapers | TechDaily SEO Blog</title>
        <meta name="description" content="Best SEO scraper keyword stuffed description" />
        <meta property="og:title" content="OG SEO Title" />
        <script type="application/ld+json">{"@type":"Article","keywords":"seo,spam"}</script>
      </head>
      <body>
        <header class="site-header">
          <nav><a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/login">Login</a></nav>
        </header>
        <div class="cookie-banner">Accept all cookies to continue browsing.</div>
        <aside class="sidebar">
          <h3>Trending Now</h3>
          <ul>
            <li><a href="/1">SEO Trick 1</a></li>
            <li><a href="/2">SEO Trick 2</a></li>
            <li><a href="/3">SEO Trick 3</a></li>
          </ul>
        </aside>
        <main>
          <article class="post-content">
            <header>
              <h1>Building Fast Web Scrapers</h1>
            </header>
            <span style="display:none">hidden seo keyword stuffing buy now cheap</span>
            <p aria-hidden="true">Screen-reader SEO spam hidden text</p>
            <p>Modern browsers execute JavaScript to render dynamic applications cleanly and reliably.</p>
            <p>When extracting content, focusing on paragraph density and semantic structure avoids boilerplate noise.</p>
            <h2>Key Techniques</h2>
            <ul>
              <li>Evaluate computed visibility on the live DOM</li>
              <li>Penalize high link-density navigation clusters</li>
            </ul>
            <blockquote>Simplicity is prerequisite for reliability.</blockquote>
            <pre><code class="language-js">const x = 42;</code></pre>
            <div class="share-buttons"><a href="#tw">Tweet</a> <a href="#fb">Share</a></div>
            <div class="newsletter-signup"><p>Subscribe to our weekly newsletter!</p></div>
          </article>
        </main>
        <footer>Copyright 2026 TechDaily. Privacy Policy. Terms.</footer>
      </body>
    </html>
  `;

  const { doc, win } = createDocumentFromHtml(html, 'https://www.techdaily.dev/posts/scrapers');
  const res = extractCleanContent(doc, win);

  assert.equal(res.ok, true);
  assert.equal(res.title, 'Building Fast Web Scrapers');
  assert.equal(res.domain, 'techdaily.dev');
  assert.ok(res.strippedCount >= 5);

  // Clean content present
  assert.match(res.markdown, /# Building Fast Web Scrapers/);
  assert.match(res.markdown, /Modern browsers execute JavaScript/);
  assert.match(res.markdown, /## Key Techniques/);
  assert.match(res.markdown, /- Evaluate computed visibility/);
  assert.match(res.markdown, /> Simplicity is prerequisite for reliability\./);
  assert.match(res.markdown, /```js\nconst x = 42;\n```/);

  // SEO & clutter absent
  assert.doesNotMatch(res.plainText, /hidden seo keyword/i);
  assert.doesNotMatch(res.plainText, /keyword stuffed/i);
  assert.doesNotMatch(res.plainText, /Accept all cookies/i);
  assert.doesNotMatch(res.plainText, /SEO Trick 1/i);
  assert.doesNotMatch(res.plainText, /Subscribe to our weekly newsletter/i);
  assert.doesNotMatch(res.plainText, /Copyright 2026/i);
  assert.doesNotMatch(res.plainText, /@type/i);
});

test('extracts tables cleanly into markdown and plain text', () => {
  const html = `
    <html>
      <head><title>Engine Matrix</title></head>
      <body>
        <article>
          <h1>Engine Support</h1>
          <p>Every major browser engine supports standard WebExtensions Manifest V3 APIs today.</p>
          <table>
            <thead>
              <tr><th>Browser</th><th>Engine</th></tr>
            </thead>
            <tbody>
              <tr><td>Chrome / Edge</td><td>Blink</td></tr>
              <tr><td>Firefox</td><td>Gecko</td></tr>
              <tr><td>Safari</td><td>WebKit</td></tr>
            </tbody>
          </table>
        </article>
      </body>
    </html>
  `;

  const { doc, win } = createDocumentFromHtml(html);
  const res = extractCleanContent(doc, win);

  assert.equal(res.ok, true);
  assert.match(res.markdown, /\| Browser \| Engine \|/);
  assert.match(res.markdown, /\| Chrome \/ Edge \| Blink \|/);
  assert.match(res.plainText, /Firefox \| Gecko/);
});

test('handles SPA pages without semantic article tag using density scoring', () => {
  const html = `
    <html>
      <head><title>SPA Guide — MyApp</title></head>
      <body>
        <div id="top-nav"><a href="/a">Docs</a> <a href="/b">API</a> <a href="/c">Pricing</a> <a href="/d">Blog</a></div>
        <div id="app-root">
          <div class="wrapper-box">
            <div class="story-body">
              <h1>Understanding React Hydration</h1>
              <p>Hydration attaches event listeners to server-rendered markup without recreating DOM nodes unnecessarily.</p>
              <p>Because our scraper inspects the live rendered tree, single-page applications are extracted accurately.</p>
            </div>
          </div>
        </div>
        <div class="related-posts"><a href="/r1">Post 1</a> <a href="/r2">Post 2</a> <a href="/r3">Post 3</a></div>
      </body>
    </html>
  `;

  const { doc, win } = createDocumentFromHtml(html);
  const res = extractCleanContent(doc, win);

  assert.equal(res.ok, true);
  assert.equal(res.title, 'Understanding React Hydration');
  assert.match(res.plainText, /Hydration attaches event listeners/);
  assert.doesNotMatch(res.plainText, /Pricing/);
  assert.doesNotMatch(res.plainText, /Post 1/);
});

test('cleans SEO brand suffixes from document title', () => {
  assert.equal(cleanPageTitle('How HTTP/3 Works | Cloudflare Blog', []), 'How HTTP/3 Works');
  assert.equal(cleanPageTitle('Zero-Trust Architecture — Security Weekly', []), 'Zero-Trust Architecture');
  assert.equal(cleanPageTitle('Step-by-Step Guide', []), 'Step-by-Step Guide');
});

test('strips tracking params for deterministic canonical URLs and reading stats', () => {
  const dirty = 'https://example.com/post?id=42&utm_source=google&utm_medium=cpc&fbclid=abc#comments';
  assert.equal(cleanCanonicalUrl(dirty), 'https://example.com/post?id=42');

  assert.equal(countWords('Hello, world!   Cross-browser\nengine—test 123.'), 6);
  const rt = computeReadingTime(250);
  assert.equal(rt.readingTimeMinutes, 2);
  assert.equal(rt.readingTimeSeconds, 75);
  assert.equal(rt.readingTimeLabel, '1 min 15 sec');
});

test('produces identical wordCount, readingTime, and plainText with or without live window styles', () => {
  const html = `
    <html>
      <head><title>Determinism Test</title></head>
      <body>
        <article>
          <h1>Cross-Engine Consistency</h1>
          <p>Every browser engine must extract the exact same words, word count, and reading time.</p>
          <span style="opacity:0.0">hidden seo text</span>
        </article>
      </body>
    </html>
  `;
  const { doc: liveDoc, win } = createDocumentFromHtml(html, 'https://example.com/a?utm_campaign=x');
  const { doc: parsedDoc } = createDocumentFromHtml(html, 'https://example.com/a');

  const liveRes = extractCleanContent(liveDoc, win);
  const urlRes = extractCleanContent(parsedDoc, null, 'https://example.com/a');

  assert.equal(liveRes.url, urlRes.url);
  assert.equal(liveRes.wordCount, urlRes.wordCount);
  assert.equal(liveRes.readingTimeSeconds, urlRes.readingTimeSeconds);
  assert.equal(liveRes.readingTimeLabel, urlRes.readingTimeLabel);
  assert.equal(liveRes.plainText, urlRes.plainText);
  assert.equal(liveRes.markdown, urlRes.markdown);
});

test('preserves original SEO metadata and builds SEO-locked AI prompt without altering body extraction', () => {
  const html = `
    <html>
      <head>
        <title>Best Coffee Grinders 2026 | RoastLab</title>
        <link rel="canonical" href="https://roastlab.example/coffee-grinders" />
        <meta name="description" content="Compare burr coffee grinders for espresso and pour-over brewing." />
        <meta name="keywords" content="coffee grinders, burr grinder, espresso" />
        <meta name="robots" content="index, follow" />
        <meta property="og:title" content="Best Coffee Grinders 2026" />
        <meta name="twitter:card" content="summary_large_image" />
        <script type="application/ld+json">{"@type":"Article","headline":"Best Coffee Grinders 2026"}</script>
      </head>
      <body>
        <article>
          <h1>Best Coffee Grinders 2026</h1>
          <p>Choosing a consistent burr grinder is the single biggest upgrade for home espresso.</p>
          <h2>Flat vs Conical Burrs</h2>
          <p>Flat burrs emphasize clarity while conical burrs highlight body and sweetness.</p>
        </article>
      </body>
    </html>
  `;

  const { doc, win } = createDocumentFromHtml(html, 'https://roastlab.example/coffee-grinders');
  const res = extractCleanContent(doc, win);

  assert.equal(res.ok, true);
  assert.equal(res.seo.rawTitle, 'Best Coffee Grinders 2026 | RoastLab');
  assert.equal(res.seo.canonical, 'https://roastlab.example/coffee-grinders');
  assert.equal(res.seo.description, 'Compare burr coffee grinders for espresso and pour-over brewing.');
  assert.deepEqual(res.seo.keywords, ['coffee grinders', 'burr grinder', 'espresso']);
  assert.equal(res.seo.robots, 'index, follow');
  assert.equal(res.seo.openGraph.title, 'Best Coffee Grinders 2026');
  assert.equal(res.seo.twitter.card, 'summary_large_image');
  assert.equal(res.seo.jsonLd.length, 1);
  assert.deepEqual(res.seo.headings, [
    { level: 1, text: 'Best Coffee Grinders 2026' },
    { level: 2, text: 'Flat vs Conical Burrs' },
  ]);

  const prompt = buildSeoLockedAiPrompt(res);
  assert.match(prompt, /STRICT SEO RULES/);
  assert.match(prompt, /Title \(<title>\): Best Coffee Grinders 2026 \| RoastLab/);
  assert.match(prompt, /Meta Description: Compare burr coffee grinders/);
  assert.match(prompt, /Meta Keywords: coffee grinders, burr grinder, espresso/);
  assert.match(prompt, /H1: Best Coffee Grinders 2026/);
  assert.match(prompt, /H2: Flat vs Conical Burrs/);
  assert.match(prompt, /Choosing a consistent burr grinder/);
});

test('supports AI task presets and verifies SEO preservation on AI output', () => {
  const html = `
    <html>
      <head>
        <title>Edge Caching Guide | CloudNet</title>
        <link rel="canonical" href="https://cloudnet.example/edge-caching" />
        <meta name="description" content="Learn how edge caching reduces origin latency." />
        <meta name="keywords" content="edge caching, origin latency, CDN" />
      </head>
      <body>
        <article>
          <h1>Edge Caching Guide</h1>
          <p>Edge caching stores responses close to users so origin latency stays low.</p>
          <h2>Cache Invalidation</h2>
          <p>Use surrogate keys for instant CDN purges.</p>
        </article>
      </body>
    </html>
  `;

  const { doc, win } = createDocumentFromHtml(html, 'https://cloudnet.example/edge-caching');
  const res = extractCleanContent(doc, win);

  const grammarPrompt = buildSeoLockedAiPrompt(res, 'grammar');
  assert.match(grammarPrompt, /TASK: Fix only grammar/);
  const summarizePrompt = buildSeoLockedAiPrompt(res, 'summarize');
  assert.match(summarizePrompt, /TASK: Summarize the body sections/);

  const promptVerification = verifySeoPreservation(res, summarizePrompt);
  assert.equal(promptVerification.ok, true);
  assert.equal(promptVerification.passed, true);

  const validOutput = `
    Title (<title>): Edge Caching Guide | CloudNet
    Canonical: https://cloudnet.example/edge-caching
    Meta Description: Learn how edge caching reduces origin latency.
    Meta Keywords: edge caching, origin latency, CDN
    # Edge Caching Guide
    Edge caching keeps responses near end users to keep origin latency low with a CDN.
    ## Cache Invalidation
    Surrogate keys allow fast CDN cache purges.
  `;
  const passResult = verifySeoPreservation(res, validOutput);
  assert.equal(passResult.ok, true);
  assert.equal(passResult.passed, true);
  assert.equal(passResult.failedChecks, 0);

  const alteredOutput = `
    Title: Different Title
    # Edge Caching Guide
    Some rewritten text without keywords or description or second heading.
  `;
  const failResult = verifySeoPreservation(res, alteredOutput);
  assert.equal(failResult.ok, true);
  assert.equal(failResult.passed, false);
  assert.ok(failResult.missingKeywords.includes('origin latency'));
  assert.ok(failResult.missingHeadings.includes('H2: Cache Invalidation'));
});

test('enforces strict MV3 CSP without inline event handlers or unsafe-inline', () => {
  const rootDir = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  const csp = manifest.content_security_policy?.extension_pages || '';
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/i);
  assert.doesNotMatch(csp, /unsafe-eval/i);

  const popupHtml = fs.readFileSync(path.join(rootDir, 'src/popup/popup.html'), 'utf8');
  assert.doesNotMatch(popupHtml, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(popupHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(popupHtml, /<style\b/i);
  assert.doesNotMatch(popupHtml, /\sstyle\s*=/i);
});

test('extractFromHtmlString handles unavailable DOMParser and malformed tags safely', () => {
  const prevDomParser = globalThis.DOMParser;
  try {
    delete globalThis.DOMParser;
    const missingParserRes = extractFromHtmlString('<html><body><p>Hello</p></body></html>', 'https://example.com');
    assert.equal(missingParserRes.ok, false);
  } finally {
    globalThis.DOMParser = prevDomParser;
  }

  const { doc, win } = createDocumentFromHtml(
    '<html><body><article><h1>Doc Title</h1><o:p>Word paragraph text that is long enough to extract cleanly.</o:p></article></body></html>'
  );
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    if (tag.includes(':')) {
      throw new Error(`Invalid tag: ${tag}`);
    }
    return origCreateElement(tag);
  };
  const res = extractCleanContent(doc, win);
  assert.equal(res.ok, true);
  assert.match(res.plainText, /Word paragraph text/);
});

test('verifies original sites as Verified and flags canonical/content duplicates as Invalid', () => {
  const originalHtml = `
    <html>
      <head>
        <title>Original Guide</title>
        <link rel="canonical" href="https://original.example/guide" />
        <meta property="og:url" content="https://original.example/guide" />
      </head>
      <body>
        <article>
          <h1>Original Guide</h1>
          <p>This comprehensive guide explains how deterministic browser extraction works reliably across pages.</p>
        </article>
      </body>
    </html>
  `;

  const { doc: origDoc, win: origWin } = createDocumentFromHtml(originalHtml, 'https://www.original.example/guide?utm_source=test');
  const origRes = extractCleanContent(origDoc, origWin);
  const origCheck = verifySiteOrigin(origRes, []);
  assert.equal(origCheck.status, 'verified');
  assert.equal(origCheck.label, 'Verified');

  // Re-scraping same original URL remains Verified even when stored in knownOriginRecords
  const known = [{ url: origRes.url, contentHash: origCheck.contentHash }];
  const rescrapeCheck = verifySiteOrigin(origRes, known);
  assert.equal(rescrapeCheck.status, 'verified');
  assert.equal(rescrapeCheck.label, 'Verified');

  // Mirror/clone site keeping canonical pointing to original.example -> Invalid
  const { doc: mirrorDoc, win: mirrorWin } = createDocumentFromHtml(originalHtml, 'https://mirror-clone.example/guide');
  const mirrorRes = extractCleanContent(mirrorDoc, mirrorWin);
  const mirrorCheck = verifySiteOrigin(mirrorRes, known);
  assert.equal(mirrorCheck.status, 'invalid');
  assert.equal(mirrorCheck.label, 'Invalid');

  // Duplicate site that even rewrites canonical to itself, but copies exact body content -> Invalid via fingerprint
  const copiedHtml = originalHtml.replaceAll('https://original.example/guide', 'https://copycat.example/guide');
  const { doc: copyDoc, win: copyWin } = createDocumentFromHtml(copiedHtml, 'https://copycat.example/guide');
  const copyRes = extractCleanContent(copyDoc, copyWin);
  const copyCheck = verifySiteOrigin(copyRes, known);
  assert.equal(copyCheck.status, 'invalid');
  assert.equal(copyCheck.label, 'Invalid');
});

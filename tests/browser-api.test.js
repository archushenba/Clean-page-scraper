'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src', 'shared', 'browser-api.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function loadApi({ chrome, browser, fetchImpl }) {
  const context = {
    URL,
    fetch: fetchImpl || (async () => ({
      ok: true,
      status: 200,
      url: 'https://example.com/article',
      text: async () => '<html>article</html>',
    })),
  };
  if (chrome) context.chrome = chrome;
  if (browser) context.browser = browser;
  vm.runInNewContext(source, context);
  return context.CleanPageAPI;
}

function callbackApi({ contains = false, request = true, containsError, requestError } = {}) {
  const calls = [];
  const chrome = {
    runtime: {},
    permissions: {
      contains(options, callback) {
        calls.push({ method: 'contains', options });
        if (containsError) {
          chrome.runtime.lastError = { message: containsError };
          callback(false);
          chrome.runtime.lastError = null;
        } else {
          callback(contains);
        }
      },
      request(options, callback) {
        calls.push({ method: 'request', options });
        if (requestError) {
          chrome.runtime.lastError = { message: requestError };
          callback(false);
          chrome.runtime.lastError = null;
        } else {
          callback(request);
        }
      },
    },
  };
  return { chrome, calls };
}

function promiseApi({ contains = false, request = true } = {}) {
  const calls = [];
  return {
    calls,
    browser: {
      runtime: {},
      permissions: {
        async contains(options) {
          calls.push({ method: 'contains', options });
          return contains;
        },
        async request(options) {
          calls.push({ method: 'request', options });
          return request;
        },
      },
    },
  };
}

test('requests optional website access for one origin and allows the fetch in Chrome', async () => {
  const { chrome, calls } = callbackApi({ contains: false, request: true });
  let request;
  const api = loadApi({
    chrome,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, url, text: async () => '<html>ok</html>' };
    },
  });

  const result = await api.fetchUrlHtml('https://chatgpt.com/c/123?source=extension');

  assert.equal(result.html, '<html>ok</html>');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.method), ['contains', 'request']);
  assert.deepEqual(calls.map((call) => Array.from(call.options.origins)), [
    ['https://chatgpt.com/*'],
    ['https://chatgpt.com/*'],
  ]);
  assert.equal(request.url, 'https://chatgpt.com/c/123?source=extension');
  assert.equal(request.options.credentials, 'omit');
  assert.equal(request.options.method, 'GET');
});

test('uses an already-granted host permission without requesting again', async () => {
  const { chrome, calls } = callbackApi({ contains: true });
  const api = loadApi({ chrome });

  await api.fetchUrlHtml('http://news.example.test/story');

  assert.deepEqual(calls.map((call) => call.method), ['contains']);
  assert.deepEqual(Array.from(calls[0].options.origins), ['http://news.example.test/*']);
});

test('does not fetch when the user denies the requested host permission', async () => {
  const { chrome } = callbackApi({ contains: false, request: false });
  let fetchCalled = false;
  const api = loadApi({
    chrome,
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('fetch must not run after permission denial');
    },
  });

  await assert.rejects(
    api.fetchUrlHtml('https://private.example.test/article'),
    /Website access was denied for https:\/\/private\.example\.test/
  );
  assert.equal(fetchCalled, false);
});

test('supports the promise-based WebExtension API used by Edge-compatible contexts', async () => {
  const { browser, calls } = promiseApi({ contains: false, request: true });
  const api = loadApi({ browser });

  const result = await api.fetchUrlHtml('https://example.test/page');

  assert.equal(result.html, '<html>article</html>');
  assert.deepEqual(calls.map((call) => call.method), ['contains', 'request']);
  assert.deepEqual(Array.from(calls[1].options.origins), ['https://example.test/*']);
});

test('fails closed if permission checks are unavailable or fail', async () => {
  const { chrome } = callbackApi({ containsError: 'Permission API failed.' });
  const api = loadApi({ chrome });

  await assert.rejects(
    api.fetchUrlHtml('https://example.test/page'),
    /Could not check website access permission: Permission API failed/
  );
  await assert.rejects(
    loadApi({ chrome: { runtime: {} } }).fetchUrlHtml('https://example.test/page'),
    /does not support optional website permissions/
  );
});

test('surfaces cross-origin fetch failures with the requested origin', async () => {
  const { chrome } = callbackApi({ contains: true });
  const api = loadApi({
    chrome,
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });

  await assert.rejects(
    api.fetchUrlHtml('https://example.test/page'),
    /Could not fetch https:\/\/example\.test: Failed to fetch/
  );
});

test('declares narrow localhost access and CSP-compatible optional HTTP(S) fetches', () => {
  const csp = manifest.content_security_policy.extension_pages;
  assert.deepEqual(manifest.host_permissions, ['http://localhost/*', 'http://127.0.0.1/*']);
  assert.deepEqual(manifest.optional_host_permissions, ['http://*/*', 'https://*/*']);
  assert.match(csp, /connect-src[^;]*\bhttp:\s+https:/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /object-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/i);
});

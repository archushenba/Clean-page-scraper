/**
 * Chromium Manifest V3 Extension API bridge (Google Chrome & Microsoft Edge).
 * Wraps `chrome` APIs safely whether they return Promises or accept callbacks.
 */
(function (root) {
  'use strict';

  function getNamespace() {
    if (typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.runtime) {
      return { api: globalThis.chrome, isPromiseNative: false };
    }
    if (typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime) {
      return { api: globalThis.browser, isPromiseNative: true };
    }
    return null;
  }

  function callApi(namespaceObj, methodName, ...args) {
    const ns = getNamespace();
    if (!ns) {
      return Promise.reject(new Error('WebExtension API is unavailable in this context.'));
    }

    const target = namespaceObj(ns.api);
    if (!target || typeof target[methodName] !== 'function') {
      return Promise.reject(new Error(`Browser API method "${methodName}" is not supported.`));
    }

    if (ns.isPromiseNative) {
      return Promise.resolve(target[methodName](...args));
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      try {
        const maybePromise = target[methodName](...args, (result) => {
          if (settled) return;
          settled = true;
          const err = ns.api.runtime?.lastError;
          if (err) {
            reject(new Error(err.message || String(err)));
          } else {
            resolve(result);
          }
        });

        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (res) => {
              if (!settled) {
                settled = true;
                resolve(res);
              }
            },
            (err) => {
              if (!settled) {
                settled = true;
                reject(err);
              }
            }
          );
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  }

  async function getActiveTab() {
    const tabs = await callApi((api) => api.tabs, 'query', {
      active: true,
      currentWindow: true,
    });
    if (!Array.isArray(tabs) || tabs.length === 0) {
      throw new Error('No active tab found.');
    }
    return tabs[0];
  }

  async function executeScriptFile(tabId, filePath) {
    const ns = getNamespace();
    if (!ns) {
      throw new Error('WebExtension API is unavailable.');
    }

    if (ns.api.scripting?.executeScript) {
      const results = await callApi((api) => api.scripting, 'executeScript', {
        target: { tabId },
        files: [filePath],
      });
      if (!Array.isArray(results) || results.length === 0) {
        return null;
      }
      return results[0]?.result ?? null;
    }

    throw new Error('chrome.scripting.executeScript is unavailable (Manifest V3 required).');
  }

  async function ensureHostPermission(rawUrl) {
    const ns = getNamespace();
    if (!ns || !ns.api.permissions?.contains || !ns.api.permissions?.request) {
      return true;
    }
    let originPattern;
    try {
      const u = new URL(rawUrl);
      originPattern = `${u.protocol}//${u.host}/*`;
    } catch (_err) {
      return false;
    }

    try {
      const granted = await callApi((api) => api.permissions, 'contains', {
        origins: [originPattern],
      });
      if (granted) return true;
      return await callApi((api) => api.permissions, 'request', {
        origins: [originPattern],
      });
    } catch (_err) {
      return true;
    }
  }

  async function fetchUrlHtml(rawUrl) {
    const normalized = normalizeTargetUrl(rawUrl);
    await ensureHostPermission(normalized);

    const response = await fetch(normalized, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while fetching URL.`);
    }

    const html = await response.text();
    return { html, finalUrl: response.url || normalized };
  }

  function normalizeTargetUrl(rawUrl) {
    let trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      throw new Error('Please enter a valid http:// or https:// URL.');
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http:// and https:// URLs are supported.');
    }
    return parsed.toString();
  }

  function isRestrictedUrl(url) {
    if (!url) return true;
    const blockedPrefixes = [
      'chrome://',
      'chrome-extension://',
      'edge://',
      'extension://',
      'about:',
      'view-source:',
      'devtools://',
    ];
    if (blockedPrefixes.some((prefix) => url.startsWith(prefix))) {
      return true;
    }
    return (
      url.startsWith('https://chrome.google.com/webstore') ||
      url.startsWith('https://chromewebstore.google.com') ||
      url.startsWith('https://microsoftedge.microsoft.com/addons')
    );
  }

  async function verifySiteWithMcp(mcpEndpointUrl, payload) {
    const endpoint = String(mcpEndpointUrl || '').trim();
    if (!endpoint) return null;

    const parsedEndpoint = normalizeTargetUrl(endpoint);
    const response = await fetch(parsedEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: 'verify_site',
          arguments: payload,
        },
      }),
    });

    if (!response.ok) {
      throw new Error(`MCP server returned HTTP ${response.status}`);
    }

    const rpc = await response.json();
    const res = rpc?.result || {};
    if (res.structuredContent && typeof res.structuredContent.status === 'string') {
      return res.structuredContent;
    }
    if (typeof res.status === 'string') {
      return res;
    }
    if (Array.isArray(res.content)) {
      const textItem = res.content.find((item) => item?.type === 'text' && item.text);
      if (textItem) {
        try {
          const parsed = JSON.parse(textItem.text);
          if (parsed && typeof parsed.status === 'string') return parsed;
        } catch (_err) {
          const lower = textItem.text.toLowerCase();
          if (lower.includes('invalid') || lower.includes('duplicate')) {
            return { status: 'invalid', reason: textItem.text };
          }
          if (lower.includes('verified') || lower.includes('original')) {
            return { status: 'verified', reason: textItem.text };
          }
        }
      }
    }
    return null;
  }

  root.CleanPageAPI = {
    getActiveTab,
    executeScriptFile,
    fetchUrlHtml,
    verifySiteWithMcp,
    normalizeTargetUrl,
    isRestrictedUrl,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

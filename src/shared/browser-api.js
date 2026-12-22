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

  async function getStorageValue(areaName, key) {
    const result = await callApi((api) => api.storage && api.storage[areaName], 'get', key);
    return result && Object.prototype.hasOwnProperty.call(result, key) ? result[key] : null;
  }

  async function setStorageValue(areaName, key, value) {
    await callApi((api) => api.storage && api.storage[areaName], 'set', { [key]: value });
  }

  async function openSettings(section) {
    const ns = getNamespace();
    if (!ns || !ns.api.runtime?.openOptionsPage) {
      throw new Error('Browser extension settings are unavailable.');
    }
    await callApi((api) => api.runtime, 'openOptionsPage');
    if (section) {
      const settingsUrl = ns.api.runtime.getURL(`src/popup/settings.html#${encodeURIComponent(section)}`);
      const tabs = await callApi((api) => api.tabs, 'query', { url: settingsUrl.split('#')[0] });
      if (Array.isArray(tabs) && tabs.length) {
        await callApi((api) => api.tabs, 'update', tabs[0].id, { url: settingsUrl, active: true });
      }
    }
  }

  async function sendNotification(title, message) {
    const ns = getNamespace();
    if (!ns || !ns.api.notifications?.create) {
      throw new Error('Browser notifications are unavailable.');
    }
    return callApi((api) => api.notifications, 'create', `cleanpage-${Date.now()}`, {
      type: 'basic',
      iconUrl: ns.api.runtime.getURL('icons/icon-128.png'),
      title: String(title).slice(0, 80),
      message: String(message).slice(0, 240),
    });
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
      throw new Error('This browser does not support optional website permissions.');
    }
    let target;
    try {
      target = new URL(rawUrl);
    } catch (_err) {
      throw new Error('Cannot request website access for an invalid URL.');
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      throw new Error('Website access is available only for HTTP and HTTPS URLs.');
    }
    const originPattern = `${target.origin}/*`;

    try {
      const granted = await callApi((api) => api.permissions, 'contains', {
        origins: [originPattern],
      });
      if (granted) return true;
    } catch (error) {
      throw new Error(`Could not check website access permission: ${error.message || String(error)}`);
    }

    let granted;
    try {
      granted = await callApi((api) => api.permissions, 'request', {
        origins: [originPattern],
      });
    } catch (error) {
      throw new Error(`Could not request access to ${target.origin}: ${error.message || String(error)}`);
    }
    if (!granted) {
      throw new Error(`Website access was denied for ${target.origin}. Grant access to this site and try again.`);
    }
    return true;
  }

  async function fetchUrlHtml(rawUrl) {
    const normalized = normalizeTargetUrl(rawUrl);
    await ensureHostPermission(normalized);

    let response;
    try {
      response = await fetch(normalized, {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
      });
    } catch (error) {
      throw new Error(`Could not fetch ${new URL(normalized).origin}: ${error.message || String(error)}`);
    }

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

  root.CleanPageAPI = {
    getActiveTab,
    executeScriptFile,
    fetchUrlHtml,
    normalizeTargetUrl,
    isRestrictedUrl,
    getLocalStorage: (key) => getStorageValue('local', key),
    setLocalStorage: (key, value) => setStorageValue('local', key, value),
    getSessionStorage: (key) => getStorageValue('session', key),
    setSessionStorage: (key, value) => setStorageValue('session', key, value),
    openSettings,
    sendNotification,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

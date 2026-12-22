'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const popup = fs.readFileSync(path.join(root, 'src', 'popup', 'popup.html'), 'utf8');
const popupScript = fs.readFileSync(path.join(root, 'src', 'popup', 'popup.js'), 'utf8');
const settings = fs.readFileSync(path.join(root, 'src', 'popup', 'settings.html'), 'utf8');
const settingsScript = fs.readFileSync(path.join(root, 'src', 'popup', 'settings.js'), 'utf8');

test('exposes an accessible three-dot menu and all requested settings sections', () => {
  const sections = [
    'dashboard', 'settings', 'connections', 'mcp', 'history',
    'cloudflare', 'api', 'security', 'help',
  ];
  assert.match(popup, /id="popupMenuToggle"[^>]*aria-haspopup="true"[^>]*aria-expanded="false"/);
  assert.match(popup, /role="menu"/);
  assert.match(settings, /id="menuToggle"[^>]*aria-haspopup="true"[^>]*aria-expanded="false"/);
  for (const section of sections) {
    assert.match(settings, new RegExp(`data-page="${section}"`));
    assert.match(settings, new RegExp(`href="#${section}"`));
  }
  assert.match(settingsScript, /function setSection\(section\)/);
});

test('configures a dedicated options tab without weakening the extension CSP', () => {
  assert.deepEqual(manifest.options_ui, {
    page: 'src/popup/settings.html',
    open_in_tab: true,
  });
  assert.ok(manifest.permissions.includes('storage'));
  assert.ok(manifest.permissions.includes('notifications'));
  assert.match(settings, /href="settings\.css"/);
  assert.match(settings, /src="settings\.js"/);
  assert.doesNotMatch(settings, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(settings, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(settings, /<style\b/i);
  assert.doesNotMatch(settings, /\sstyle\s*=/i);
  assert.doesNotMatch(manifest.content_security_policy.extension_pages, /unsafe-inline|unsafe-eval/i);
});

test('surfaces actual backend connection states instead of simulated provider success', () => {
  assert.match(settingsScript, /apiFetch\('\/api\/connections'\)/);
  assert.match(settingsScript, /statusLabel\(status\.status\)/);
  assert.match(settingsScript, /unavailable\.disabled = true/);
  assert.match(settings, /Only verified, live connections appear as Connected/);
});

test('uses active-tab extraction for the current authenticated ChatGPT SPA', () => {
  assert.match(popupScript, /hostname === 'chatgpt\.com' \|\| hostname === 'chat\.openai\.com'/);
  assert.match(popupScript, /if \(canFallbackToLive && isAuthenticatedSpaUrl\(state\.activeTabUrl\)\)/);
  assert.match(popupScript, /result = await scrapeLiveTab\(state\.activeTabId\)/);
});

test('verifies the generated AI prompt directly when no edited output is pasted', () => {
  assert.match(popupScript, /aiOutput \|\| buildAiPromptText\(state\.result\)/);
  assert.match(popup, /Leave blank to verify the generated prompt/);
});

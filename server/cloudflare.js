'use strict';

const API_BASE = 'https://api.cloudflare.com/client/v4';

async function cloudflareRequest(credentials, path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${credentials.apiToken}`,
      Accept: 'application/json',
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : isFormData ? options.body : JSON.stringify(options.body),
    signal: AbortSignal.timeout(15000),
  });
  let payload;
  try {
    payload = await response.json();
  } catch (_error) {
    throw new Error(`Cloudflare returned an unreadable response (HTTP ${response.status}).`);
  }
  if (!response.ok || payload.success !== true) {
    const message = Array.isArray(payload.errors)
      ? payload.errors.map((error) => error.message).filter(Boolean).join('; ')
      : '';
    const safeMessage = (message || `Cloudflare request failed (HTTP ${response.status}).`)
      .split(credentials.apiToken)
      .join('[redacted]');
    throw new Error(safeMessage);
  }
  return payload.result;
}

async function verifyCloudflareCredentials(credentials) {
  const token = await cloudflareRequest(credentials, '/user/tokens/verify');
  if (token.status !== 'active') throw new Error(`Cloudflare API token status is "${token.status || 'unknown'}".`);
  const account = await cloudflareRequest(credentials, `/accounts/${encodeURIComponent(credentials.accountId)}`);
  if (String(account.id || '').toLowerCase() !== credentials.accountId.toLowerCase()) {
    throw new Error('Cloudflare account details did not match the configured Account ID.');
  }
  const permissions = [{ capability: 'Account read', available: true }];
  let zones = [];
  try {
    zones = await cloudflareRequest(credentials, `/zones?account.id=${encodeURIComponent(credentials.accountId)}&per_page=1`);
    permissions.push({ capability: 'Zones read', available: true });
  } catch (error) {
    permissions.push({ capability: 'Zones read', available: false, reason: error.message });
  }
  if (zones.length) {
    try {
      await cloudflareRequest(credentials, `/zones/${encodeURIComponent(zones[0].id)}/dns_records?per_page=1`);
      permissions.push({ capability: 'DNS read', available: true });
    } catch (error) {
      permissions.push({ capability: 'DNS read', available: false, reason: error.message });
    }
  } else {
    permissions.push({ capability: 'DNS read', available: false, reason: 'No accessible zone was available for a non-destructive test.' });
  }
  try {
    await cloudflareRequest(credentials, `/accounts/${encodeURIComponent(credentials.accountId)}/workers/scripts?per_page=1`);
    permissions.push({ capability: 'Workers read', available: true });
  } catch (error) {
    permissions.push({ capability: 'Workers read', available: false, reason: error.message });
  }
  try {
    await cloudflareRequest(credentials, `/accounts/${encodeURIComponent(credentials.accountId)}/pages/projects?per_page=1`);
    permissions.push({ capability: 'Pages read', available: true });
  } catch (error) {
    permissions.push({ capability: 'Pages read', available: false, reason: error.message });
  }
  return {
    account: { id: account.id, name: account.name },
    tokenStatus: token.status,
    permissions,
  };
}

module.exports = { cloudflareRequest, verifyCloudflareCredentials };

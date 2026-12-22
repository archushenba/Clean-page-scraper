'use strict';

const crypto = require('node:crypto');
const dns = require('node:dns/promises');
const net = require('node:net');

function getEncryptionKey(encoded = process.env.CLEANPAGE_SECRET_KEY) {
  encoded = encoded || '';
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw new Error('CLEANPAGE_SECRET_KEY must be a base64-encoded 32-byte key.');
  }
  return key;
}

function assertAdminTokenConfigured(token = process.env.CLEANPAGE_ADMIN_TOKEN) {
  if (!token || token.length < 32) {
    throw new Error('CLEANPAGE_ADMIN_TOKEN must contain at least 32 characters.');
  }
}

function encryptSecret(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64')).join('.');
}

function decryptSecret(envelope) {
  const parts = String(envelope || '').split('.');
  if (parts.length !== 3) throw new Error('Stored credential is invalid.');
  const [iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
}

function isAdminAuthorized(header) {
  assertAdminTokenConfigured();
  const match = /^Bearer\s+(.+)$/i.exec(String(header || ''));
  if (!match) return false;
  const expected = crypto.createHash('sha256').update(process.env.CLEANPAGE_ADMIN_TOKEN).digest();
  const actual = crypto.createHash('sha256').update(match[1]).digest();
  return crypto.timingSafeEqual(expected, actual);
}

function isPrivateAddress(address) {
  const normalized = address.toLowerCase();
  if (net.isIPv4(normalized)) {
    const [a, b, c] = normalized.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0 && c === 113);
  }
  if (net.isIPv6(normalized)) {
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length);
      return net.isIPv4(mapped) ? isPrivateAddress(mapped) : true;
    }
    return normalized.startsWith('::') ||
      normalized.startsWith('fc') || normalized.startsWith('fd') ||
      normalized.startsWith('fe8') || normalized.startsWith('fe9') ||
      normalized.startsWith('fea') || normalized.startsWith('feb') || normalized.startsWith('fec') ||
      normalized.startsWith('ff') || normalized.startsWith('2001:db8:');
  }
  return true;
}

async function assertPublicMcpHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return;
  const addresses = net.isIP(host)
    ? [{ address: host }]
    : await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error('MCP server host must resolve only to public IP addresses.');
  }
}

async function validateMcpEndpoint(rawEndpoint) {
  if (String(rawEndpoint || '').length > 2048) {
    throw new Error('MCP server URL must be 2048 characters or fewer.');
  }
  let endpoint;
  try {
    endpoint = new URL(String(rawEndpoint || ''));
  } catch (_error) {
    throw new Error('Enter a valid MCP server URL.');
  }
  if (endpoint.username || endpoint.password || endpoint.hash || endpoint.search) {
    throw new Error('MCP URLs cannot include embedded credentials, query parameters, or fragments; use the authentication field.');
  }
  const hostname = endpoint.hostname.toLowerCase();
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && isLoopback)) {
    throw new Error('MCP servers must use HTTPS. HTTP is allowed only for localhost.');
  }
  if (net.isIP(hostname.replace(/^\[|\]$/g, '')) && !isLoopback) {
    throw new Error('MCP servers at private or literal IP addresses are not allowed.');
  }
  await assertPublicMcpHost(hostname);
  return endpoint.toString();
}

module.exports = {
  assertAdminTokenConfigured,
  decryptSecret,
  encryptSecret,
  getEncryptionKey,
  isAdminAuthorized,
  assertPublicMcpHost,
  isPrivateAddress,
  validateMcpEndpoint,
};

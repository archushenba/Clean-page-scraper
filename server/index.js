'use strict';

const { getConfiguration, loadEnvironment } = require('./config');
loadEnvironment();

const http = require('node:http');
const {
  decryptSecret,
  encryptSecret,
  isAdminAuthorized,
} = require('./security');
const { cloudflareRequest, verifyCloudflareCredentials } = require('./cloudflare');
const { connectMcpServer, disconnectMcpServer, verifyWithMcp } = require('./mcp');
const {
  database,
  getConnection,
  getLatestVerificationLog,
  listMcpServers,
  listVerificationLogs,
  logVerification,
  saveConnection,
} = require('./store');

const PORT = Number(process.env.PORT || 8787);
const HOST = '127.0.0.1';
const PROVIDERS = [
  ['cloudflare', 'Cloudflare'],
  ['github', 'GitHub'],
  ['google', 'Google'],
  ['microsoft', 'Microsoft'],
  ['supabase', 'Supabase'],
  ['firebase', 'Firebase'],
  ['vercel', 'Vercel'],
  ['netlify', 'Netlify'],
  ['aws', 'AWS'],
  ['mcp', 'MCP Servers'],
  ['custom-api', 'Custom API'],
];

function jsonResponse(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function redact(message, secret = '') {
  let output = String(message || 'Request failed.').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  if (secret) output = output.split(secret).join('[redacted]');
  return output.slice(0, 500);
}

function validateId(value, label) {
  const id = String(value || '');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error(`${label} is invalid.`);
  return id;
}

function validateCloudflareInput(body) {
  const accountId = String(body.accountId || '').trim();
  const apiToken = String(body.apiToken || '').trim();
  if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error('Cloudflare Account ID must be 32 hexadecimal characters.');
  if (!apiToken || apiToken.length > 4096) throw new Error('Enter a valid Cloudflare API token.');
  return { accountId, apiToken };
}

function cloudflareCredentials() {
  const connection = getConnection('cloudflare');
  if (!connection || !connection.secret_ciphertext) throw new Error('Cloudflare is not connected. Configure and verify credentials first.');
  return decryptSecret(connection.secret_ciphertext);
}

async function assertZoneInAccount(credentials, zoneId) {
  const zone = await cloudflareRequest(credentials, `/zones/${encodeURIComponent(zoneId)}`);
  if (!zone.account || zone.account.id !== credentials.accountId) {
    throw new Error('The selected zone does not belong to the connected Cloudflare account.');
  }
  return zone;
}

function cloudflareError(error, credentials) {
  const message = redact(error, credentials && credentials.apiToken);
  logVerification({ provider: 'cloudflare', operation: 'api_request', status: 'verification_failed', message });
  return message;
}

function sanitizeCloudflareRecord(record) {
  return {
    id: record.id,
    type: record.type,
    name: record.name,
    content: record.content,
    proxied: Boolean(record.proxied),
    ttl: record.ttl,
    comment: record.comment || '',
  };
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Request body exceeds the 1 MB limit.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Request body must be a JSON object.');
    }
    return body;
  } catch (_error) {
    if (_error.message === 'Request body must be a JSON object.') throw _error;
    throw new Error('Request body must be valid JSON.');
  }
}

function dashboardData() {
  const cloudflare = getConnection('cloudflare');
  const mcpServers = listMcpServers();
  const activeConnections = Number(cloudflare && cloudflare.status === 'connected') +
    mcpServers.filter((server) => server.status === 'connected').length;
  const failedConnections = Number(cloudflare && cloudflare.status === 'failed') +
    mcpServers.filter((server) => server.status === 'failed').length;
  const logs = listVerificationLogs(100);
  const latestVerification = getLatestVerificationLog();
  return {
    totals: {
      integrations: PROVIDERS.length,
      activeConnections,
      failedConnections,
      mcpServers: mcpServers.length,
    },
    cloudflare: cloudflare ? {
      status: cloudflare.status,
      account: cloudflare.details.account || null,
      permissions: cloudflare.details.permissions || [],
      lastCheckedAt: cloudflare.last_checked_at,
    } : { status: 'not_configured', account: null, lastCheckedAt: null },
    lastVerificationAt: latestVerification ? latestVerification.created_at : null,
    recentActivity: logs.slice(0, 8),
  };
}

async function route(req, res, url) {
  const method = req.method;
  const pathname = url.pathname;
  if (method === 'GET' && pathname === '/api/health') {
    return jsonResponse(res, 200, { ok: true, service: 'cleanpage-companion' });
  }
  if (!isAdminAuthorized(req.headers.authorization)) {
    return jsonResponse(res, 401, { error: 'Authorization required. Enter the companion API token in Settings.' });
  }
  if (method === 'GET' && pathname === '/api/dashboard') return jsonResponse(res, 200, dashboardData());
  if (method === 'GET' && pathname === '/api/connections') {
    const mcpServers = listMcpServers();
    const mcpStatus = mcpServers.some((server) => server.status === 'connected') ? 'connected' :
      mcpServers.some((server) => server.status === 'failed') ? 'failed' :
        mcpServers.length ? 'disconnected' : 'not_configured';
    const mcpLastCheckedAt = mcpServers
      .map((server) => server.lastCheckedAt)
      .filter(Boolean)
      .sort()
      .pop() || null;
    const records = PROVIDERS.map(([id, name]) => {
      const saved = id === 'mcp' ? { status: mcpStatus, last_checked_at: mcpLastCheckedAt, details: { configuredServers: mcpServers.length } } : getConnection(id);
      return {
        id,
        name,
        status: id === 'mcp' ? mcpStatus :
          saved ? saved.status : 'not_configured',
        lastCheckedAt: saved ? saved.last_checked_at : null,
        details: saved ? saved.details : {},
        supported: id === 'cloudflare' || id === 'mcp',
      };
    });
    return jsonResponse(res, 200, { connections: records });
  }
  if (method === 'GET' && pathname === '/api/verification/history') {
    return jsonResponse(res, 200, { entries: listVerificationLogs(100) });
  }

  if (pathname === '/api/cloudflare/connect' && method === 'POST') {
    const credentials = validateCloudflareInput(await readJson(req));
    try {
      const verified = await verifyCloudflareCredentials(credentials);
      const lastCheckedAt = new Date().toISOString();
      saveConnection({
        provider: 'cloudflare',
        status: 'connected',
        details: { account: verified.account, permissions: verified.permissions, tokenStatus: verified.tokenStatus },
        secretCiphertext: encryptSecret(credentials),
        lastCheckedAt,
      });
      logVerification({
        provider: 'cloudflare',
        operation: 'connect_test',
        status: 'verified',
        message: 'Cloudflare token and account access were both verified.',
        details: { account: verified.account, permissions: verified.permissions },
      });
      return jsonResponse(res, 200, { status: 'connected', ...verified, lastCheckedAt });
    } catch (error) {
      saveConnection({ provider: 'cloudflare', status: 'failed', details: {}, lastCheckedAt: new Date().toISOString() });
      const message = redact(error, credentials.apiToken);
      logVerification({ provider: 'cloudflare', operation: 'connect_test', status: 'verification_failed', message });
      return jsonResponse(res, 400, { error: message, status: 'failed' });
    }
  }
  if (pathname === '/api/cloudflare/disconnect' && method === 'POST') {
    saveConnection({ provider: 'cloudflare', status: 'disconnected', details: {} });
    logVerification({ provider: 'cloudflare', operation: 'disconnect', status: 'pending', message: 'Cloudflare credentials removed.' });
    return jsonResponse(res, 200, { status: 'disconnected' });
  }
  if (pathname === '/api/cloudflare/test' && method === 'POST') {
    const credentials = cloudflareCredentials();
    try {
      const verified = await verifyCloudflareCredentials(credentials);
      const lastCheckedAt = new Date().toISOString();
      saveConnection({
        provider: 'cloudflare', status: 'connected',
        details: { account: verified.account, permissions: verified.permissions, tokenStatus: verified.tokenStatus },
        secretCiphertext: getConnection('cloudflare').secret_ciphertext,
        lastCheckedAt,
      });
      logVerification({ provider: 'cloudflare', operation: 'connection_test', status: 'verified', message: 'Cloudflare API test passed for the configured account.', details: verified });
      return jsonResponse(res, 200, { status: 'connected', ...verified, lastCheckedAt });
    } catch (error) {
      const message = cloudflareError(error, credentials);
      saveConnection({ provider: 'cloudflare', status: 'failed', details: {}, secretCiphertext: getConnection('cloudflare').secret_ciphertext, lastCheckedAt: new Date().toISOString() });
      return jsonResponse(res, 502, { error: message, status: 'failed' });
    }
  }

  if (pathname === '/api/cloudflare/zones' && method === 'GET') {
    const credentials = cloudflareCredentials();
    try {
      const zones = await cloudflareRequest(credentials, `/zones?account.id=${encodeURIComponent(credentials.accountId)}&per_page=50`);
      return jsonResponse(res, 200, { zones: zones.map(({ id, name, status, type }) => ({ id, name, status, type })) });
    } catch (error) {
      return jsonResponse(res, 502, { error: cloudflareError(error, credentials) });
    }
  }
  const zoneMatch = /^\/api\/cloudflare\/zones\/([^/]+)\/dns$/.exec(pathname);
  if (zoneMatch) {
    const credentials = cloudflareCredentials();
    const zoneId = validateId(decodeURIComponent(zoneMatch[1]), 'Zone ID');
    if (method === 'GET') {
      try {
        await assertZoneInAccount(credentials, zoneId);
        const records = await cloudflareRequest(credentials, `/zones/${encodeURIComponent(zoneId)}/dns_records?per_page=100`);
        return jsonResponse(res, 200, { records: records.map(sanitizeCloudflareRecord) });
      } catch (error) {
        return jsonResponse(res, 502, { error: cloudflareError(error, credentials) });
      }
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const type = String(body.type || '').toUpperCase();
      const name = String(body.name || '').trim();
      const content = String(body.content || '').trim();
      if (!['A', 'AAAA', 'CNAME', 'TXT'].includes(type)) throw new Error('DNS type must be A, AAAA, CNAME, or TXT.');
      if (!name || name.length > 253 || !content || content.length > 2048 || /[\u0000-\u001f\u007f]/.test(name + content)) {
        throw new Error('DNS name and content are required, must be within length limits, and cannot contain control characters.');
      }
      try {
        const zone = await assertZoneInAccount(credentials, zoneId);
        const expectedName = name === '@' ? zone.name : name.toLowerCase() === zone.name.toLowerCase() ||
          name.toLowerCase().endsWith(`.${zone.name.toLowerCase()}`) ? name : `${name}.${zone.name}`;
        const created = await cloudflareRequest(credentials, `/zones/${encodeURIComponent(zoneId)}/dns_records`, {
          method: 'POST',
          body: { type, name, content, ttl: Math.min(Math.max(Number(body.ttl) || 1, 1), 86400), proxied: type === 'A' || type === 'AAAA' || type === 'CNAME' ? Boolean(body.proxied) : false },
        });
        const confirmed = await cloudflareRequest(credentials, `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(created.id)}`);
        const verified = confirmed.id === created.id && confirmed.type === created.type &&
          confirmed.name === created.name && confirmed.content === created.content &&
          confirmed.name.toLowerCase() === expectedName.toLowerCase() && confirmed.content === content;
        const status = verified ? 'verified' : 'verification_failed';
        logVerification({
          provider: 'cloudflare',
          operation: 'dns_create',
          status,
          message: verified ? 'DNS record creation was confirmed by an independent read-back.' : 'DNS record could not be confirmed by an independent read-back.',
          details: { zoneId, recordId: created.id, name, type },
        });
        return jsonResponse(res, verified ? 201 : 502, { record: sanitizeCloudflareRecord(confirmed), verificationStatus: status });
      } catch (error) {
        return jsonResponse(res, 502, { error: cloudflareError(error, credentials) });
      }
    }
    return jsonResponse(res, 405, { error: 'Method not allowed.' });
  }
  if (pathname === '/api/cloudflare/workers' && method === 'GET') {
    const credentials = cloudflareCredentials();
    try {
      const workers = await cloudflareRequest(credentials, `/accounts/${encodeURIComponent(credentials.accountId)}/workers/scripts?per_page=100`);
      return jsonResponse(res, 200, { workers: workers.map(({ id, etag, modified_on, created_on }) => ({ id, etag, modifiedOn: modified_on, createdOn: created_on })) });
    } catch (error) {
      return jsonResponse(res, 502, { error: cloudflareError(error, credentials) });
    }
  }
  if (pathname === '/api/cloudflare/pages' && method === 'GET') {
    const credentials = cloudflareCredentials();
    try {
      const projects = await cloudflareRequest(credentials, `/accounts/${encodeURIComponent(credentials.accountId)}/pages/projects`);
      return jsonResponse(res, 200, { projects: projects.map(({ name, subdomain, domains, production_branch }) => ({ name, subdomain, domains, productionBranch: production_branch })) });
    } catch (error) {
      return jsonResponse(res, 502, { error: cloudflareError(error, credentials) });
    }
  }
  const pagesDeployMatch = /^\/api\/cloudflare\/pages\/([^/]+)\/deployments$/.exec(pathname);
  if (pagesDeployMatch && method === 'GET') {
    const credentials = cloudflareCredentials();
    const project = decodeURIComponent(pagesDeployMatch[1]);
    try {
      const deployments = await cloudflareRequest(credentials, `/accounts/${encodeURIComponent(credentials.accountId)}/pages/projects/${encodeURIComponent(project)}/deployments?per_page=20`);
      return jsonResponse(res, 200, { deployments: deployments.map(({ id, url, environment, latest_stage, created_on }) => ({ id, url, environment, status: latest_stage && latest_stage.status, createdOn: created_on })) });
    } catch (error) {
      return jsonResponse(res, 502, { error: cloudflareError(error, credentials) });
    }
  }
  if (pagesDeployMatch && method === 'POST') {
    const credentials = cloudflareCredentials();
    const project = decodeURIComponent(pagesDeployMatch[1]);
    const body = await readJson(req);
    const branch = String(body.branch || '').trim();
    if (!branch || branch.length > 256) throw new Error('Enter a valid Pages deployment branch.');
    try {
      const form = new FormData();
      form.set('branch', branch);
      const deployment = await cloudflareRequest(credentials, `/accounts/${encodeURIComponent(credentials.accountId)}/pages/projects/${encodeURIComponent(project)}/deployments`, {
        method: 'POST',
        body: form,
      });
      logVerification({ provider: 'cloudflare', operation: 'pages_deploy', status: 'pending', message: 'Cloudflare Pages deployment started; monitor its deployment status.', details: { project, deploymentId: deployment.id } });
      return jsonResponse(res, 202, { deployment: { id: deployment.id, url: deployment.url, status: deployment.latest_stage && deployment.latest_stage.status } });
    } catch (error) {
      return jsonResponse(res, 502, { error: cloudflareError(error, credentials) });
    }
  }

  if (pathname === '/api/mcp/servers' && method === 'GET') return jsonResponse(res, 200, { servers: listMcpServers() });
  if (pathname === '/api/mcp/servers' && method === 'POST') {
    const input = await readJson(req);
    const server = await connectMcpServer(input);
    return jsonResponse(res, 200, { server });
  }
  const mcpMatch = /^\/api\/mcp\/servers\/([^/]+)$/.exec(pathname);
  const mcpDisconnectMatch = /^\/api\/mcp\/servers\/([^/]+)\/disconnect$/.exec(pathname);
  if (mcpDisconnectMatch && method === 'POST') {
    await disconnectMcpServer(validateId(decodeURIComponent(mcpDisconnectMatch[1]), 'MCP server ID'), false);
    logVerification({ provider: 'mcp', operation: 'disconnect', status: 'pending', message: 'MCP server disconnected; configuration retained.' });
    return jsonResponse(res, 200, { status: 'disconnected' });
  }
  const mcpTrustMatch = /^\/api\/mcp\/servers\/([^/]+)\/trust$/.exec(pathname);
  if (mcpTrustMatch && method === 'POST') {
    const id = validateId(decodeURIComponent(mcpTrustMatch[1]), 'MCP server ID');
    const body = await readJson(req);
    if (typeof body.trustVerify !== 'boolean') throw new Error('trustVerify must be true or false.');
    const update = database.prepare('UPDATE mcp_servers SET trusted_verify = ?, updated_at = ? WHERE id = ?')
      .run(Number(body.trustVerify), new Date().toISOString(), id);
    if (!update.changes) return jsonResponse(res, 404, { error: 'MCP server configuration was not found.' });
    const message = body.trustVerify
      ? 'Explicit consent recorded to run this MCP server’s verify_site tool.'
      : 'Consent to run this MCP server’s verify_site tool was removed.';
    logVerification({ provider: 'mcp', operation: 'verification_consent', status: 'pending', message, details: { id, trustVerify: body.trustVerify } });
    return jsonResponse(res, 200, { server: listMcpServers().find((server) => server.id === id) });
  }
  if (mcpMatch && method === 'DELETE') {
    await disconnectMcpServer(validateId(decodeURIComponent(mcpMatch[1]), 'MCP server ID'));
    return jsonResponse(res, 200, { status: 'disconnected' });
  }
  const verifyMatch = /^\/api\/mcp\/servers\/([^/]+)\/test$/.exec(pathname);
  if (verifyMatch && method === 'POST') {
    const id = validateId(decodeURIComponent(verifyMatch[1]), 'MCP server ID');
    const server = listMcpServers().find((item) => item.id === id);
    if (!server) return jsonResponse(res, 404, { error: 'MCP server configuration was not found.' });
    const secretRow = database.prepare('SELECT secret_ciphertext FROM mcp_servers WHERE id = ?').get(id);
    const authToken = secretRow && secretRow.secret_ciphertext
      ? decryptSecret(secretRow.secret_ciphertext).authToken
      : '';
    const refreshed = await connectMcpServer({ ...server, authToken });
    return jsonResponse(res, 200, { server: refreshed, verificationStatus: 'verified' });
  }
  if (pathname === '/api/verify/site' && method === 'POST') {
    const input = await readJson(req);
    const localStatus = ['verified', 'verification_failed'].includes(input.localStatus) ? input.localStatus : 'pending';
    if (localStatus === 'verification_failed') {
      const message = 'Local site verification failed; independent MCP checks were not run.';
      logVerification({ provider: 'verification', operation: 'site_cross_check', status: 'verification_failed', message });
      return jsonResponse(res, 200, { status: 'verification_failed', message, mcpResults: [] });
    }
    const results = [];
    for (const server of listMcpServers().filter((item) => item.status === 'connected')) {
      try {
        results.push({ id: server.id, ...(await verifyWithMcp(server.id, {
          url: String(input.url || '').slice(0, 2048),
          domain: String(input.domain || '').slice(0, 253),
          title: String(input.title || '').slice(0, 500),
          canonical: String(input.canonical || '').slice(0, 2048),
          ogUrl: String(input.ogUrl || '').slice(0, 2048),
          contentHash: String(input.contentHash || '').slice(0, 128),
        })) });
      } catch (error) {
        results.push({ id: server.id, status: 'verification_failed', reason: redact(error) });
      }
    }
    let status = 'pending';
    if (localStatus === 'verification_failed' || results.some((item) => item.status === 'verification_failed')) {
      status = 'verification_failed';
    } else if (localStatus === 'verified' && results.length > 0 && results.every((item) => item.status === 'verified')) {
      status = 'verified';
    } else if (localStatus === 'verified' || results.some((item) => item.status === 'partially_verified')) {
      status = 'partially_verified';
    }
    const message = status === 'verified'
      ? 'Local site checks and every connected MCP verifier agree.'
      : status === 'verification_failed'
        ? 'At least one independent verification check failed.'
        : status === 'partially_verified'
          ? 'Local checks passed, but independent MCP verification is incomplete.'
          : 'Verification is pending; no usable local or independent result is available.';
    logVerification({ provider: 'verification', operation: 'site_cross_check', status, message, details: { mcpResults: results.map(({ id, status: resultStatus }) => ({ id, status: resultStatus })) } });
    return jsonResponse(res, 200, { status, message, mcpResults: results });
  }

  return jsonResponse(res, 404, { error: 'API route not found.' });
}

function createServer() {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && /^chrome-extension:\/\/[a-z]{32}$/.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    } else if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return jsonResponse(res, 403, { error: 'This origin is not allowed.' });
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    try {
      await route(req, res, new URL(req.url, `http://${HOST}:${PORT}`));
    } catch (error) {
      const status = /Authorization required/.test(error.message) ? 401 :
        /not found/i.test(error.message) ? 404 : /not allowed/i.test(error.message) ? 403 : 400;
      const message = redact(error);
      if (req.url !== '/api/health') {
        logVerification({ provider: 'api', operation: req.method, status: 'verification_failed', message });
      }
      if (!res.headersSent) jsonResponse(res, status, { error: message });
    }
  });
}

if (require.main === module) {
  try {
    getConfiguration();
    database.prepare("UPDATE mcp_servers SET status='disconnected', tools_json='[]', resources_json='[]' WHERE status='connected'").run();
    const server = createServer();
    server.listen(PORT, HOST, () => {
      console.log(`CleanPage companion listening at http://${HOST}:${PORT}`);
    });
    process.on('SIGINT', () => server.close(() => process.exit(0)));
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  } catch (error) {
    console.error(`Unable to start companion service: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { createServer, dashboardData, route };

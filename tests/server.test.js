'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanpage-tests-'));
process.env.CLEANPAGE_ADMIN_TOKEN = 'test-admin-token-with-at-least-32-characters';
process.env.CLEANPAGE_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.CLEANPAGE_DB_PATH = path.join(tempDir, 'cleanpage.sqlite');

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const z = require('zod');
const { createServer } = require('../server/index');
const { database, listVerificationLogs } = require('../server/store');
const { decryptSecret, encryptSecret, validateMcpEndpoint } = require('../server/security');
const { disconnectMcpServer, liveClients } = require('../server/mcp');

const ADMIN = process.env.CLEANPAGE_ADMIN_TOKEN;
const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const API_TOKEN = 'cloudflare-test-token-must-not-leak';
const originalFetch = global.fetch;
const apiServer = createServer();
let apiBase;
let mcpHttpServer;
let mcpServerInstance;
let cloudflareFetch;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function cloudflareMock(url, init) {
  const parsed = new URL(url);
  if (init.headers.Authorization !== `Bearer ${API_TOKEN}`) {
    return jsonResponse({ success: false, errors: [{ message: 'Unauthorized' }] }, 401);
  }
  if (parsed.pathname === '/client/v4/user/tokens/verify') {
    return jsonResponse({ success: true, result: { status: 'active' } });
  }
  if (parsed.pathname === `/client/v4/accounts/${ACCOUNT_ID}`) {
    return jsonResponse({ success: true, result: { id: ACCOUNT_ID, name: 'Test Account' } });
  }
  if (parsed.pathname === '/client/v4/zones' && parsed.searchParams.get('account.id') === ACCOUNT_ID) {
    return jsonResponse({ success: true, result: [{ id: 'zone123', name: 'example.com', status: 'active' }] });
  }
  if (parsed.pathname === '/client/v4/zones/zone123') {
    return jsonResponse({ success: true, result: { id: 'zone123', name: 'example.com', account: { id: ACCOUNT_ID } } });
  }
  if (parsed.pathname === '/client/v4/zones/zone123/dns_records' && init.method === 'POST') {
    assert.equal(typeof init.body, 'string');
    const body = JSON.parse(init.body);
    return jsonResponse({ success: true, result: { id: 'record123', type: body.type, name: 'www.example.com', content: body.content, proxied: body.proxied, ttl: body.ttl } });
  }
  if (parsed.pathname === '/client/v4/zones/zone123/dns_records/record123') {
    return jsonResponse({ success: true, result: { id: 'record123', type: 'A', name: 'www.example.com', content: '192.0.2.4', proxied: true, ttl: 1 } });
  }
  if (parsed.pathname === '/client/v4/zones/zone123/dns_records') {
    return jsonResponse({ success: true, result: [] });
  }
  if (parsed.pathname === `/client/v4/accounts/${ACCOUNT_ID}/workers/scripts`) {
    return jsonResponse({ success: true, result: [] });
  }
  if (parsed.pathname === `/client/v4/accounts/${ACCOUNT_ID}/pages/projects`) {
    return jsonResponse({ success: true, result: [] });
  }
  if (parsed.pathname === `/client/v4/accounts/${ACCOUNT_ID}/pages/projects/test-project/deployments` && init.method === 'POST') {
    assert.ok(init.body instanceof FormData);
    assert.equal(init.body.get('branch'), 'staging');
    return jsonResponse({ success: true, result: { id: 'deployment123', url: 'https://test.pages.dev', latest_stage: { status: 'queued' } } });
  }
  return jsonResponse({ success: false, errors: [{ message: `Unexpected API path: ${parsed.pathname}` }] }, 404);
}

function request(pathname, { method = 'GET', body, token = ADMIN, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, apiBase);
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test.before(async () => {
  await new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  cloudflareFetch = (url, init) => cloudflareMock(url, init);
  global.fetch = cloudflareFetch;
});

test.after(async () => {
  global.fetch = originalFetch;
  for (const id of liveClients.keys()) await disconnectMcpServer(id);
  if (mcpServerInstance) await mcpServerInstance.close();
  if (mcpHttpServer) await new Promise((resolve) => mcpHttpServer.close(resolve));
  await new Promise((resolve) => apiServer.close(resolve));
  database.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('requires bearer authentication and exposes only actual integration state', async () => {
  const unauthorized = await request('/api/dashboard', { token: '' });
  assert.equal(unauthorized.status, 401);
  const dashboard = await request('/api/dashboard');
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.body.totals.integrations, 11);
  assert.equal(dashboard.body.totals.activeConnections, 0);
  assert.equal(dashboard.body.cloudflare.status, 'not_configured');
});

test('encrypts credentials and verifies a Cloudflare token and account against the API', async () => {
  const result = await request('/api/cloudflare/connect', {
    method: 'POST',
    body: { accountId: ACCOUNT_ID, apiToken: API_TOKEN },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'connected');
  assert.equal(result.body.account.name, 'Test Account');
  assert.equal(result.body.tokenStatus, 'active');
  assert.deepEqual(result.body.permissions.map((item) => item.capability), [
    'Account read', 'Zones read', 'DNS read', 'Workers read', 'Pages read',
  ]);
  assert.equal(JSON.stringify(result.body).includes(API_TOKEN), false);
  const row = database.prepare("SELECT secret_ciphertext FROM connections WHERE provider='cloudflare'").get();
  assert.ok(row.secret_ciphertext);
  assert.equal(row.secret_ciphertext.includes(API_TOKEN), false);
  assert.deepEqual(decryptSecret(row.secret_ciphertext), { accountId: ACCOUNT_ID, apiToken: API_TOKEN });
  const history = listVerificationLogs(1)[0];
  assert.equal(history.status, 'verified');
});

test('independently reads back DNS writes and uses Cloudflare Pages multipart deployments', async () => {
  const created = await request('/api/cloudflare/zones/zone123/dns', {
    method: 'POST',
    body: { type: 'A', name: 'www', content: '192.0.2.4', proxied: true },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.verificationStatus, 'verified');
  assert.equal(created.body.record.name, 'www.example.com');

  const deployment = await request('/api/cloudflare/pages/test-project/deployments', {
    method: 'POST',
    body: { branch: 'staging' },
  });
  assert.equal(deployment.status, 202);
  assert.equal(deployment.body.deployment.id, 'deployment123');
  assert.ok(listVerificationLogs(5).some((entry) => entry.operation === 'dns_create' && entry.status === 'verified'));
});

test('does not mark a local-only site check as fully verified', async () => {
  const pendingExternal = await request('/api/verify/site', {
    method: 'POST',
    body: { url: 'https://example.com', localStatus: 'verified', contentHash: 'abc' },
  });
  assert.equal(pendingExternal.status, 200);
  assert.equal(pendingExternal.body.status, 'partially_verified');
  const failedLocal = await request('/api/verify/site', {
    method: 'POST',
    body: { url: 'https://example.com', localStatus: 'verification_failed' },
  });
  assert.equal(failedLocal.body.status, 'verification_failed');
});

test('uses the official MCP Streamable HTTP SDK for initialize, tools, resources, and cross-check', async () => {
  global.fetch = originalFetch;
  mcpServerInstance = new McpServer({ name: 'local-verifier', version: '1.0.0' });
  let verifierStatus = 'verified';
  let verifierCalls = 0;
  mcpServerInstance.registerTool('verify_site', {
    description: 'Verifies a source site',
    inputSchema: { url: z.string() },
    outputSchema: { status: z.enum(['verified', 'invalid']), reason: z.string() },
  }, async () => {
    verifierCalls += 1;
    return {
    content: [{ type: 'text', text: 'Site identity independently confirmed.' }],
    structuredContent: { status: verifierStatus, reason: 'Remote verifier returned a structured result.' },
    };
  });
  mcpServerInstance.registerResource('proof', 'https://example.com/proof', { mimeType: 'text/plain' }, async () => ({
    contents: [{ uri: 'https://example.com/proof', text: 'proof metadata' }],
  }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID() });
  await mcpServerInstance.connect(transport);
  let rejectFirstMcpRequest = true;
  let lastMcpAuthorizationMatched = false;
  const mcpAuthObservations = [];
  const mcpAuthToken = 'mcp-secret-not-returned';
  mcpHttpServer = http.createServer(async (req, res) => {
    lastMcpAuthorizationMatched = req.headers.authorization === `Bearer ${mcpAuthToken}`;
    mcpAuthObservations.push({ method: req.method, matched: lastMcpAuthorizationMatched });
    if (!lastMcpAuthorizationMatched || rejectFirstMcpRequest) {
      rejectFirstMcpRequest = false;
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer' });
      res.end(JSON.stringify({ error: 'A valid bearer token is required.' }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    await transport.handleRequest(req, res, body);
  });
  await new Promise((resolve) => mcpHttpServer.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${mcpHttpServer.address().port}/mcp`;
  const failed = await request('/api/mcp/servers', {
    method: 'POST',
    body: { id: 'local-test-verifier', name: 'Local test verifier', transport: 'streamable-http', endpoint, authToken: mcpAuthToken },
  });
  assert.equal(failed.status, 400);
  assert.equal(lastMcpAuthorizationMatched, true);
  const failedRow = database.prepare('SELECT secret_ciphertext FROM mcp_servers WHERE id = ?').get('local-test-verifier');
  assert.ok(failedRow.secret_ciphertext);
  assert.equal(failedRow.secret_ciphertext.includes(mcpAuthToken), false);
  assert.deepEqual(decryptSecret(failedRow.secret_ciphertext), { authToken: mcpAuthToken });

  const connected = await request('/api/mcp/servers/local-test-verifier/test', { method: 'POST' });
  assert.equal(connected.status, 200, JSON.stringify({ response: connected.body, observations: mcpAuthObservations }));
  assert.equal(lastMcpAuthorizationMatched, true);
  assert.ok(mcpAuthObservations.length >= 2);
  assert.ok(mcpAuthObservations.every((observation) => observation.matched));
  const connectedServer = connected.body.server;
  assert.equal(connectedServer.status, 'connected');
  assert.equal(connectedServer.trustVerify, false);
  assert.equal(connectedServer.tools[0].name, 'verify_site');
  assert.equal(connectedServer.resources[0].uri, 'https://example.com/proof');
  assert.equal(JSON.stringify(connected.body).includes(mcpAuthToken), false);
  const mcpRow = database.prepare('SELECT secret_ciphertext FROM mcp_servers WHERE id = ?').get(connectedServer.id);
  assert.ok(mcpRow.secret_ciphertext);
  assert.equal(mcpRow.secret_ciphertext.includes(mcpAuthToken), false);
  assert.deepEqual(decryptSecret(mcpRow.secret_ciphertext), { authToken: mcpAuthToken });

  const untrustedCrossCheck = await request('/api/verify/site', {
    method: 'POST',
    body: { url: 'https://example.com', localStatus: 'verified', contentHash: 'abc' },
  });
  assert.equal(untrustedCrossCheck.body.status, 'partially_verified');
  assert.equal(verifierCalls, 0);

  const consent = await request(`/api/mcp/servers/${connectedServer.id}/trust`, {
    method: 'POST',
    body: { trustVerify: true },
  });
  assert.equal(consent.body.server.trustVerify, true);
  const crossCheck = await request('/api/verify/site', {
    method: 'POST',
    body: { url: 'https://example.com', localStatus: 'verified', contentHash: 'abc' },
  });
  assert.equal(crossCheck.body.status, 'verified');
  assert.equal(crossCheck.body.mcpResults[0].status, 'verified');
  assert.equal(verifierCalls, 1);
  verifierStatus = 'invalid';
  const rejectedCrossCheck = await request('/api/verify/site', {
    method: 'POST',
    body: { url: 'https://example.com', localStatus: 'verified', contentHash: 'abc' },
  });
  assert.equal(rejectedCrossCheck.body.status, 'verification_failed');
});

test('rejects invalid Cloudflare ids and unsafe MCP endpoints', async () => {
  const invalid = await request('/api/cloudflare/connect', {
    method: 'POST',
    body: { accountId: 'not-an-account', apiToken: API_TOKEN },
  });
  assert.equal(invalid.status, 400);
  await assert.rejects(validateMcpEndpoint('https://192.168.1.10/private'), /literal IP addresses/);
  await assert.rejects(validateMcpEndpoint('http://example.com/mcp'), /HTTPS/);
  await assert.rejects(validateMcpEndpoint('https://user:pass@example.com/mcp'), /embedded credentials/);
  await assert.rejects(validateMcpEndpoint('https://example.com/mcp?token=secret'), /query parameters/);
  assert.deepEqual(decryptSecret(encryptSecret({ token: 'secret' })), { token: 'secret' });
});

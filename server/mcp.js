'use strict';

const { randomUUID } = require('node:crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { assertPublicMcpHost, decryptSecret, encryptSecret, validateMcpEndpoint } = require('./security');
const { database, listMcpServers, logVerification } = require('./store');

const liveClients = new Map();

function redactError(error, secret = '') {
  let message = String(error && error.message ? error.message : error).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  if (secret) message = message.split(secret).join('[redacted]');
  return message.slice(0, 500);
}

async function protectedFetch(input, init) {
  const requestUrl = new URL(input instanceof Request ? input.url : String(input));
  await assertPublicMcpHost(requestUrl.hostname);
  return fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
}

async function connectMcpServer(input) {
  const id = input.id || randomUUID();
  const name = String(input.name || '').trim();
  if (!name || name.length > 80) throw new Error('Server name must be between 1 and 80 characters.');
  const endpoint = await validateMcpEndpoint(input.endpoint);
  if (input.transport !== 'streamable-http') throw new Error('Only the supported Streamable HTTP transport is available.');
  const authToken = String(input.authToken || '');
  if (authToken.length > 4096) throw new Error('MCP authentication token is too long.');
  if (/[\r\n\0]/.test(authToken)) throw new Error('MCP authentication token contains invalid characters.');
  const trustVerify = input.trustVerify === true;

  await disconnectMcpServer(id, false);
  const client = new Client({ name: 'cleanpage', version: '1.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: authToken ? { headers: { Authorization: `Bearer ${authToken}` } } : undefined,
    fetch: protectedFetch,
  });
  let secretCiphertext = null;
  try {
    secretCiphertext = authToken ? encryptSecret({ authToken }) : null;
    await client.connect(transport);
    const capabilities = client.getServerCapabilities();
    const [tools, resources] = await Promise.all([
      capabilities && capabilities.tools ? client.listTools() : Promise.resolve({ tools: [] }),
      capabilities && capabilities.resources ? client.listResources() : Promise.resolve({ resources: [] }),
    ]);
    const safeTools = (tools.tools || []).map(({ name: toolName, description }) => ({
      name: toolName,
      description: String(description || '').slice(0, 300),
    }));
    const safeResources = (resources.resources || []).map(({ uri, name: resourceName, mimeType }) => ({
      uri,
      name: resourceName,
      mimeType,
    }));
    const checkedAt = new Date().toISOString();
    database.prepare(`
      INSERT INTO mcp_servers (id, name, endpoint, transport, status, tools_json, resources_json,
        error, secret_ciphertext, trusted_verify, last_checked_at, updated_at)
      VALUES (?, ?, ?, ?, 'connected', ?, ?, NULL, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, endpoint=excluded.endpoint,
        transport=excluded.transport, status='connected', tools_json=excluded.tools_json,
        resources_json=excluded.resources_json, error=NULL, secret_ciphertext=excluded.secret_ciphertext,
        trusted_verify=excluded.trusted_verify,
        last_checked_at=excluded.last_checked_at, updated_at=excluded.updated_at
    `).run(id, name, endpoint, input.transport, JSON.stringify(safeTools), JSON.stringify(safeResources),
      secretCiphertext, Number(trustVerify), checkedAt, checkedAt);
    liveClients.set(id, client);
    logVerification({
      provider: 'mcp',
      operation: 'connect',
      status: 'verified',
      message: `MCP handshake succeeded; discovered ${safeTools.length} tools and ${safeResources.length} resources.`,
      details: { id, toolCount: safeTools.length, resourceCount: safeResources.length },
    });
    return listMcpServers().find((server) => server.id === id);
  } catch (error) {
    await client.close().catch(() => {});
    const checkedAt = new Date().toISOString();
    const safeError = redactError(error, authToken);
    database.prepare(`
      INSERT INTO mcp_servers (id, name, endpoint, transport, status, error, secret_ciphertext, last_checked_at, updated_at)
      VALUES (?, ?, ?, ?, 'failed', ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, endpoint=excluded.endpoint,
        transport=excluded.transport, status='failed', tools_json='[]', resources_json='[]', error=excluded.error,
        secret_ciphertext=excluded.secret_ciphertext, last_checked_at=excluded.last_checked_at, updated_at=excluded.updated_at
    `).run(id, name, endpoint, input.transport, safeError, secretCiphertext, checkedAt, checkedAt);
    logVerification({ provider: 'mcp', operation: 'connect', status: 'verification_failed', message: safeError, details: { id } });
    throw new Error(`MCP connection failed: ${safeError}`);
  }
}

async function disconnectMcpServer(id, remove = true) {
  const client = liveClients.get(id);
  if (client) {
    liveClients.delete(id);
    await client.close();
  }
  if (remove) {
    database.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
    logVerification({ provider: 'mcp', operation: 'disconnect', status: 'pending', message: 'MCP server disconnected and configuration removed.', details: { id } });
  } else {
    database.prepare("UPDATE mcp_servers SET status = 'disconnected', tools_json = '[]', resources_json = '[]' WHERE id = ?").run(id);
  }
}

async function verifyWithMcp(id, payload) {
  const client = liveClients.get(id);
  if (!client) throw new Error('MCP server is not connected. Reconnect and test it first.');
  const server = listMcpServers().find((entry) => entry.id === id);
  if (!server || !server.trustVerify) {
    return { status: 'partially_verified', reason: 'This MCP server has not been explicitly trusted to run its verify_site tool.' };
  }
  if (!server.tools.some((tool) => tool.name === 'verify_site')) {
    return { status: 'partially_verified', reason: 'Connected MCP server does not expose a verify_site tool.' };
  }
  const result = await client.callTool({ name: 'verify_site', arguments: payload });
  if (result.isError) throw new Error('MCP verify_site tool reported an error.');
  const structured = result.structuredContent;
  if (!structured || !['verified', 'invalid'].includes(structured.status)) {
    return { status: 'partially_verified', reason: 'MCP tool returned no explicit supported verification status.' };
  }
  return {
    status: structured.status === 'verified' ? 'verified' : 'verification_failed',
    reason: String(structured.reason || 'MCP verifier returned an explicit status.').slice(0, 500),
  };
}

module.exports = { connectMcpServer, disconnectMcpServer, liveClients, verifyWithMcp };

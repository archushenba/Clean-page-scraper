'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const databasePath = process.env.CLEANPAGE_DB_PATH
  ? path.resolve(__dirname, '..', process.env.CLEANPAGE_DB_PATH)
  : path.join(__dirname, '..', 'data', 'cleanpage.sqlite');
fs.mkdirSync(path.dirname(databasePath), { recursive: true });
const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS connections (
    provider TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    secret_ciphertext TEXT,
    last_checked_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    transport TEXT NOT NULL,
    status TEXT NOT NULL,
    tools_json TEXT NOT NULL DEFAULT '[]',
    resources_json TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    secret_ciphertext TEXT,
    trusted_verify INTEGER NOT NULL DEFAULT 0,
    last_checked_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS verification_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    operation TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS verification_logs_created ON verification_logs(created_at DESC);
`);
const mcpColumns = database.prepare('PRAGMA table_info(mcp_servers)').all().map((column) => column.name);
if (!mcpColumns.includes('trusted_verify')) {
  database.exec('ALTER TABLE mcp_servers ADD COLUMN trusted_verify INTEGER NOT NULL DEFAULT 0');
}

function getConnection(provider) {
  const row = database.prepare('SELECT * FROM connections WHERE provider = ?').get(provider);
  return row ? { ...row, details: JSON.parse(row.details_json) } : null;
}

function saveConnection({ provider, status, details = {}, secretCiphertext = null, lastCheckedAt = null }) {
  const now = new Date().toISOString();
  database.prepare(`
    INSERT INTO connections (provider, status, details_json, secret_ciphertext, last_checked_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET status=excluded.status, details_json=excluded.details_json,
      secret_ciphertext=excluded.secret_ciphertext, last_checked_at=excluded.last_checked_at,
      updated_at=excluded.updated_at
  `).run(provider, status, JSON.stringify(details), secretCiphertext, lastCheckedAt, now);
}

function logVerification({ provider, operation, status, message, details = {} }) {
  const result = database.prepare(`
    INSERT INTO verification_logs (provider, operation, status, message, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(provider, operation, status, message, JSON.stringify(details), new Date().toISOString());
  return Number(result.lastInsertRowid);
}

function listVerificationLogs(limit = 100) {
  return database.prepare(`
    SELECT id, provider, operation, status, message, details_json, created_at
    FROM verification_logs ORDER BY id DESC LIMIT ?
  `).all(limit).map((row) => ({ ...row, details: JSON.parse(row.details_json) }));
}

function getLatestVerificationLog() {
  const row = database.prepare(`
    SELECT id, provider, operation, status, message, details_json, created_at
    FROM verification_logs
    WHERE status IN ('verified', 'partially_verified', 'verification_failed')
    ORDER BY id DESC LIMIT 1
  `).get();
  return row ? { ...row, details: JSON.parse(row.details_json) } : null;
}

function listMcpServers() {
  return database.prepare('SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE').all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      endpoint: row.endpoint,
      transport: row.transport,
      status: row.status,
      tools: JSON.parse(row.tools_json),
      resources: JSON.parse(row.resources_json),
      error: row.error,
      trustVerify: Boolean(row.trusted_verify),
      lastCheckedAt: row.last_checked_at,
    }));
}

module.exports = {
  database,
  getConnection,
  getLatestVerificationLog,
  listMcpServers,
  listVerificationLogs,
  logVerification,
  saveConnection,
};

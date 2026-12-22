'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENV_FILE, PROJECT_ROOT, getConfiguration, loadEnvironment } = require('../server/config');
const { assertAdminTokenConfigured, getEncryptionKey } = require('../server/security');

test('.env values load from the selected file without exposing them', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanpage-env-test-'));
  const envFile = path.join(tempDir, '.env');
  const target = {};
  fs.writeFileSync(envFile, 'CLEANPAGE_TEST_SETTING=loaded\n');

  try {
    const parsed = loadEnvironment(envFile, target);
    assert.equal(target.CLEANPAGE_TEST_SETTING, 'loaded');
    assert.equal(parsed.CLEANPAGE_TEST_SETTING, 'loaded');
    assert.equal(path.isAbsolute(ENV_FILE), true);
    assert.equal(path.dirname(ENV_FILE), PROJECT_ROOT);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('admin token validation rejects missing and short tokens', () => {
  assert.throws(() => assertAdminTokenConfigured(''), /at least 32 characters/);
  assert.throws(() => assertAdminTokenConfigured('too-short'), /at least 32 characters/);
  assert.throws(() => getConfiguration({}), /at least 32 characters/);
  assert.throws(() => getConfiguration({
    CLEANPAGE_ADMIN_TOKEN: 'a'.repeat(32),
  }), /base64-encoded 32-byte key/);
});

test('secret key validation rejects missing and invalid Base64 keys', () => {
  assert.throws(() => getEncryptionKey(''), /base64-encoded 32-byte key/);
  assert.throws(() => getEncryptionKey('not-base64'), /base64-encoded 32-byte key/);
  assert.throws(() => getEncryptionKey(`${'A'.repeat(43)}!`), /base64-encoded 32-byte key/);
});

test('valid admin token and Base64 32-byte key are accepted', () => {
  const secretKey = crypto.randomBytes(32).toString('base64');
  assert.doesNotThrow(() => assertAdminTokenConfigured('a'.repeat(32)));
  assert.equal(getEncryptionKey(secretKey).length, 32);
  assert.deepEqual(
    getConfiguration({
      CLEANPAGE_ADMIN_TOKEN: 'a'.repeat(32),
      CLEANPAGE_SECRET_KEY: secretKey,
    }),
    {
      port: 8787,
      databasePath: path.join(PROJECT_ROOT, 'data', 'cleanpage.sqlite'),
    },
  );
  assert.deepEqual(
    getConfiguration({
      CLEANPAGE_ADMIN_TOKEN: 'a'.repeat(32),
      CLEANPAGE_SECRET_KEY: secretKey,
      CLEANPAGE_DB_PATH: path.join('temporary', 'cleanpage.sqlite'),
      PORT: '8899',
    }),
    {
      port: 8899,
      databasePath: path.join(PROJECT_ROOT, 'temporary', 'cleanpage.sqlite'),
    },
  );
});

test('companion starts from the project root using an isolated database', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanpage-start-test-'));
  const port = await new Promise((resolve, reject) => {
    const probe = require('node:net').createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port: availablePort } = probe.address();
      probe.close((error) => error ? reject(error) : resolve(availablePort));
    });
  });
  const child = spawn(process.execPath, [path.join(PROJECT_ROOT, 'server', 'index.js')], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      CLEANPAGE_ADMIN_TOKEN: 'startup-test-token-with-at-least-32-characters',
      CLEANPAGE_SECRET_KEY: Buffer.alloc(32, 9).toString('base64'),
      CLEANPAGE_DB_PATH: path.join(tempDir, 'startup.sqlite'),
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error('Companion startup timed out.')), 10000);
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        output += chunk;
        if (output.includes(`CleanPage companion listening at http://127.0.0.1:${port}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      child.stderr.setEncoding('utf8').on('data', (chunk) => {
        output += chunk;
      });
      child.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Companion exited before startup (code ${code}): ${output}`));
      });
    });
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

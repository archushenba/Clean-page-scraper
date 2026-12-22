'use strict';

const path = require('node:path');
const dotenv = require('dotenv');
const { assertAdminTokenConfigured, getEncryptionKey } = require('./security');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(PROJECT_ROOT, '.env');

function loadEnvironment(envFile = ENV_FILE, target = process.env) {
  const result = dotenv.config({ path: envFile, processEnv: target, quiet: true });
  if (result.error && result.error.code !== 'ENOENT') {
    throw new Error('Unable to load the project environment file.');
  }
  return result.parsed || {};
}

function getConfiguration(env = process.env) {
  assertAdminTokenConfigured(env.CLEANPAGE_ADMIN_TOKEN);
  getEncryptionKey(env.CLEANPAGE_SECRET_KEY);

  const port = env.PORT ? Number(env.PORT) : 8787;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const databasePath = env.CLEANPAGE_DB_PATH
    ? path.resolve(PROJECT_ROOT, env.CLEANPAGE_DB_PATH)
    : path.join(PROJECT_ROOT, 'data', 'cleanpage.sqlite');
  return { port, databasePath };
}

module.exports = { ENV_FILE, PROJECT_ROOT, getConfiguration, loadEnvironment };

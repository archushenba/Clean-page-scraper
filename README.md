# CleanPage — Clean Content Extraction & Verified Integrations

CleanPage remains a zero-dependency Manifest V3 extension for Chrome and Edge that extracts readable page content and preserves SEO metadata. An optional localhost companion service adds secure Cloudflare integration, official MCP Streamable HTTP support, connection status, and timestamped verification logs.

## Existing scraper features

- Deterministic URL scraping with live-DOM fallback for single-page apps and logged-in pages.
- Preserves original title, meta, OpenGraph/Twitter fields, JSON-LD, and headings for SEO workflows.
- Reader, Markdown, plain text, JSON, and AI-prompt output; copy and download.
- SEO preservation checks and local canonical/content-fingerprint checks.
- Chrome and Edge builds, with a strict Manifest V3 extension-page CSP.

Site checks are **Partially Verified** when only local checks are available. CleanPage shows **Verified** only when local checks pass and all connected MCP `verify_site` tools return an explicit supported success status. A Cloudflare DNS write is independently read back before being marked **Verified**. Verification status, details, and timestamps are recorded by the companion.

## Requirements

- Node.js 22.13 or newer (the companion uses the built-in `node:sqlite` module).
- Chrome or Edge with extension developer mode enabled.

## Install and run the companion service

From the project directory:

```powershell
npm install
$adminToken = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$encryptionKey = node -p "require('node:crypto').randomBytes(32).toString('base64')"
Write-Output "Store this API token securely: $adminToken"
Write-Output "Store this encryption key securely: $encryptionKey"
$env:CLEANPAGE_ADMIN_TOKEN = $adminToken
$env:CLEANPAGE_SECRET_KEY = $encryptionKey
npm start
```

The API listens on `http://127.0.0.1:8787` only. This companion does not support remote hosting or remote API endpoints. Keep both generated values private and set the same values again when restarting the service. Losing `CLEANPAGE_SECRET_KEY` makes previously encrypted integration credentials unreadable. The SQLite database is created at `data/cleanpage.sqlite`.

The companion also loads an optional `.env` file from the project root before validating configuration. Environment variables already set by the shell take precedence, and relative `CLEANPAGE_DB_PATH` values resolve from the project root.

Generate these values **once** for a new database and retain them in a password manager. On later starts, set the environment variables to the saved values instead of generating new ones. In particular, rotating the encryption key without re-encrypting the database will make saved Cloudflare/MCP credentials unreadable.

Optional environment variables:

| Variable | Purpose |
| --- | --- |
| `CLEANPAGE_ADMIN_TOKEN` | Required high-entropy bearer token for companion API authorization (32+ characters). |
| `CLEANPAGE_SECRET_KEY` | Required base64-encoded 32-byte AES-256-GCM key for integration credentials. |
| `CLEANPAGE_DB_PATH` | Optional SQLite database path; defaults to `data/cleanpage.sqlite`. |
| `PORT` | Optional localhost port; defaults to `8787`. |

Open the extension's **⋮ → API Configuration** page. Enter the companion URL and the exact `CLEANPAGE_ADMIN_TOKEN` value printed by the command, then choose **Save & test API**. The access token is held in browser extension-session memory and is cleared when the browser closes or the extension reloads; it is not written to extension local storage. The companion is deliberately local-only and bound to loopback.

## Connect Cloudflare (priority integration)

1. In Cloudflare, create an API token scoped to the intended account and zones. Start from the [Cloudflare API token guide](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/).
2. Provide `Account Settings Read` (or an equivalent scope accepted by the account details endpoint) and only the service permissions you need. DNS reads and changes require the appropriate zone DNS permissions; Workers and Pages require their respective account permissions.
3. In **⋮ → Cloudflare**, enter the 32-character Account ID and token, then select **Connect & verify**.
4. CleanPage checks the token with Cloudflare's [Verify Token API](https://developers.cloudflare.com/api/user/tokens/methods/verify/), confirms access to the account, and runs non-destructive read probes. The UI shows which read capabilities actually succeeded. Write permissions are never inferred; Cloudflare errors are shown if an operation is not permitted.

The token is sent to the local companion, encrypted in SQLite with AES-256-GCM, and never stored in extension storage or returned by the API. Disconnect removes it. Cloudflare API responses provide token validity, not a complete list of granted policies; the displayed permission checks are capabilities observed from actual API calls.

Supported Cloudflare actions:

- Account connection, health test, reconnect by re-entering credentials, and disconnect.
- List accessible zones and their DNS records; create A, AAAA, CNAME, and TXT records when authorized. Writes require a successful independent read-back.
- List Worker scripts using Cloudflare's [Worker Scripts list API](https://developers.cloudflare.com/api/workers/legacy/scripts/methods/list/) (Cloudflare marks this endpoint deprecated).
- List Pages projects, view deployments, and trigger a Git-branch deployment for an authorized project using Cloudflare's [Pages deployment API](https://developers.cloudflare.com/api/pages/deployments/methods/create/). Deployment status is polled after a deployment starts.

This version does not upload/deploy Worker bundles, delete DNS records, or support Cloudflare account switching without disconnecting and reconnecting.

## Connect MCP servers

In **⋮ → MCP Servers**, add a name, endpoint, transport, and optional bearer token. The companion uses the official [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and supports **Streamable HTTP** only. Remote servers must use HTTPS; HTTP is allowed only for localhost. Endpoints containing credentials, private IP destinations, or DNS names resolving to private addresses are rejected. Redirects are disabled.

Connection tests perform the MCP initialization handshake and list supported tools and resources. CleanPage does not read arbitrary resources or execute arbitrary tools. Cross-verification calls only an explicitly advertised `verify_site` tool after the user enables that server's trust checkbox, and accepts only a structured `verified` or `invalid` status; a local check and every connected server must agree before the final status is **Verified**. MCP bearer credentials are encrypted by the companion and are never returned in API responses.

The current integration does not implement MCP OAuth, legacy SSE, or launching local stdio processes. Trust server operators; a verifier's response is independent evidence, not a guarantee of truth.

## Integrations dashboard and settings

Open the extension's **⋮** menu for Dashboard, Settings, Connections, MCP Servers, Verification History, Cloudflare, API Configuration, Security, and Help. The settings view is responsive and keyboard accessible. Dashboard counts and history are loaded from the companion's actual SQLite/API state.

Cloudflare and MCP Servers are functional integrations. GitHub, Google, Microsoft, Supabase, Firebase, Vercel, Netlify, AWS, and Custom API appear as **not configured**: authentication and live connection tests for those providers are not implemented. They cannot be marked Connected.

## Build Chrome and Edge packages

```sh
node scripts/build-browsers.js
```

Generates `dist/chrome/`, `dist/edge/`, and ZIP packages. The companion service and its secrets are not included in extension packages.

## Install the extension locally

### Chrome
1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked** and choose `dist/chrome` (or the project root).

### Edge
1. Open `edge://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked** and choose `dist/edge` (or the project root).

## Tests

```sh
npm test
npm run test:extension
node scripts/build-browsers.js
```

The companion tests exercise authenticated API behavior, encrypted credential storage, mocked Cloudflare API responses, DNS read-back verification, Pages multipart requests, and a local MCP Streamable HTTP server using the official SDK. They do not authenticate against a real Cloudflare account; real credentials and permissions are required for that manual integration test.

# CleanPage Cloudflare MCP Worker

An isolated, stateless Streamable HTTP MCP server for CleanPage. It is separate from the existing Node.js companion and uses Cloudflare's Agents SDK `createMcpHandler` with the MCP SDK v2 server package.

## Architecture

- `src/index.js` is an ES module Worker; `/mcp` is handled by the Agents SDK MCP handler and `/health` is a public JSON health check.
- Every MCP request requires a bearer token held as a Cloudflare Worker secret. The existing CleanPage companion stores the token it uses to connect encrypted in its local SQLite database.
- The Worker exposes `verify_site`, `check_domain`, `check_canonical`, `check_content`, and `health`.
- MCP requests are stateless. The Worker does not persist page content, fetch submitted URLs, or expose MCP resources.
- The existing extension already supports Streamable HTTP, connect/disconnect, connection status, tool/resource discovery, and an explicit `verify_site` trust checkbox. Connect this Worker from **Settings → MCP Servers**; no extension code changes are needed.

Verification is evidence comparison, not a remote-site authenticity guarantee. The Worker compares submitted values with explicitly supplied references and never fetches a website. Domain and canonical values extracted by the extension alone are not enough for `verify_site` to return `verified`; missing expected canonical/reference evidence results in `partially_verified`. A mismatch between supplied evidence and an explicit reference is `invalid`. Callers are responsible for establishing the provenance of any value they label trusted.

## Requirements and pinned packages

- Node.js 22.19 or newer (Wrangler 4.175.0 requires it).
- npm.
- Cloudflare account access only for setting remote secrets and deployment.

The Worker package pins `agents` 0.37.0, `@modelcontextprotocol/server` 2.4.0, `zod` 4.6.7, and Wrangler 4.175.0. These dependencies and their lockfile are isolated in this directory; the root companion's packages are unchanged. Agents SDK 0.37.0 declares MCP server 2.4.0 as its compatible peer version.

## Installation

From the project root:

```powershell
cd cloudflare-worker
npm install
```

For production, generate a unique random token and store it securely. Do not put it in `wrangler.jsonc`, source files, or extension storage:

```powershell
npx wrangler login
node -p "require('node:crypto').randomBytes(32).toString('base64url')"
npx wrangler secret put CLEANPAGE_BEARER_TOKEN
```

Paste the generated token into Wrangler's secure prompt and keep a copy in a password manager; the extension needs the same token when connecting. `wrangler login` is only needed to configure a remote secret or deploy; local tests and `wrangler dev` do not require Cloudflare account access. The local `.dev.vars` file is git-ignored; create it only for local development and remove it when finished:

```text
CLEANPAGE_BEARER_TOKEN=replace-with-a-local-test-token-of-32-or-more-characters
```

The rate-limit `namespace_id` in `wrangler.jsonc` must be unique across your Cloudflare account. Change it before deployment if it is already in use.

## Local tests and development

Run the Worker-runtime tests and a Wrangler bundle check:

```powershell
npm test
npm run check
```

Start the local Worker:

```powershell
npx wrangler dev
```

By default, Wrangler serves the Worker on `http://localhost:8787`. The local MCP URL is `http://localhost:8787/mcp`; health is `http://localhost:8787/health`. `/mcp` requires the token in `.dev.vars`.

The automated tests use Cloudflare's Vitest integration and the existing extension-compatible MCP SDK v1 client. They exercise initialization, tool discovery/calls, authentication, rate limiting, body limits, URL validation, and verification outcomes without contacting Cloudflare or external websites.

## Cloudflare deployment

Deployment is deliberately not automatic. After reviewing the chosen Worker name and unique rate-limit namespace, configure the production secret as described above, then deploy only when you explicitly approve:

```powershell
npx wrangler deploy
```

A successful local check does not mean that a Worker has been deployed.

After deployment, the endpoint is:

```text
https://cleanpage-mcp-server.<your-workers-subdomain>.workers.dev/mcp
```

The health endpoint is the same origin plus `/health`. The Worker name is constrained to its configured name in `src/index.js`; if you rename it, update the allowed-host check there as well. A custom hostname can be enabled by setting the non-secret `MCP_ALLOWED_HOSTNAME` Worker variable to that exact hostname and attaching that hostname to the Worker in Cloudflare.

## Connect the extension

1. Start the existing CleanPage companion locally and open the extension's **⋮ → MCP Servers** settings.
2. Enter a recognizable name, the deployed `https://...workers.dev/mcp` URL (or local URL for development), and the same bearer token configured as `CLEANPAGE_BEARER_TOKEN`.
3. Keep **Allow this server to run verify_site** unchecked until you have reviewed and explicitly trust this Worker; then use the checkbox if you want it included in cross-verification.
4. Use **Connect & test** to check MCP initialization and inspect the discovered tools. The extension stores the token only in the companion's encrypted database, not in extension local storage.
5. In a page verification, the extension sends its extracted URL/domain/canonical/metadata/fingerprint. Since it does not supply a trusted expected canonical or content reference by default, the Worker correctly returns `partially_verified` rather than claiming independent verification.

The Worker has no resources to list; the companion will show an empty resources list. Disconnecting or deleting the server is handled by the existing MCP settings UI.

## Tool behavior

- `verify_site`: combines domain/canonical checks and optional expected metadata/content comparisons. Returns `verified` only when the submitted domain and canonical both match the supplied expected evidence; a contradiction returns `invalid`; missing references return `partially_verified`.
- `check_domain`: checks that the HTTPS URL hostname is the supplied domain or one of its subdomains.
- `check_canonical`: checks the canonical host against the domain and, when provided, compares it with `expectedCanonicalUrl`.
- `check_content`: compares normalized supplied content to `trustedContent`, or compares supplied and trusted fingerprints. Exact matches are marked as duplicates; differences are `invalid`.
- `health`: returns service availability, version, and timestamp. This is a health signal only and is not site verification evidence.

All verification tool results include a reason, evidence, warnings, and timestamp.

## Security considerations

- HTTPS-only public URLs; local names, IP-literal hosts, credentials, and non-public suffixes are rejected. The Worker never makes outbound requests, preventing URL inputs from becoming SSRF targets or DNS-rebinding fetches.
- Bearer auth is checked before MCP handling, compared using fixed-length SHA-256 digests, and never logged or returned.
- Cloudflare Rate Limiting binding is configured at 120 requests per minute per connecting IP. Cloudflare documents these limits as approximate and per-location; use stricter edge controls if a hard global ceiling is required.
- MCP POST bodies are streamed and capped at 64 KB; tool content and metadata inputs also have individual size limits.
- Host and Origin checks are enabled by the Agents SDK handler; CORS headers are disabled because the CleanPage companion connects server-to-server.
- `/health` intentionally requires no bearer token. It returns no secrets or account data.

## Troubleshooting

- **401 from `/mcp`**: ensure the extension token exactly matches the Worker secret or local `.dev.vars` value.
- **503 from `/mcp`**: configure `CLEANPAGE_BEARER_TOKEN` and verify the `RATE_LIMITER` binding in `wrangler.jsonc`.
- **403 Host is not allowed**: use the configured `cleanpage-mcp-server.<account>.workers.dev` hostname, or set `MCP_ALLOWED_HOSTNAME` to the exact custom hostname.
- **Connection test succeeds but verification is partial**: supply a trusted expected canonical URL or reference metadata/content. A health response or successful MCP handshake is not site verification.
- **Local request fails**: use `http://localhost:8787/mcp` while `wrangler dev` is running and confirm `.dev.vars` exists locally. The deployed endpoint must use HTTPS.

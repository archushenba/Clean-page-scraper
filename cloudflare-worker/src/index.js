import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const VERSION = "1.0.0";
const WORKER_NAME = "cleanpage-mcp-server";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CONTENT_LENGTH = 20_000;
const reportStatus = z.enum(["verified", "invalid", "partially_verified"]);

const evidenceSchema = z.object({
  check: z.string(),
  status: reportStatus,
  detail: z.string(),
});

const reportSchema = z.object({
  status: reportStatus,
  summary: z.string(),
  reason: z.string(),
  evidence: z.array(evidenceSchema),
  warnings: z.array(z.string()),
  timestamp: z.string(),
  duplicate: z.boolean(),
});

const metadataSchema = z.object({
  title: z.string().max(500).optional(),
  description: z.string().max(2000).optional(),
  ogUrl: z.string().max(2048).optional(),
}).strict();

const siteInputSchema = z.object({
  websiteUrl: z.string().max(2048).optional(),
  url: z.string().max(2048).optional(),
  domain: z.string().max(253).optional(),
  canonicalUrl: z.string().max(2048).optional(),
  canonical: z.string().max(2048).optional(),
  expectedCanonicalUrl: z.string().max(2048).optional(),
  metadata: metadataSchema.optional(),
  expectedMetadata: metadataSchema.optional(),
  title: z.string().max(500).optional(),
  description: z.string().max(2000).optional(),
  ogUrl: z.string().max(2048).optional(),
  content: z.string().max(MAX_CONTENT_LENGTH).optional(),
  trustedContent: z.string().max(MAX_CONTENT_LENGTH).optional(),
  contentHash: z.string().max(256).optional(),
  expectedContentHash: z.string().max(256).optional(),
  trustedFingerprint: z.string().max(256).optional(),
}).strict();

const domainInputSchema = z.object({
  websiteUrl: z.string().max(2048).optional(),
  url: z.string().max(2048).optional(),
  domain: z.string().max(253).optional(),
}).strict();

const canonicalInputSchema = z.object({
  websiteUrl: z.string().max(2048).optional(),
  url: z.string().max(2048).optional(),
  domain: z.string().max(253).optional(),
  canonicalUrl: z.string().max(2048).optional(),
  canonical: z.string().max(2048).optional(),
  expectedCanonicalUrl: z.string().max(2048).optional(),
}).strict();

const contentInputSchema = z.object({
  content: z.string().max(MAX_CONTENT_LENGTH).optional(),
  trustedContent: z.string().max(MAX_CONTENT_LENGTH).optional(),
  contentFingerprint: z.string().max(256).optional(),
  trustedFingerprint: z.string().max(256).optional(),
}).strict();

function makeReport(status, reason, evidence = [], warnings = [], duplicate = false) {
  return {
    status,
    summary: reason,
    reason,
    evidence,
    warnings,
    timestamp: new Date().toISOString(),
    duplicate,
  };
}

function makeToolResult(report) {
  return {
    content: [{ type: "text", text: JSON.stringify(report) }],
    structuredContent: report,
  };
}

function normalizeHost(host) {
  return host.toLowerCase().replace(/\.$/, "");
}

function isPublicHostname(host) {
  const normalized = normalizeHost(host);
  if (!normalized || normalized.includes(":") || /^[0-9.]+$/.test(normalized)) return false;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".test")
  ) return false;
  const labels = normalized.split(".");
  return labels.length > 1 &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function parsePublicHttpsUrl(value, label) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    throw new Error(`${label} must be a valid public HTTPS URL.`);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid public HTTPS URL.`);
  }
  const hostname = normalizeHost(parsed.hostname);
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    !isPublicHostname(hostname)
  ) {
    throw new Error(`${label} must use HTTPS and a public hostname without credentials.`);
  }
  return parsed;
}

function normalizeDomain(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 253) {
    throw new Error("domain must be a public hostname.");
  }
  const hostname = normalizeHost(value.trim());
  if (!isPublicHostname(hostname)) throw new Error("domain must be a public hostname.");
  return hostname;
}

function hostnameMatchesDomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function comparableUrl(value, label) {
  const parsed = parsePublicHttpsUrl(value, label);
  parsed.hash = "";
  return parsed.toString();
}

function reportDomain(input) {
  const websiteUrl = input.websiteUrl || input.url;
  if (!websiteUrl || !input.domain) {
    return makeReport(
      "partially_verified",
      "A website URL and domain are both required to check domain consistency.",
      [{ check: "domain", status: "partially_verified", detail: "URL or domain evidence is missing." }],
      ["Provide both the current HTTPS URL and the expected domain."],
    );
  }
  const parsed = parsePublicHttpsUrl(websiteUrl, "websiteUrl");
  const domain = normalizeDomain(input.domain);
  const matches = hostnameMatchesDomain(normalizeHost(parsed.hostname), domain);
  return makeReport(
    matches ? "verified" : "invalid",
    matches
      ? "The submitted website hostname matches the supplied domain."
      : "The submitted website hostname contradicts the supplied domain.",
    [{
      check: "domain",
      status: matches ? "verified" : "invalid",
      detail: `Website hostname ${normalizeHost(parsed.hostname)} ${matches ? "matches" : "does not match"} ${domain}.`,
    }],
    ["This check compares caller-supplied values and does not fetch or attest the website."],
  );
}

function reportCanonical(input) {
  const websiteUrl = input.websiteUrl || input.url;
  const canonicalUrl = input.canonicalUrl || input.canonical;
  if (!websiteUrl || !canonicalUrl) {
    return makeReport(
      "partially_verified",
      "A website URL and extracted canonical URL are required to check canonical consistency.",
      [{ check: "canonical", status: "partially_verified", detail: "URL or canonical evidence is missing." }],
      ["Provide the current page URL and its extracted canonical URL."],
    );
  }

  const page = parsePublicHttpsUrl(websiteUrl, "websiteUrl");
  const canonical = parsePublicHttpsUrl(canonicalUrl, "canonicalUrl");
  const expectedDomain = input.domain ? normalizeDomain(input.domain) : null;
  const pageHost = normalizeHost(page.hostname);
  const canonicalHost = normalizeHost(canonical.hostname);
  const domain = expectedDomain || pageHost;
  if (expectedDomain && !hostnameMatchesDomain(pageHost, expectedDomain)) {
    return makeReport(
      "invalid",
      "The supplied domain contradicts the website URL.",
      [{ check: "domain", status: "invalid", detail: "The website hostname is outside the supplied domain." }],
    );
  }
  const canonicalMatchesDomain = hostnameMatchesDomain(canonicalHost, domain);
  if (expectedDomain && !canonicalMatchesDomain) {
    return makeReport(
      "invalid",
      "The canonical URL points outside the supplied website domain.",
      [{ check: "canonical-domain", status: "invalid", detail: "The canonical hostname is outside the supplied domain." }],
    );
  }
  if (!input.expectedCanonicalUrl) {
    return makeReport(
      "partially_verified",
      canonicalMatchesDomain
        ? "The canonical URL is within the available domain evidence, but no trusted expected canonical URL was supplied."
        : "The canonical URL domain cannot be established without an explicit domain or expected canonical reference.",
      [{
        check: "canonical-domain",
        status: canonicalMatchesDomain ? "verified" : "partially_verified",
        detail: canonicalMatchesDomain
          ? "The canonical hostname is within the available domain evidence."
          : "The canonical hostname differs and its relationship to the website domain is unknown.",
      }],
      ["Provide expectedCanonicalUrl to verify the canonical value against a reference."],
    );
  }

  const actual = comparableUrl(canonicalUrl, "canonicalUrl");
  const expected = comparableUrl(input.expectedCanonicalUrl, "expectedCanonicalUrl");
  const matches = actual === expected;
  return makeReport(
    matches ? "verified" : "invalid",
    matches
      ? "The extracted canonical URL matches the supplied expected canonical URL."
      : "The extracted canonical URL contradicts the supplied expected canonical URL.",
    [{
      check: "canonical",
      status: matches ? "verified" : "invalid",
      detail: matches ? "Canonical and expected URLs match." : "Canonical and expected URLs differ.",
    }],
    ["This check compares caller-supplied values and does not fetch or attest the website."],
  );
}

function normalizeContent(value) {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function reportContent(input) {
  const fingerprint = input.contentFingerprint;
  const trustedFingerprint = input.trustedFingerprint;
  const hasTextPair = typeof input.content === "string" &&
    typeof input.trustedContent === "string" &&
    normalizeContent(input.content).length > 0 &&
    normalizeContent(input.trustedContent).length > 0;
  const hasFingerprintPair = typeof fingerprint === "string" &&
    typeof trustedFingerprint === "string" &&
    fingerprint.trim().length > 0 &&
    trustedFingerprint.trim().length > 0;
  if (!hasTextPair && !hasFingerprintPair) {
    return makeReport(
      "partially_verified",
      "Content cannot be checked without both supplied content and an explicit trusted reference or fingerprint.",
      [{ check: "content", status: "partially_verified", detail: "A content/reference pair was not supplied." }],
      ["Provide content and trustedContent, or both contentFingerprint and trustedFingerprint."],
    );
  }

  const matches = hasTextPair
    ? normalizeContent(input.content) === normalizeContent(input.trustedContent)
    : fingerprint.trim().toLowerCase() === trustedFingerprint.trim().toLowerCase();
  return makeReport(
    matches ? "verified" : "invalid",
    matches
      ? "The supplied content matches the explicit trusted reference."
      : "The supplied content contradicts the explicit trusted reference.",
    [{
      check: "content",
      status: matches ? "verified" : "invalid",
      detail: matches
        ? "Content matches after Unicode normalization and whitespace normalization."
        : "Content differs from the supplied trusted reference.",
    }],
    ["Reference trust and provenance must be established by the caller; no content is fetched."],
    matches,
  );
}

function reportMetadata(input) {
  const expected = input.expectedMetadata || {};
  const actual = {
    ...(input.metadata || {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.ogUrl !== undefined ? { ogUrl: input.ogUrl } : {}),
  };
  const keys = Object.keys(expected);
  if (keys.length === 0) return null;

  const referenceKeys = keys.filter((key) => expected[key].trim().length > 0);
  if (referenceKeys.length === 0) {
    return makeReport(
      "partially_verified",
      "Expected metadata values are empty and cannot be used as reference evidence.",
      [{ check: "metadata", status: "partially_verified", detail: "No non-empty expected metadata value was supplied." }],
      ["Provide at least one non-empty expected metadata value."],
    );
  }
  const missing = referenceKeys.filter((key) => !actual[key] || actual[key].trim().length === 0);
  const mismatched = keys.filter((key) =>
    referenceKeys.includes(key) &&
    actual[key] !== undefined &&
    actual[key].trim().length > 0 &&
    actual[key].trim() !== expected[key].trim(),
  );
  if (mismatched.length) {
    return makeReport(
      "invalid",
      "One or more submitted metadata values contradict the supplied expected metadata.",
      mismatched.map((key) => ({
        check: `metadata.${key}`,
        status: "invalid",
        detail: `Submitted ${key} does not match the expected value.`,
      })),
    );
  }
  if (missing.length) {
    return makeReport(
      "partially_verified",
      "Some expected metadata fields are missing from the submitted page metadata.",
      missing.map((key) => ({
        check: `metadata.${key}`,
        status: "partially_verified",
        detail: `Submitted ${key} is missing.`,
      })),
      ["Supply all expected metadata fields and their extracted values."],
    );
  }
  return makeReport(
    "verified",
    "All supplied metadata values match the explicit expected metadata.",
    referenceKeys.map((key) => ({
      check: `metadata.${key}`,
      status: "verified",
      detail: `Submitted ${key} matches its expected value.`,
    })),
    ["This check compares caller-supplied values and does not fetch or attest the website."],
  );
}

function reportSite(input) {
  const domain = reportDomain(input);
  const canonical = reportCanonical({
    ...input,
    canonicalUrl: input.canonicalUrl || input.canonical,
  });
  const metadata = reportMetadata(input);
  const content = reportContent({
    content: input.content,
    trustedContent: input.trustedContent,
    contentFingerprint: input.contentHash,
    trustedFingerprint: input.expectedContentHash || input.trustedFingerprint,
  });
  const reports = [domain, canonical, ...(metadata ? [metadata] : []), content];
  const evidence = reports.flatMap((report) => report.evidence);
  const warnings = [
    ...reports.flatMap((report) => report.warnings),
    "No website is fetched. Results reflect only submitted evidence and explicitly supplied references.",
  ];
  const invalid = reports.some((report) => report.status === "invalid");
  if (invalid) {
    const failed = reports.find((report) => report.status === "invalid");
    return makeReport("invalid", failed.reason, evidence, warnings, content.duplicate);
  }

  const enoughSiteEvidence = domain.status === "verified" && canonical.status === "verified";
  if (!enoughSiteEvidence) {
    return makeReport(
      "partially_verified",
      "The available evidence is consistent so far, but domain and expected-canonical checks are incomplete.",
      evidence,
      warnings,
      content.duplicate,
    );
  }
  return makeReport(
    "verified",
    "The submitted domain and canonical URL match the supplied site evidence.",
    evidence,
    warnings,
    content.duplicate,
  );
}

function createMcpServer() {
  const server = new McpServer({ name: "cleanpage-cloudflare-mcp", version: VERSION });

  server.registerTool(
    "verify_site",
    {
      description: "Compare submitted page URL, domain, canonical, metadata, and optional content against explicit references.",
      inputSchema: siteInputSchema,
      outputSchema: reportSchema,
    },
    async (input) => makeToolResult(reportSite(input)),
  );
  server.registerTool(
    "check_domain",
    {
      description: "Check whether the submitted HTTPS website hostname matches the supplied domain.",
      inputSchema: domainInputSchema,
      outputSchema: reportSchema,
    },
    async (input) => makeToolResult(reportDomain(input)),
  );
  server.registerTool(
    "check_canonical",
    {
      description: "Check the extracted canonical URL against the website domain and an optional expected canonical reference.",
      inputSchema: canonicalInputSchema,
      outputSchema: reportSchema,
    },
    async (input) => makeToolResult(reportCanonical(input)),
  );
  server.registerTool(
    "check_content",
    {
      description: "Compare supplied content or fingerprints against an explicitly supplied trusted reference.",
      inputSchema: contentInputSchema,
      outputSchema: reportSchema,
    },
    async (input) => makeToolResult(reportContent(input)),
  );
  server.registerTool(
    "health",
    {
      description: "Return MCP service availability and version.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        available: z.boolean(),
        service: z.string(),
        version: z.string(),
        timestamp: z.string(),
      }),
    },
    async () => {
      const result = {
        available: true,
        service: "cleanpage-cloudflare-mcp",
        version: VERSION,
        timestamp: new Date().toISOString(),
      };
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      };
    },
  );
  return server;
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

function isAllowedHost(hostname, env) {
  const host = normalizeHost(hostname);
  if (host === "localhost" || host === "127.0.0.1") return true;
  if (
    new RegExp(`^${WORKER_NAME}\\.[a-z0-9-]+\\.workers\\.dev$`, "i").test(host)
  ) return true;
  return typeof env.MCP_ALLOWED_HOSTNAME === "string" &&
    normalizeHost(env.MCP_ALLOWED_HOSTNAME.trim()) === host &&
    isPublicHostname(host);
}

async function tokenMatches(supplied, expected) {
  const encoder = new TextEncoder();
  const [suppliedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const actual = new Uint8Array(suppliedHash);
  const reference = new Uint8Array(expectedHash);
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual[index] ^ reference[index];
  }
  return difference === 0;
}

async function readBoundedRequest(request) {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return null;
  }
  if (!request.body) return request;

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body,
  });
}

async function handleMcp(request, env, ctx, hostname) {
  const configuredToken = env.CLEANPAGE_BEARER_TOKEN;
  if (typeof configuredToken !== "string" || configuredToken.length < 32) {
    return jsonResponse(503, { error: "MCP bearer authentication is not configured." });
  }
  if (!env.RATE_LIMITER || typeof env.RATE_LIMITER.limit !== "function") {
    return jsonResponse(503, { error: "MCP rate limiting is not configured." });
  }
  const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
  const { success } = await env.RATE_LIMITER.limit({ key: clientIp.slice(0, 128) });
  if (!success) {
    return jsonResponse(429, { error: "Request rate limit exceeded." }, { "Retry-After": "60" });
  }

  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer ([^\s]+)$/i.exec(authorization);
  if (!match || !(await tokenMatches(match[1], configuredToken))) {
    return jsonResponse(401, { error: "A valid bearer token is required." }, {
      "WWW-Authenticate": "Bearer",
    });
  }

  let boundedRequest = request;
  if (request.method === "POST") {
    boundedRequest = await readBoundedRequest(request);
    if (!boundedRequest) {
      return jsonResponse(413, { error: "MCP request body exceeds the 64 KB limit." });
    }
  }

  const handler = createMcpHandler(createMcpServer, {
    route: "/mcp",
    legacy: "stateless",
    corsOptions: false,
    allowedHostnames: [hostname],
    allowedOriginHostnames: ["localhost", "127.0.0.1", hostname],
  });
  return handler(boundedRequest, env, ctx);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname, hostname } = new URL(request.url);
    if (!isAllowedHost(hostname, env)) {
      return jsonResponse(403, { error: "Host is not allowed." });
    }
    if (pathname === "/health" && request.method === "GET") {
      return jsonResponse(200, {
        available: true,
        service: "cleanpage-cloudflare-mcp",
        version: VERSION,
        timestamp: new Date().toISOString(),
      });
    }
    if (pathname !== "/mcp") return jsonResponse(404, { error: "Not found." });

    try {
      return await handleMcp(request, env, ctx, hostname);
    } catch {
      return jsonResponse(500, { error: "MCP request could not be completed." });
    }
  },
};

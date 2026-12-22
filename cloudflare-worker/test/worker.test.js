import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";

const TOKEN = "worker-test-token-with-at-least-32-characters";
const contexts = new Set();
const limiter = { limit: vi.fn(async () => ({ success: true })) };
const env = { CLEANPAGE_BEARER_TOKEN: TOKEN, RATE_LIMITER: limiter };

async function dispatch(path, options = {}, secret = TOKEN) {
  const url = new URL(path, "http://localhost");
  const headers = new Headers(options.headers);
  if (!headers.has("Host")) headers.set("Host", url.host);
  if (secret) headers.set("Authorization", `Bearer ${secret}`);
  const request = new Request(url, { ...options, headers });
  const context = createExecutionContext();
  contexts.add(context);
  return worker.fetch(request, env, context);
}

async function withMcpClient(callback) {
  const client = new Client({ name: "cleanpage-worker-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    fetch: (input, init) => dispatch(input, init),
  });
  try {
    await client.connect(transport);
    return await callback(client);
  } finally {
    await client.close();
  }
}

afterEach(async () => {
  for (const context of contexts) await waitOnExecutionContext(context);
  contexts.clear();
  limiter.limit.mockReset();
  limiter.limit.mockResolvedValue({ success: true });
});

describe("Cloudflare MCP Worker", () => {
  it("serves a public health endpoint with a version", async () => {
    const response = await dispatch("/health", {}, "");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      available: true,
      service: "cleanpage-cloudflare-mcp",
      version: "1.0.0",
    });
  });

  it("requires a valid bearer token and rejects oversized requests", async () => {
    const missing = await dispatch("/mcp", { method: "POST" }, "");
    expect(missing.status).toBe(401);
    const invalid = await dispatch("/mcp", { method: "POST" }, "incorrect-token");
    expect(invalid.status).toBe(401);

    const oversized = await dispatch("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "x".repeat(65 * 1024),
    });
    expect(oversized.status).toBe(413);
  });

  it("performs an MCP initialize handshake and lists the five supported tools", async () => {
    await withMcpClient(async (client) => {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "check_canonical",
        "check_content",
        "check_domain",
        "health",
        "verify_site",
      ]);
    });
  });

  it("checks domain consistency and returns invalid only for a contradiction", async () => {
    await withMcpClient(async (client) => {
      const matching = await client.callTool({
        name: "check_domain",
        arguments: { url: "https://www.example.com/page", domain: "example.com" },
      });
      expect(matching.structuredContent.status).toBe("verified");

      const mismatching = await client.callTool({
        name: "check_domain",
        arguments: { url: "https://other.example.net", domain: "example.com" },
      });
      expect(mismatching.structuredContent.status).toBe("invalid");
    });
  });

  it("checks canonical references and rejects unsafe or private URLs", async () => {
    await withMcpClient(async (client) => {
      const matching = await client.callTool({
        name: "check_canonical",
        arguments: {
          url: "https://example.com/page",
          domain: "example.com",
          canonicalUrl: "https://example.com/page",
          expectedCanonicalUrl: "https://example.com/page",
        },
      });
      expect(matching.structuredContent.status).toBe("verified");

      const mismatch = await client.callTool({
        name: "check_canonical",
        arguments: {
          url: "https://example.com/page",
          domain: "example.com",
          canonicalUrl: "https://other.example.net/page",
          expectedCanonicalUrl: "https://example.com/page",
        },
      });
      expect(mismatch.structuredContent.status).toBe("invalid");

      const unknownDomain = await client.callTool({
        name: "check_canonical",
        arguments: {
          url: "https://www.example.com/page",
          canonicalUrl: "https://example.com/page",
        },
      });
      expect(unknownDomain.structuredContent.status).toBe("partially_verified");

      const unsafe = await client.callTool({
        name: "check_domain",
        arguments: { url: "http://127.0.0.1/admin", domain: "example.com" },
      });
      expect(unsafe.isError).toBe(true);

      const privateIp = await client.callTool({
        name: "check_domain",
        arguments: { url: "https://127.0.0.1/admin", domain: "example.com" },
      });
      expect(privateIp.isError).toBe(true);

      const invalidUrl = await client.callTool({
        name: "check_domain",
        arguments: { url: "not a URL", domain: "example.com" },
      });
      expect(invalidUrl.isError).toBe(true);
    });
  });

  it("compares supplied content, detects exact duplicates, and reports missing references as partial", async () => {
    await withMcpClient(async (client) => {
      const duplicate = await client.callTool({
        name: "check_content",
        arguments: {
          content: "Trusted page text\nwith whitespace.",
          trustedContent: "Trusted page text with whitespace.",
        },
      });
      expect(duplicate.structuredContent).toMatchObject({
        status: "verified",
        duplicate: true,
      });

      const mismatch = await client.callTool({
        name: "check_content",
        arguments: { contentFingerprint: "abc123", trustedFingerprint: "different" },
      });
      expect(mismatch.structuredContent.status).toBe("invalid");

      const insufficient = await client.callTool({
        name: "check_content",
        arguments: { content: "page content" },
      });
      expect(insufficient.structuredContent.status).toBe("partially_verified");

      const emptyContent = await client.callTool({
        name: "check_content",
        arguments: { content: "  ", trustedContent: "" },
      });
      expect(emptyContent.structuredContent.status).toBe("partially_verified");
    });
  });

  it("combines site evidence and never treats missing references as fully verified", async () => {
    await withMcpClient(async (client) => {
      const insufficient = await client.callTool({
        name: "verify_site",
        arguments: {
          url: "https://example.com/page",
          domain: "example.com",
          canonical: "https://example.com/page",
          title: "Page title",
        },
      });
      expect(insufficient.structuredContent.status).toBe("partially_verified");
      expect(insufficient.structuredContent.reason).toBeTruthy();
      expect(insufficient.structuredContent.evidence.length).toBeGreaterThan(0);
      expect(insufficient.structuredContent.timestamp).toBeTruthy();

      const verified = await client.callTool({
        name: "verify_site",
        arguments: {
          url: "https://example.com/page",
          domain: "example.com",
          canonical: "https://example.com/page",
          expectedCanonicalUrl: "https://example.com/page",
          expectedMetadata: { title: "Page title" },
          title: "Page title",
          content: "reference text",
          trustedContent: "reference text",
        },
      });
      expect(verified.structuredContent.status).toBe("verified");
      expect(verified.structuredContent.duplicate).toBe(true);

      const metadataMismatch = await client.callTool({
        name: "verify_site",
        arguments: {
          url: "https://example.com/page",
          domain: "example.com",
          canonical: "https://example.com/page",
          expectedCanonicalUrl: "https://example.com/page",
          expectedMetadata: { title: "Expected title" },
          title: "Different title",
        },
      });
      expect(metadataMismatch.structuredContent.status).toBe("invalid");

      const contradicted = await client.callTool({
        name: "verify_site",
        arguments: {
          url: "https://example.net/page",
          domain: "example.com",
          canonical: "https://example.com/page",
          expectedCanonicalUrl: "https://example.com/page",
        },
      });
      expect(contradicted.structuredContent.status).toBe("invalid");
    });
  });

  it("enforces rate limits and provides the health tool over MCP", async () => {
    limiter.limit.mockResolvedValueOnce({ success: false });
    const limited = await dispatch("/mcp", { method: "POST" });
    expect(limited.status).toBe(429);

    await withMcpClient(async (client) => {
      const result = await client.callTool({ name: "health", arguments: {} });
      expect(result.structuredContent).toMatchObject({
        available: true,
        service: "cleanpage-cloudflare-mcp",
        version: "1.0.0",
      });
    });
  });
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as BetterSqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

let activeSqlite: BetterSqliteDatabase | null = null;
const tempDirs: string[] = [];

async function loadPricingRefresh() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-pricing-refresh-"));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "tokentrace.db");
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  delete process.env.TOKENTRACE_DISABLE_PRICE_REFRESH;
  delete process.env.TOKENTRACE_PRICING_MANIFEST_URL;
  vi.resetModules();

  const [pricingRefresh, repair, { sqlite }] = await Promise.all([
    import("@/src/lib/pricing-refresh"),
    import("@/src/lib/unknown-cost-repair"),
    import("@/src/db/client")
  ]);
  activeSqlite = sqlite;
  return { ...pricingRefresh, ...repair, sqlite };
}

function remoteManifestPayload(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    name: "Remote test manifest",
    effectiveFrom: "2026-06-01T00:00:00.000Z",
    checkedAt: "2026-06-01",
    currency: "USD",
    unit: "USD per 1M tokens",
    sources: [
      { providerId: "openai", name: "OpenAI", url: "https://openai.com/api/pricing/" }
    ],
    models: [
      {
        id: "openai-remote-model",
        providerId: "openai",
        name: "gpt-remote-test",
        inputTokenPrice: 2,
        outputTokenPrice: 8,
        cachedInputTokenPrice: 0.5,
        cacheWriteTokenPrice: 2.5,
        sourceUrl: "https://openai.com/api/pricing/"
      }
    ],
    ...overrides
  };
}

afterEach(async () => {
  vi.useRealTimers();
  activeSqlite?.close();
  activeSqlite = null;
  delete process.env.TOKENTRACE_DB;
  delete process.env.DATABASE_URL;
  delete process.env.TOKENTRACE_DISABLE_PRICE_REFRESH;
  delete process.env.TOKENTRACE_PRICING_MANIFEST_URL;
  vi.resetModules();
  vi.unstubAllGlobals();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("pricing refresh", () => {
  it("imports valid remote manifest rows and drops malformed source entries", async () => {
    const manifestUrl = "https://example.com/pricing-manifest.json";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify(
            remoteManifestPayload({
              sources: [
                null,
                "invalid",
                { providerId: "missing-name" },
                { providerId: "custom-provider", name: "Custom Provider", url: "https://example.com" }
              ],
              models: [
                {
                  id: "custom-model",
                  providerId: "custom-provider",
                  name: "custom-1",
                  inputTokenPrice: 1.5,
                  outputTokenPrice: 6
                }
              ]
            })
          ),
          {
            status: 200,
            headers: { "content-type": "application/json" }
          }
        )
      )
    );

    const { refreshPricing, sqlite } = await loadPricingRefresh();
    const result = await refreshPricing({ source: "remote", url: manifestUrl });

    expect(result.source).toBe("remote");
    expect(result.url).toBe(manifestUrl);
    expect(result.error).toBeNull();
    expect(result.imported).toBe(1);

    const provider = sqlite
      .prepare("SELECT id, name FROM providers WHERE id = 'custom-provider'")
      .get() as { id: string; name: string } | undefined;
    expect(provider).toEqual({ id: "custom-provider", name: "Custom Provider" });

    const model = sqlite
      .prepare("SELECT id, name, input_token_price, output_token_price FROM models WHERE id = 'custom-model'")
      .get() as { id: string; name: string; input_token_price: number; output_token_price: number } | undefined;
    expect(model).toEqual({
      id: "custom-model",
      name: "custom-1",
      input_token_price: 1.5,
      output_token_price: 6
    });
  });

  it("falls back to the bundled manifest on HTTP 500 responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("server error", { status: 500 }))
    );

    const { refreshPricing } = await loadPricingRefresh();
    const result = await refreshPricing({ source: "remote", url: "https://example.com/manifest.json" });

    expect(result.source).toBe("bundled");
    expect(result.url).toBeNull();
    expect(result.error).toContain("HTTP 500");
    expect(result.imported).toBeGreaterThan(0);
  });

  it("falls back to the bundled manifest on invalid JSON bodies", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("{not-json", {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      )
    );

    const { refreshPricing } = await loadPricingRefresh();
    const result = await refreshPricing({ source: "remote", url: "https://example.com/manifest.json" });

    expect(result.source).toBe("bundled");
    expect(result.url).toBeNull();
    expect(result.error).toBeTruthy();
    expect(result.imported).toBeGreaterThan(0);
  });

  it("aborts a stalled response body stream after the timeout and falls back to bundled", async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const stalledStream = new ReadableStream<Uint8Array>({
      start() {
        // Intentionally never enqueue or close.
      },
      cancel: cancelled
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(stalledStream, {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      )
    );

    const { refreshPricing } = await loadPricingRefresh();
    const refreshPromise = refreshPricing({ source: "remote", url: "https://example.com/stalled.json" });

    await vi.advanceTimersByTimeAsync(5000);
    const result = await refreshPromise;

    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("bundled");
    expect(result.url).toBeNull();
    expect(result.error).toMatch(/abort/i);
    expect(result.imported).toBeGreaterThan(0);
  });

  it("rejects oversized Content-Length headers and falls back to bundled", async () => {
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
      cancel: cancelled
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: {
            "content-type": "application/json",
            "content-length": String(2 * 1024 * 1024 + 1)
          }
        })
      )
    );

    const { refreshPricing } = await loadPricingRefresh();
    const result = await refreshPricing({ source: "remote", url: "https://example.com/huge-header.json" });

    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("bundled");
    expect(result.url).toBeNull();
    expect(result.error).toContain("maximum allowed size");
    expect(result.imported).toBeGreaterThan(0);
  });

  it("rejects streaming response bodies exceeding the byte cap without Content-Length", async () => {
    const cancelled = vi.fn();
    const chunk = new Uint8Array(1024 * 1024).fill(97); // 1 MiB
    let emitted = 0;
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        emitted += 1;
        controller.enqueue(chunk);
        if (emitted >= 10) {
          controller.close();
        }
      },
      cancel: cancelled
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(hugeStream, {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      )
    );

    const { refreshPricing } = await loadPricingRefresh();
    const result = await refreshPricing({ source: "remote", url: "https://example.com/huge-stream.json" });

    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("bundled");
    expect(result.url).toBeNull();
    expect(result.error).toContain("maximum allowed size");
    expect(result.imported).toBeGreaterThan(0);
  });

  it("rejects non-HTTP(S) URL schemes and falls back to bundled without fetching", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { refreshPricing } = await loadPricingRefresh();
    const result = await refreshPricing({ source: "remote", url: "file:///etc/passwd" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.source).toBe("bundled");
    expect(result.url).toBeNull();
    expect(result.error).toContain("Unsupported model-rate manifest URL scheme");
  });

  it("skips network fetch when TOKENTRACE_DISABLE_PRICE_REFRESH=1", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { refreshPricing } = await loadPricingRefresh();
    process.env.TOKENTRACE_DISABLE_PRICE_REFRESH = "1";
    const result = await refreshPricing({ source: "remote", url: "https://example.com/manifest.json" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.source).toBe("bundled");
    expect(result.url).toBeNull();
    expect(result.error).toBeNull();
    expect(result.imported).toBeGreaterThan(0);
  });

  it("preserves user-managed rows unless force is true and handles corrupt raw_metadata JSON", async () => {
    const manifestUrl = "https://example.com/manifest.json";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        new Response(
          JSON.stringify(
            remoteManifestPayload({
              models: [
                {
                  id: "openai-user-model",
                  providerId: "openai",
                  name: "gpt-user-owned",
                  inputTokenPrice: 10,
                  outputTokenPrice: 20
                },
                {
                  id: "openai-corrupt-meta",
                  providerId: "openai",
                  name: "gpt-corrupt-meta",
                  inputTokenPrice: 3,
                  outputTokenPrice: 9
                }
              ]
            })
          ),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    const { refreshPricing, sqlite } = await loadPricingRefresh();
    sqlite.prepare("INSERT INTO providers (id, name, type) VALUES ('openai', 'OpenAI', 'llm-provider')").run();
    sqlite
      .prepare(
        `INSERT INTO models (id, provider_id, name, input_token_price, output_token_price, currency, raw_metadata)
         VALUES
          ('openai-user-model', 'openai', 'gpt-user-owned', 42, 84, 'USD', ?),
          ('openai-corrupt-meta', 'openai', 'gpt-corrupt-meta', 1, 2, 'USD', '{corrupt-json')`
      )
      .run(JSON.stringify({ managedBy: "user" }));

    const first = await refreshPricing({ source: "remote", url: manifestUrl });
    expect(first.skippedManual).toBe(1);
    expect(first.updated).toBe(1);

    const afterFirst = sqlite
      .prepare("SELECT id, input_token_price, output_token_price FROM models ORDER BY id")
      .all() as Array<{ id: string; input_token_price: number; output_token_price: number }>;
    expect(afterFirst).toEqual([
      { id: "openai-corrupt-meta", input_token_price: 3, output_token_price: 9 },
      { id: "openai-user-model", input_token_price: 42, output_token_price: 84 }
    ]);

    const forced = await refreshPricing({ source: "remote", url: manifestUrl, force: true });
    expect(forced.skippedManual).toBe(0);
    expect(forced.updated).toBe(2);

    const userAfterForce = sqlite
      .prepare("SELECT input_token_price, output_token_price FROM models WHERE id = 'openai-user-model'")
      .get() as { input_token_price: number; output_token_price: number };
    expect(userAfterForce).toEqual({ input_token_price: 10, output_token_price: 20 });
  });

  it("marks resolved repair groups with preserved metadata after recalculation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify(
            remoteManifestPayload({
              models: [
                {
                  id: "openai-resolved-a",
                  providerId: "openai",
                  name: "gpt-resolved-a",
                  inputTokenPrice: 1,
                  outputTokenPrice: 5
                },
                {
                  id: "openai-resolved-b",
                  providerId: "openai",
                  name: "gpt-resolved-b",
                  inputTokenPrice: 2,
                  outputTokenPrice: 10
                }
              ]
            })
          ),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    const { buildUnknownCostRepairWorkbench, getUnknownCostReview, refreshPricing, sqlite } =
      await loadPricingRefresh();

    sqlite.prepare("INSERT INTO providers (id, name, type) VALUES ('openai', 'OpenAI', 'llm-provider')").run();
    sqlite.prepare("INSERT INTO tools (id, provider_id, name) VALUES ('codex', 'openai', 'Codex CLI')").run();
    sqlite
      .prepare(
        `INSERT INTO models (id, provider_id, name, input_token_price, output_token_price, currency)
         VALUES
          ('openai-resolved-a', 'openai', 'gpt-resolved-a', NULL, NULL, 'USD'),
          ('openai-resolved-b', 'openai', 'gpt-resolved-b', NULL, NULL, 'USD')`
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO sessions (id, source_id, tool_id, started_at, title, source_file)
         VALUES ('s1', 'src-1', 'codex', 10, 'Session', '/tmp/codex.jsonl')`
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO interactions
          (id, source_id, session_id, role, model_id, input_tokens, output_tokens, total_tokens, token_confidence, cost)
         VALUES
          ('i1', 'is1', 's1', 'assistant', 'openai-resolved-a', 1000, 500, 1500, 'exact', NULL),
          ('i2', 'is2', 's1', 'assistant', 'openai-resolved-b', 1000, 500, 1500, 'exact', NULL)`
      )
      .run();

    const beforeGroups = buildUnknownCostRepairWorkbench().groups;
    expect(beforeGroups).toHaveLength(2);

    const result = await refreshPricing({ source: "remote", url: "https://example.com/manifest.json" });
    expect(result.resolvedRepairItems).toBe(2);

    for (const group of beforeGroups) {
      expect(getUnknownCostReview(group.key)).toMatchObject({
        key: group.key,
        sourceFile: "/tmp/codex.jsonl",
        model: group.model,
        cause: "missing pricing",
        status: "resolved",
        notes: "Resolved after model-rate refresh recalculated local interaction costs."
      });
    }
  });
});

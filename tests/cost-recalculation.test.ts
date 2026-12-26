import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as BetterSqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

let activeSqlite: BetterSqliteDatabase | null = null;
const tempDirs: string[] = [];

async function createTempDbPath() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-cost-recalc-"));
  tempDirs.push(tempDir);
  return path.join(tempDir, "tokentrace.db");
}

async function loadModules(dbPath?: string) {
  dbPath ??= await createTempDbPath();
  activeSqlite?.close();
  activeSqlite = null;
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  vi.resetModules();

  const [recalc, pricing, persist, { sqlite }] = await Promise.all([
    import("@/src/lib/cost-recalculation"),
    import("@/src/lib/pricing"),
    import("@/src/ingestion/persist"),
    import("@/src/db/client")
  ]);
  activeSqlite = sqlite;
  return { ...recalc, ...pricing, ...persist, sqlite, dbPath };
}

function seedBase(sqlite: BetterSqliteDatabase) {
  sqlite
    .prepare("INSERT INTO providers (id, name, type) VALUES ('anthropic', 'Anthropic', 'llm-provider')")
    .run();
  sqlite
    .prepare("INSERT INTO tools (id, provider_id, name) VALUES ('claude-code', 'anthropic', 'Claude Code')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO sessions (id, source_id, tool_id, started_at, title, source_file) VALUES ('s1', 'src-s1', 'claude-code', 1000, 'Session 1', '/tmp/s1.jsonl')"
    )
    .run();
}

afterEach(async () => {
  activeSqlite?.close();
  activeSqlite = null;
  delete process.env.TOKENTRACE_DB;
  delete process.env.DATABASE_URL;
  vi.resetModules();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("backfillModelPricingAliases", () => {
  it("inherits prices from a base model, propagates base updates, and preserves manual overrides", async () => {
    const { backfillModelPricingAliases, sqlite } = await loadModules();
    seedBase(sqlite);

    sqlite
      .prepare(
        `INSERT INTO models (id, provider_id, name, input_token_price, output_token_price, cached_input_token_price, cache_write_token_price, currency, effective_from, raw_metadata)
         VALUES
          ('base', 'anthropic', 'claude-haiku-3-5', 1, 5, 0.1, 1.25, 'USD', 100, '{"managedBy":"user"}'),
          ('variant', 'anthropic', 'claude-3-5-haiku-20241022', NULL, NULL, NULL, NULL, 'USD', NULL, '{}'),
          ('manual', 'anthropic', 'anthropic/claude-3-5-haiku-20241022', 9, 19, NULL, NULL, 'USD', 50, '{"managedBy":"user"}'),
          ('manual-empty', 'anthropic', 'claude-3-5-haiku', NULL, NULL, NULL, NULL, 'USD', 50, '{"managedBy":"user"}')`
      )
      .run();

    expect(backfillModelPricingAliases()).toBe(1);

    const variant = sqlite
      .prepare("SELECT input_token_price, output_token_price, cached_input_token_price, cache_write_token_price, raw_metadata FROM models WHERE id = 'variant'")
      .get() as {
      input_token_price: number;
      output_token_price: number;
      cached_input_token_price: number;
      cache_write_token_price: number;
      raw_metadata: string;
    };
    expect(variant.input_token_price).toBe(1);
    expect(variant.output_token_price).toBe(5);
    expect(variant.cached_input_token_price).toBe(0.1);
    expect(variant.cache_write_token_price).toBe(1.25);
    expect(JSON.parse(variant.raw_metadata)).toMatchObject({
      managedBy: "tokentrace-pricing-alias",
      pricingAliasOf: "claude-haiku-3-5",
      pricingAliasModelId: "base"
    });

    // Idempotent when rates have not changed.
    expect(backfillModelPricingAliases()).toBe(0);

    // Updating base rates propagates to alias-managed rows only.
    sqlite
      .prepare("UPDATE models SET input_token_price = 2, output_token_price = 10, effective_from = 200 WHERE id = 'base'")
      .run();
    expect(backfillModelPricingAliases()).toBe(1);

    const updatedVariant = sqlite
      .prepare("SELECT input_token_price, output_token_price, effective_from FROM models WHERE id = 'variant'")
      .get() as { input_token_price: number; output_token_price: number; effective_from: number };
    expect(updatedVariant).toEqual({
      input_token_price: 2,
      output_token_price: 10,
      effective_from: 200
    });

    const manual = sqlite
      .prepare("SELECT input_token_price, output_token_price FROM models WHERE id = 'manual'")
      .get() as { input_token_price: number; output_token_price: number };
    expect(manual).toEqual({ input_token_price: 9, output_token_price: 19 });

    const manualEmpty = sqlite
      .prepare("SELECT input_token_price, output_token_price FROM models WHERE id = 'manual-empty'")
      .get() as { input_token_price: number | null; output_token_price: number | null };
    expect(manualEmpty).toEqual({ input_token_price: null, output_token_price: null });
  });

  it("ignores base models with negative or non-finite prices", async () => {
    const { backfillModelPricingAliases, sqlite } = await loadModules();
    seedBase(sqlite);

    sqlite
      .prepare(
        `INSERT INTO models (id, provider_id, name, input_token_price, output_token_price, currency, raw_metadata)
         VALUES
          ('bad-base', 'anthropic', 'claude-haiku-3-5', -1, 5, 'USD', '{}'),
          ('variant', 'anthropic', 'claude-3-5-haiku-20241022', NULL, NULL, 'USD', '{}')`
      )
      .run();

    expect(backfillModelPricingAliases()).toBe(0);
    const variant = sqlite
      .prepare("SELECT input_token_price, output_token_price FROM models WHERE id = 'variant'")
      .get() as { input_token_price: number | null; output_token_price: number | null };
    expect(variant).toEqual({ input_token_price: null, output_token_price: null });
  });
});

describe("recalculateInteractionCosts", () => {
  it("preserves imported costUsd from persist.ts and legacy rows without raw_metadata.sourceCost", async () => {
    const { importSessions, recalculateInteractionCosts, sqlite } = await loadModules();

    importSessions([
      {
        externalId: "ext-1",
        provider: { id: "anthropic", name: "Anthropic", type: "llm-provider" },
        tool: { id: "claude-code", name: "Claude Code" },
        sourceFile: "/tmp/imported.jsonl",
        projectPath: "/tmp/proj",
        projectName: "proj",
        startedAt: new Date("2026-05-01T00:00:00.000Z"),
        interactions: [
          {
            externalId: "i-imported",
            timestamp: new Date("2026-05-01T00:00:01.000Z"),
            role: "assistant",
            modelName: "unpriced-custom-model",
            inputTokens: 1000,
            outputTokens: 500,
            costUsd: 0.42
          }
        ]
      }
    ]);

    const importedRow = sqlite
      .prepare("SELECT id, model_id, cost, raw_metadata FROM interactions LIMIT 1")
      .get() as { id: string; model_id: string; cost: number; raw_metadata: string };
    expect(importedRow.cost).toBeCloseTo(0.42);
    expect(JSON.parse(importedRow.raw_metadata)).toMatchObject({
      sourceCost: 0.42,
      costSource: "source-history"
    });

    // Simulate a legacy row imported before sourceCost / costSource were persisted.
    sqlite
      .prepare("UPDATE interactions SET raw_metadata = ? WHERE id = ?")
      .run(
        JSON.stringify({
          costStatus: "exact",
          costExplanation: "Cost was imported from the source history record."
        }),
        importedRow.id
      );

    // Also add a row with a negative sourceCost to ensure it is NOT preserved.
    const sessionId = (sqlite.prepare("SELECT id FROM sessions LIMIT 1").get() as { id: string }).id;
    sqlite
      .prepare(
        `INSERT INTO interactions
          (id, source_id, session_id, role, model_id, input_tokens, output_tokens, total_tokens, token_confidence, cost, raw_metadata)
         VALUES
          ('i-neg', 'src-neg', ?, 'assistant', ?, 1000, 500, 1500, 'exact', -5, ?)`
      )
      .run(
        sessionId,
        importedRow.model_id,
        JSON.stringify({
          sourceCost: -5,
          costExplanation: "Cost was imported from the source history record."
        })
      );

    const result = recalculateInteractionCosts();
    expect(result.interactionsChecked).toBe(2);

    const afterImported = sqlite
      .prepare("SELECT cost, cost_estimated, raw_metadata FROM interactions WHERE id = ?")
      .get(importedRow.id) as { cost: number | null; cost_estimated: number; raw_metadata: string };
    expect(afterImported.cost).toBeCloseTo(0.42);
    expect(afterImported.cost_estimated).toBe(0);
    expect(JSON.parse(afterImported.raw_metadata)).toMatchObject({
      sourceCost: 0.42,
      costSource: "source-history",
      costStatus: "exact"
    });

    const afterNeg = sqlite
      .prepare("SELECT cost, raw_metadata FROM interactions WHERE id = 'i-neg'")
      .get() as { cost: number | null; raw_metadata: string };
    expect(afterNeg.cost).toBeNull();
    expect(JSON.parse(afterNeg.raw_metadata)).toMatchObject({ costStatus: "unknown" });
  });

  it("resolves via model_aliases join and clears stale alias metadata once direct pricing is configured", async () => {
    const { recalculateInteractionCosts, sqlite } = await loadModules();
    seedBase(sqlite);

    sqlite
      .prepare(
        `INSERT INTO models (id, provider_id, name, input_token_price, output_token_price, currency, raw_metadata)
         VALUES
          ('priced', 'anthropic', 'claude-sonnet-4', 3, 15, 'USD', '{"managedBy":"user"}'),
          ('custom', 'anthropic', 'my-custom-alias', NULL, NULL, 'USD', '{}')`
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO model_aliases (id, provider_id, observed_model, priced_model_id, rule, confidence, created_at, updated_at)
         VALUES ('ma-1', 'anthropic', 'my-custom-alias', 'priced', 'exact-manual', 0.95, 1000, 1000)`
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO interactions
          (id, source_id, session_id, role, model_id, input_tokens, output_tokens, total_tokens, token_confidence, cost)
         VALUES
          ('i-alias', 'src-i-alias', 's1', 'assistant', 'custom', 1000000, 100000, 1100000, 'exact', NULL)`
      )
      .run();

    recalculateInteractionCosts();

    const viaAlias = sqlite
      .prepare("SELECT cost, cost_estimated, raw_metadata FROM interactions WHERE id = 'i-alias'")
      .get() as { cost: number; cost_estimated: number; raw_metadata: string };
    expect(viaAlias.cost).toBeCloseTo(4.5);
    expect(viaAlias.cost_estimated).toBe(1);
    expect(JSON.parse(viaAlias.raw_metadata)).toMatchObject({
      costStatus: "exact",
      costSource: "model-alias",
      aliasedPricedModel: "claude-sonnet-4",
      aliasRule: "exact-manual",
      aliasConfidence: 0.95
    });

    // Configure direct pricing on the observed model; stale alias metadata must be removed.
    sqlite
      .prepare(
        `UPDATE models
         SET input_token_price = 1, output_token_price = 2, raw_metadata = '{"managedBy":"user"}'
         WHERE id = 'custom'`
      )
      .run();

    recalculateInteractionCosts();

    const direct = sqlite
      .prepare("SELECT cost, cost_estimated, raw_metadata FROM interactions WHERE id = 'i-alias'")
      .get() as { cost: number; cost_estimated: number; raw_metadata: string };
    const directMeta = JSON.parse(direct.raw_metadata) as Record<string, unknown>;
    expect(direct.cost).toBeCloseTo(1.2);
    expect(direct.cost_estimated).toBe(0);
    expect(directMeta.costStatus).toBe("exact");
    expect(directMeta.costSource).toBeUndefined();
    expect(directMeta.aliasedPricedModel).toBeUndefined();
    expect(directMeta.aliasRule).toBeUndefined();
    expect(directMeta.aliasConfidence).toBeUndefined();
  });

  it("rejects non-finite and negative prices in upsertPricing", async () => {
    const { upsertPricing, sqlite } = await loadModules();

    for (const badPrice of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) {
      expect(() =>
        upsertPricing({
          providerId: "openai",
          model: "gpt-bad",
          inputTokenPrice: badPrice,
          outputTokenPrice: 1,
          cachedInputTokenPrice: null,
          cacheWriteTokenPrice: null,
          currency: "USD"
        })
      ).toThrow();
    }

    const row = sqlite.prepare("SELECT id FROM models WHERE name = 'gpt-bad'").get();
    expect(row).toBeUndefined();
  });
});

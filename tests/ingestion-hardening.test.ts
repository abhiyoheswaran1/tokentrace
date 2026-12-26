import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preflightImportSessions } from "@/src/ingestion/persist-guardrails";
import { importSessions } from "@/src/ingestion/persist";
import { stableId } from "@/src/lib/ids";
import type { NormalizedSession } from "@/src/ingestion/types";

let activeSqlite: SqliteDatabase | null = null;
const tempDirs: string[] = [];

async function loadPersistDb() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-persist-"));
  tempDirs.push(tempDir);
  const dbPath = path.join(tempDir, "tokentrace.db");
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  vi.resetModules();

  const [{ importSessions: scopedImportSessions }, { sqlite }] = await Promise.all([
    import("@/src/ingestion/persist"),
    import("@/src/db/client")
  ]);
  activeSqlite = sqlite;
  return { importSessions: scopedImportSessions, sqlite, tempDir };
}

afterEach(async () => {
  activeSqlite?.close();
  activeSqlite = null;
  delete process.env.TOKENTRACE_DB;
  delete process.env.DATABASE_URL;
  vi.resetModules();

  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function session(patch: Partial<NormalizedSession> = {}): NormalizedSession {
  return {
    externalId: patch.externalId ?? "session-1",
    provider: patch.provider ?? { id: "openai", name: "OpenAI", type: "llm-provider" },
    tool: patch.tool ?? { id: "codex-cli", name: "Codex CLI" },
    projectPath: patch.projectPath ?? "/tmp/tokentrace",
    title: patch.title ?? "Codex session",
    sourceFile: patch.sourceFile ?? "/tmp/codex.jsonl",
    interactions: patch.interactions ?? [
      {
        externalId: "interaction-1",
        role: "assistant",
        modelName: "gpt-5.5",
        inputTokens: 10,
        outputTokens: 20,
        totalTokens: 30,
        estimatedTokens: false
      }
    ]
  };
}

describe("ingestion persistence guardrails", () => {
  it("surfaces empty parser output as a recovery warning instead of a silent no-op", () => {
    expect(preflightImportSessions([]).warnings).toContain(
      "No normalized sessions were provided for import; check parser warnings or malformed local files."
    );
    expect(importSessions([]).warnings).toContain(
      "No normalized sessions were provided for import; check parser warnings or malformed local files."
    );
  });

  it("diagnoses duplicate normalized sessions before INSERT OR IGNORE drops rows", () => {
    expect(preflightImportSessions([session({ externalId: "same" }), session({ externalId: "same" })]).warnings).toContain(
      "Duplicate normalized sessions detected for codex-cli / /tmp/codex.jsonl / same; import keeps the first copy and ignores later duplicates."
    );
  });

  it("warns when replaceSourceFile does not match parsed source files", () => {
    expect(
      preflightImportSessions(
        [session({ sourceFile: "/tmp/other.jsonl" })],
        { replaceSourceFile: "/tmp/codex.jsonl" }
      ).warnings
    ).toContain(
      "Replace requested for /tmp/codex.jsonl, but parsed sessions came from /tmp/other.jsonl. Existing rows for the parsed file will not be purged."
    );
  });

  it("sanitizes NaN, Infinity, -Infinity, negative, and non-integer token counts instead of dropping or corrupting rows", async () => {
    const { importSessions: scopedImportSessions, sqlite } = await loadPersistDb();
    const result = scopedImportSessions([
      session({
        externalId: "non-finite-session",
        interactions: [
          {
            externalId: "i-non-finite-with-tool",
            role: "assistant",
            modelName: "gpt-5.5",
            inputTokens: Number.NaN,
            outputTokens: Number.POSITIVE_INFINITY,
            cacheReadTokens: Number.NEGATIVE_INFINITY,
            cacheWriteTokens: -10,
            reasoningTokens: 2.6,
            totalTokens: Number.NaN,
            estimatedTokens: false,
            rawText: "hello world",
            toolCalls: [{ externalId: "tc-1", name: "shell", status: "ok" }]
          },
          {
            externalId: "i-negative-estimate",
            role: "user",
            modelName: "gpt-5.5",
            inputTokens: -5,
            outputTokens: -3,
            cacheReadTokens: -1,
            cacheWriteTokens: -2,
            reasoningTokens: -4,
            totalTokens: -15,
            estimatedTokens: false,
            rawText: "estimate this user prompt safely"
          },
          {
            externalId: "i-round-and-inf-total",
            role: "assistant",
            modelName: "gpt-5.5",
            inputTokens: 10.4,
            outputTokens: 5.6,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            totalTokens: Number.POSITIVE_INFINITY,
            estimatedTokens: false
          }
        ]
      })
    ]);

    expect(result.sessionsImported).toBe(1);
    expect(result.interactionsImported).toBe(3);
    expect(result.toolCallsImported).toBe(1);

    const rows = sqlite
      .prepare(
        `SELECT input_tokens AS inputTokens, output_tokens AS outputTokens,
          cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens,
          reasoning_tokens AS reasoningTokens, total_tokens AS totalTokens,
          estimated_tokens AS estimatedTokens
         FROM interactions
         ORDER BY rowid ASC`
      )
      .all() as Array<{
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      reasoningTokens: number;
      totalTokens: number;
      estimatedTokens: number;
    }>;

    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 3,
      totalTokens: 3,
      estimatedTokens: 0
    });
    expect(rows[1]!.inputTokens).toBeGreaterThan(0);
    expect(rows[1]!.estimatedTokens).toBe(1);
    expect(rows[1]!.totalTokens).toBe(rows[1]!.inputTokens);
    expect(rows[2]).toEqual({
      inputTokens: 10,
      outputTokens: 6,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 16,
      estimatedTokens: 0
    });

    for (const row of rows) {
      for (const value of [
        row.inputTokens,
        row.outputTokens,
        row.cacheReadTokens,
        row.cacheWriteTokens,
        row.reasoningTokens,
        row.totalTokens
      ]) {
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("reuses an existing tool row matching (provider_id, name) under a legacy id", async () => {
    const { importSessions: scopedImportSessions, sqlite } = await loadPersistDb();
    sqlite.prepare("INSERT INTO providers (id, name, type) VALUES ('openai', 'OpenAI', 'llm-provider')").run();
    sqlite.prepare("INSERT INTO tools (id, provider_id, name) VALUES ('codex-legacy', 'openai', 'Codex CLI')").run();

    const result = scopedImportSessions([
      session({
        externalId: "legacy-tool-session",
        provider: { id: "openai", name: "OpenAI", type: "llm-provider" },
        tool: { id: stableId("tool", ["openai", "Codex CLI"]), name: "Codex CLI" }
      })
    ]);

    expect(result.sessionsImported).toBe(1);
    expect(result.interactionsImported).toBe(1);
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM tools").get()).toEqual({ count: 1 });
    expect(sqlite.prepare("SELECT tool_id AS toolId FROM sessions").get()).toEqual({
      toolId: "codex-legacy"
    });
  });

  it("rejects negative source costUsd values and falls back to calculated or null cost", async () => {
    const { importSessions: scopedImportSessions, sqlite } = await loadPersistDb();
    sqlite.prepare("INSERT INTO providers (id, name, type) VALUES ('openai', 'OpenAI', 'llm-provider')").run();
    sqlite
      .prepare(
        `INSERT INTO models
          (id, provider_id, name, input_token_price, output_token_price, cached_input_token_price, currency)
         VALUES ('gpt-priced', 'openai', 'gpt-priced', 10, 20, 5, 'USD')`
      )
      .run();

    const result = scopedImportSessions([
      session({
        externalId: "neg-cost-session",
        interactions: [
          {
            externalId: "i-neg-priced",
            role: "assistant",
            modelName: "gpt-priced",
            inputTokens: 100_000,
            outputTokens: 50_000,
            totalTokens: 150_000,
            costUsd: -5,
            estimatedTokens: false
          },
          {
            externalId: "i-neg-unpriced",
            role: "assistant",
            modelName: "gpt-unpriced",
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
            costUsd: -5,
            estimatedTokens: false
          }
        ]
      })
    ]);

    expect(result.interactionsImported).toBe(2);
    const rows = sqlite
      .prepare("SELECT cost FROM interactions ORDER BY rowid ASC")
      .all() as Array<{ cost: number | null }>;
    expect(rows[0]!.cost).toBeCloseTo(2, 6);
    expect(rows[1]!.cost).toBeNull();
  });

  it("is idempotent across duplicate importSessions calls", async () => {
    const { importSessions: scopedImportSessions, sqlite } = await loadPersistDb();
    const record = session({
      externalId: "idem-session",
      interactions: [
        {
          externalId: "idem-interaction",
          role: "assistant",
          modelName: "gpt-5.5",
          inputTokens: 12,
          outputTokens: 18,
          totalTokens: 30,
          estimatedTokens: false,
          toolCalls: [{ externalId: "idem-tool-1", name: "read_file", status: "ok" }]
        }
      ]
    });

    const first = scopedImportSessions([record]);
    const second = scopedImportSessions([record]);

    expect(first).toMatchObject({
      sessionsImported: 1,
      interactionsImported: 1,
      toolCallsImported: 1
    });
    expect(second).toMatchObject({
      sessionsImported: 0,
      interactionsImported: 0,
      toolCallsImported: 0
    });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM sessions").get()).toEqual({ count: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM interactions").get()).toEqual({ count: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM tool_calls").get()).toEqual({ count: 1 });
  });

  it("rolls back the full transaction on mid-batch failure with and without replaceSourceFile", async () => {
    const { importSessions: scopedImportSessions, sqlite, tempDir } = await loadPersistDb();
    const missingSourceFile = path.join(tempDir, "does-not-exist.jsonl");
    const goodSession = session({
      externalId: "batch-good",
      projectPath: tempDir,
      sourceFile: path.join(tempDir, "good.jsonl"),
      interactions: [
        {
          externalId: "batch-good-i1",
          role: "assistant",
          modelName: "gpt-5.5",
          inputTokens: 10,
          outputTokens: 20,
          totalTokens: 30,
          estimatedTokens: false,
          toolCalls: [{ externalId: "batch-good-tc1", name: "bash", status: "ok" }]
        }
      ]
    });
    const failingSession: NormalizedSession = {
      ...session({
        externalId: "batch-bad",
        sourceFile: missingSourceFile,
        interactions: []
      }),
      projectPath: null
    };

    expect(() => scopedImportSessions([goodSession, failingSession])).toThrow(
      /Import transaction failed; no partial rows were kept/
    );
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM sessions").get()).toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM interactions").get()).toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM tool_calls").get()).toEqual({ count: 0 });

    const existingSource = path.join(tempDir, "existing.jsonl");
    scopedImportSessions([
      session({
        externalId: "existing-session",
        projectPath: tempDir,
        sourceFile: existingSource,
        interactions: [
          {
            externalId: "existing-i1",
            role: "assistant",
            modelName: "gpt-5.5",
            inputTokens: 5,
            outputTokens: 7,
            totalTokens: 12,
            estimatedTokens: false,
            toolCalls: [{ externalId: "existing-tc1", name: "grep", status: "ok" }]
          }
        ]
      })
    ]);

    expect(() =>
      scopedImportSessions([goodSession, failingSession], { replaceSourceFile: existingSource })
    ).toThrow(/Import transaction failed; no partial rows were kept/);

    expect(sqlite.prepare("SELECT source_file AS sourceFile FROM sessions").all()).toEqual([
      { sourceFile: existingSource }
    ]);
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM interactions").get()).toEqual({ count: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM tool_calls").get()).toEqual({ count: 1 });
  });
});

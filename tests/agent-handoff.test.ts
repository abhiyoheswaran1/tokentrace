import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as BetterSqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

let activeSqlite: BetterSqliteDatabase | null = null;

async function load() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-handoff-"));
  const dbPath = path.join(dir, "tokentrace.db");
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  vi.resetModules();
  const [handoff, actions, { sqlite }] = await Promise.all([
    import("@/src/lib/handoff"),
    import("@/src/lib/agent-actions"),
    import("@/src/db/client")
  ]);
  activeSqlite = sqlite;
  return { ...handoff, ...actions, sqlite };
}

afterEach(() => {
  activeSqlite?.close();
  activeSqlite = null;
  vi.resetModules();
});

describe("agent handoff envelope", () => {
  it("returns the v1 schema with the required top-level keys", async () => {
    const { buildHandoffEnvelope } = await load();
    const envelope = buildHandoffEnvelope();

    expect(envelope.$schema).toBe("tokentrace.handoff.v1");
    expect(envelope.generatedAt).toBeTruthy();
    expect(envelope.scan).toBeDefined();
    expect(envelope.repairQueue).toBeDefined();
    expect(envelope.confidence).toBeDefined();
    expect(envelope.recentActions).toEqual(expect.any(Array));
    expect(envelope.suggestedNextActions).toEqual(expect.any(Array));
  });

  it("includes the most recent agent actions (newest first, capped)", async () => {
    const { buildHandoffEnvelope, recordAgentAction } = await load();

    for (let index = 0; index < 25; index += 1) {
      recordAgentAction({
        surface: "cli",
        command: "noop",
        outcome: "ok",
        summary: `entry ${index}`
      });
    }

    const envelope = buildHandoffEnvelope();
    expect(envelope.recentActions.length).toBeLessThanOrEqual(20);
    const [newest] = envelope.recentActions;
    expect(newest).toBeDefined();
    expect(newest!.summary).toBe("entry 24");
  });

  it("recommends running scan when no scan has happened yet", async () => {
    const { buildHandoffEnvelope } = await load();
    const envelope = buildHandoffEnvelope();
    expect(
      envelope.suggestedNextActions.some((action) =>
        /scan/i.test(action.label) || /scan/i.test(action.command)
      )
    ).toBe(true);
  });

  it("does not trigger a scan as a side effect", async () => {
    const { buildHandoffEnvelope, sqlite } = await load();
    const before = sqlite.prepare("SELECT COUNT(*) AS count FROM interactions").get() as { count: number };
    buildHandoffEnvelope();
    const after = sqlite.prepare("SELECT COUNT(*) AS count FROM interactions").get() as { count: number };
    expect(after.count).toBe(before.count);
  });

  it("computes confidence from unknown-cost interaction ratio and suggests tokentrace pricing refresh", async () => {
    const { buildHandoffEnvelope, sqlite } = await load();

    sqlite.prepare("INSERT INTO providers (id, name, type) VALUES ('anthropic', 'Anthropic', 'llm-provider')").run();
    sqlite.prepare("INSERT INTO tools (id, provider_id, name) VALUES ('claude-code', 'anthropic', 'Claude Code')").run();
    sqlite.prepare("INSERT INTO sessions (id, source_id, tool_id, source_file) VALUES ('s1', 'src-1', 'claude-code', '/tmp/s1.jsonl')").run();
    sqlite.prepare("INSERT INTO models (id, provider_id, name, input_token_price, output_token_price, currency) VALUES ('m1', 'anthropic', 'claude-sonnet-4-5', 3, 15, 'USD')").run();

    // 1 of 2 interactions (50%) has unknown cost despite large totalTokens (100,000).
    sqlite
      .prepare(
        `INSERT INTO interactions
          (id, source_id, session_id, role, model_id, input_tokens, output_tokens, total_tokens, token_confidence, cost)
         VALUES
          ('i1', 'i1-src', 's1', 'assistant', 'm1', 40000, 10000, 50000, 'exact', 0.27),
          ('i2', 'i2-src', 's1', 'assistant', 'm1', 40000, 10000, 50000, 'exact', NULL)`
      )
      .run();

    const lowEnvelope = buildHandoffEnvelope();
    expect(lowEnvelope.confidence.overall).toBe("low");
    expect(lowEnvelope.suggestedNextActions).toContainEqual({
      label: "Refresh model rates",
      command: "tokentrace pricing refresh"
    });
    expect(
      lowEnvelope.suggestedNextActions.some((action) => action.command.includes("doctor refresh-prices"))
    ).toBe(false);

    // Add 23 priced interactions so unknown-cost ratio is 1 / 25 = 4% -> medium.
    const insertPriced = sqlite.prepare(
      `INSERT INTO interactions
        (id, source_id, session_id, role, model_id, input_tokens, output_tokens, total_tokens, token_confidence, cost)
       VALUES (?, ?, 's1', 'assistant', 'm1', 100, 50, 150, 'exact', 0.001)`
    );
    for (let idx = 3; idx <= 25; idx += 1) {
      insertPriced.run(`i${idx}`, `i${idx}-src`);
    }
    const mediumEnvelope = buildHandoffEnvelope();
    expect(mediumEnvelope.confidence.overall).toBe("medium");

    // Resolve the single unknown-cost interaction -> 0% unknown -> high.
    sqlite.prepare("UPDATE interactions SET cost = 0.27 WHERE id = 'i2'").run();
    const highEnvelope = buildHandoffEnvelope();
    expect(highEnvelope.confidence.overall).toBe("high");
  });

  it("returns null instead of throwing for out-of-range scan_runs timestamps", async () => {
    const { buildHandoffEnvelope, sqlite } = await load();
    sqlite
      .prepare(
        `INSERT INTO scan_runs (id, started_at, completed_at, files_scanned, records_imported)
         VALUES ('scan-bad-ts', 1e18, -1e18, 2, 5)`
      )
      .run();

    const envelope = buildHandoffEnvelope();
    expect(envelope.scan.lastStartedAt).toBeNull();
    expect(envelope.scan.lastCompletedAt).toBeNull();
    expect(envelope.scan.filesScanned).toBe(2);
    expect(envelope.scan.recordsImported).toBe(5);
  });
});

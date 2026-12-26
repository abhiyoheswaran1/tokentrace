import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as BetterSqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SavedReportFormat } from "@/src/lib/saved-reports";

let activeSqlite: BetterSqliteDatabase | null = null;
const tempDirs: string[] = [];

async function loadService() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-report-service-"));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "tokentrace.db");
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  vi.resetModules();
  const [service, { sqlite }] = await Promise.all([
    import("@/src/lib/report-service"),
    import("@/src/db/client")
  ]);
  activeSqlite = sqlite;
  return { ...service, sqlite };
}

afterEach(async () => {
  activeSqlite?.close();
  activeSqlite = null;
  delete process.env.TOKENTRACE_DB;
  delete process.env.DATABASE_URL;
  vi.resetModules();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function seedUsage(sqlite: BetterSqliteDatabase) {
  const startedAt = Date.now() - 60_000;
  sqlite.prepare("INSERT INTO providers (id, name, type) VALUES ('anthropic', 'Anthropic', 'llm-provider')").run();
  sqlite.prepare("INSERT INTO tools (id, provider_id, name) VALUES ('claude-code', 'anthropic', 'Claude Code')").run();
  sqlite
    .prepare(
      `INSERT INTO models (id, provider_id, name, input_token_price, output_token_price, currency)
       VALUES ('sonnet', 'anthropic', 'claude-sonnet-4-5', 3, 15, 'USD')`
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO sessions (id, source_id, tool_id, started_at, ended_at, title, source_file)
       VALUES ('session-1', 'source-session-1', 'claude-code', ?, ?, 'Seeded session', '/tmp/claude/a.jsonl')`
    )
    .run(startedAt, startedAt + 30_000);
  sqlite
    .prepare(
      `INSERT INTO interactions
        (id, source_id, session_id, timestamp, role, model_id, input_tokens, output_tokens, total_tokens, token_confidence, cost)
       VALUES ('i1', 'i1-source', 'session-1', ?, 'assistant', 'sonnet', 100, 50, 150, 'exact', 0.5)`
    )
    .run(startedAt + 1_000);
}

describe("report service", () => {
  it("returns the four guardrail-status rows when scope.since is null", async () => {
    const { generateReport, sqlite } = await loadService();
    seedUsage(sqlite);

    const result = generateReport("guardrail-status", {
      format: "json",
      scope: { since: null }
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const payload = JSON.parse(result.content) as { rows: Array<{ label: string }> };
    expect(payload.rows.map((row) => row.label)).toEqual([
      "Cost guardrail",
      "Token guardrail",
      "Scoped guardrails",
      "Anomalies"
    ]);
  });

  it("returns the four guardrail-status rows when scope.since is active", async () => {
    const { generateReport, sqlite } = await loadService();
    seedUsage(sqlite);

    const result = generateReport("guardrail-status", {
      format: "json",
      scope: { since: "yesterday" }
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const payload = JSON.parse(result.content) as { rows: Array<{ label: string }> };
    expect(payload.rows.map((row) => row.label)).toEqual([
      "Cost guardrail",
      "Token guardrail",
      "Scoped guardrails",
      "Anomalies"
    ]);
  });

  it("validates report type and format before resolving scope", async () => {
    const { generateReport } = await loadService();

    const unknownType = generateReport("bogus-report", {
      format: "json",
      scope: { since: "not-a-valid-since" }
    });
    expect(unknownType).toEqual({ ok: false, reason: "unknown-type" });

    const unsupportedFormat = generateReport("weekly-usage", {
      format: "xml" as SavedReportFormat,
      scope: { since: "not-a-valid-since" }
    });
    expect(unsupportedFormat).toEqual({ ok: false, reason: "unsupported-format" });
  });

  it("renders reports against an empty database without crashing", async () => {
    const { generateReport } = await loadService();

    const guardrails = generateReport("guardrail-status", {
      format: "json",
      scope: { since: null }
    });
    expect(guardrails.ok).toBe(true);
    if (guardrails.ok) {
      const payload = JSON.parse(guardrails.content) as { rows: Array<{ label: string }> };
      expect(payload.rows.map((row) => row.label)).toEqual([
        "Cost guardrail",
        "Token guardrail",
        "Scoped guardrails",
        "Anomalies"
      ]);
    }

    const weekly = generateReport("weekly-usage", { format: "markdown" });
    expect(weekly.ok).toBe(true);
    if (weekly.ok) {
      expect(weekly.content).toContain("# Weekly Usage Report");
    }
  });
});

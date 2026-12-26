import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

let activeSqlite: SqliteDatabase | null = null;
const tempDirs: string[] = [];

async function loadDbModules() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-db-seed-reset-"));
  tempDirs.push(tempDir);
  const dbPath = path.join(tempDir, "tokentrace.db");
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  vi.resetModules();

  const [{ sqlite }, { seedDatabase }, { resetDatabase }, { getAppSettings, saveAppSettings }] =
    await Promise.all([
      import("@/src/db/client"),
      import("@/src/db/seed"),
      import("@/src/db/reset"),
      import("@/src/db/settings")
    ]);
  activeSqlite = sqlite;
  return { sqlite, seedDatabase, resetDatabase, getAppSettings, saveAppSettings };
}

function tableCount(sqlite: SqliteDatabase, table: string) {
  const row = sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
  return row.count;
}

afterEach(async () => {
  activeSqlite?.close();
  activeSqlite = null;
  delete process.env.TOKENTRACE_DB;
  delete process.env.DATABASE_URL;
  vi.resetModules();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("seedDatabase and resetDatabase", () => {
  it("seeds idempotently and preserves existing app settings", async () => {
    const { sqlite, seedDatabase, getAppSettings, saveAppSettings } = await loadDbModules();

    saveAppSettings({
      ...getAppSettings(),
      customFolders: ["/tmp/custom-logs"],
      storeRawMessageContent: true
    });

    seedDatabase();
    const firstCounts = {
      providers: tableCount(sqlite, "providers"),
      tools: tableCount(sqlite, "tools"),
      models: tableCount(sqlite, "models"),
      settings: tableCount(sqlite, "settings")
    };

    expect(firstCounts.providers).toBeGreaterThan(0);
    expect(firstCounts.tools).toBeGreaterThan(0);
    expect(firstCounts.models).toBeGreaterThan(0);
    expect(firstCounts.settings).toBe(1);

    seedDatabase();
    expect({
      providers: tableCount(sqlite, "providers"),
      tools: tableCount(sqlite, "tools"),
      models: tableCount(sqlite, "models"),
      settings: tableCount(sqlite, "settings")
    }).toEqual(firstCounts);

    expect(getAppSettings().customFolders).toEqual(["/tmp/custom-logs"]);
    expect(getAppSettings().storeRawMessageContent).toBe(true);
  });

  it("resetDatabase clears usage and scan tables while preserving settings and seeded models", async () => {
    const { sqlite, seedDatabase, resetDatabase, getAppSettings, saveAppSettings } =
      await loadDbModules();

    seedDatabase();
    saveAppSettings({
      ...getAppSettings(),
      customFolders: ["/tmp/keep-me"],
      storeRawMessageContent: true
    });
    const seededModelCount = tableCount(sqlite, "models");

    const now = Date.now();
    sqlite
      .prepare("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'proj', '/tmp/proj', ?)")
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO sessions (id, source_id, tool_id, project_id, source_file) VALUES ('s1', 'src-s1', 'codex-cli', 'p1', '/tmp/proj/log.jsonl')"
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO interactions (id, source_id, session_id, role, total_tokens) VALUES ('i1', 'src-i1', 's1', 'assistant', 100)"
      )
      .run();
    sqlite
      .prepare("INSERT INTO tool_calls (id, interaction_id, name) VALUES ('tc1', 'i1', 'bash')")
      .run();
    sqlite
      .prepare("INSERT INTO scan_runs (id, started_at) VALUES ('sr1', ?)")
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO scan_files (id, scan_run_id, path, status) VALUES ('sf1', 'sr1', '/tmp/proj/log.jsonl', 'imported')"
      )
      .run();

    resetDatabase();

    expect(tableCount(sqlite, "tool_calls")).toBe(0);
    expect(tableCount(sqlite, "interactions")).toBe(0);
    expect(tableCount(sqlite, "sessions")).toBe(0);
    expect(tableCount(sqlite, "projects")).toBe(0);
    expect(tableCount(sqlite, "scan_files")).toBe(0);
    expect(tableCount(sqlite, "scan_runs")).toBe(0);
    expect(tableCount(sqlite, "models")).toBe(seededModelCount);
    expect(getAppSettings().customFolders).toEqual(["/tmp/keep-me"]);
    expect(getAppSettings().storeRawMessageContent).toBe(true);
  });

  it("rolls back seedDatabase atomically when a mid-seed insert fails", async () => {
    const { sqlite, seedDatabase } = await loadDbModules();

    sqlite.exec(`
      CREATE TRIGGER fail_model_seed
      BEFORE INSERT ON models
      BEGIN
        SELECT RAISE(ABORT, 'simulated seed failure');
      END;
    `);

    expect(() => seedDatabase()).toThrow(/simulated seed failure/i);
    expect(tableCount(sqlite, "providers")).toBe(0);
    expect(tableCount(sqlite, "tools")).toBe(0);
    expect(tableCount(sqlite, "models")).toBe(0);
    expect(tableCount(sqlite, "settings")).toBe(0);
  });

  it("rolls back resetDatabase atomically when a mid-reset step fails", async () => {
    const { sqlite, seedDatabase, resetDatabase } = await loadDbModules();

    seedDatabase();
    const now = Date.now();
    sqlite
      .prepare("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'proj', '/tmp/proj', ?)")
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO sessions (id, source_id, tool_id, project_id, source_file) VALUES ('s1', 'src-s1', 'codex-cli', 'p1', '/tmp/proj/log.jsonl')"
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO interactions (id, source_id, session_id, role, total_tokens) VALUES ('i1', 'src-i1', 's1', 'assistant', 100)"
      )
      .run();
    sqlite
      .prepare("INSERT INTO tool_calls (id, interaction_id, name) VALUES ('tc1', 'i1', 'bash')")
      .run();
    sqlite
      .prepare("INSERT INTO scan_runs (id, started_at) VALUES ('sr1', ?)")
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO scan_files (id, scan_run_id, path, status) VALUES ('sf1', 'sr1', '/tmp/proj/log.jsonl', 'imported')"
      )
      .run();

    sqlite.exec(`
      CREATE TRIGGER fail_scan_runs_delete
      BEFORE DELETE ON scan_runs
      BEGIN
        SELECT RAISE(ABORT, 'simulated reset failure');
      END;
    `);

    expect(() => resetDatabase()).toThrow(/simulated reset failure/i);
    expect(tableCount(sqlite, "tool_calls")).toBe(1);
    expect(tableCount(sqlite, "interactions")).toBe(1);
    expect(tableCount(sqlite, "sessions")).toBe(1);
    expect(tableCount(sqlite, "projects")).toBe(1);
    expect(tableCount(sqlite, "scan_files")).toBe(1);
    expect(tableCount(sqlite, "scan_runs")).toBe(1);
  });

  it("rolls back deletes when nested seedDatabase throws inside resetDatabase", async () => {
    const { sqlite, seedDatabase, resetDatabase } = await loadDbModules();

    seedDatabase();
    const now = Date.now();
    sqlite
      .prepare("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'proj', '/tmp/proj', ?)")
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO sessions (id, source_id, tool_id, project_id, source_file) VALUES ('s1', 'src-s1', 'codex-cli', 'p1', '/tmp/proj/log.jsonl')"
      )
      .run();
    sqlite
      .prepare("INSERT INTO scan_runs (id, started_at) VALUES ('sr1', ?)")
      .run(now);

    sqlite.exec(`
      DELETE FROM models;
      CREATE TRIGGER fail_nested_model_seed
      BEFORE INSERT ON models
      BEGIN
        SELECT RAISE(ABORT, 'simulated nested seed failure');
      END;
    `);

    expect(() => resetDatabase()).toThrow(/simulated nested seed failure/i);
    expect(tableCount(sqlite, "projects")).toBe(1);
    expect(tableCount(sqlite, "sessions")).toBe(1);
    expect(tableCount(sqlite, "scan_runs")).toBe(1);
    expect(tableCount(sqlite, "models")).toBe(0);
  });
});

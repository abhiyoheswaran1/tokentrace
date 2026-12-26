import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

let activeSqlite: SqliteDatabase | null = null;
const tempDirs: string[] = [];

async function loadSettings() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-settings-"));
  tempDirs.push(tempDir);
  const dbPath = path.join(tempDir, "tokentrace.db");
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  vi.resetModules();

  const [{ getAppSettings, normalizeUsageGuardrails, saveAppSettings }, { sqlite }] = await Promise.all([
    import("@/src/db/settings"),
    import("@/src/db/client")
  ]);
  activeSqlite = sqlite;
  return { getAppSettings, normalizeUsageGuardrails, saveAppSettings, sqlite };
}

afterEach(async () => {
  activeSqlite?.close();
  activeSqlite = null;
  delete process.env.TOKENTRACE_DB;
  delete process.env.DATABASE_URL;
  vi.resetModules();

  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("app settings normalization", () => {
  it("sanitizes persisted custom folders and raw storage flags", async () => {
    const { getAppSettings, sqlite } = await loadSettings();
    sqlite
      .prepare("INSERT INTO settings (key, value) VALUES ('app', ?)")
      .run(JSON.stringify({
        customFolders: [" /tmp/usage ", "", "   ", 42, "/tmp/other"],
        storeRawMessageContent: "false",
        usageGuardrails: {
          monthlyCostLimitUsd: "6000",
          monthlyTokenLimit: "10000000"
        }
      }));

    expect(getAppSettings()).toEqual({
      customFolders: ["/tmp/usage", "/tmp/other"],
      storeRawMessageContent: false,
      usageGuardrails: {
        monthlyCostLimitUsd: 6000,
        monthlyTokenLimit: 10000000,
        scoped: []
      },
      importProfiles: expect.arrayContaining([
        expect.objectContaining({ id: "structured-usage-log", enabled: true }),
        expect.objectContaining({ id: "cursor-chat-export", enabled: true }),
        expect.objectContaining({ id: "generic-jsonl", enabled: true }),
        expect.objectContaining({ id: "generic-text-log", enabled: true }),
        expect.objectContaining({ id: "sqlite-history", enabled: true })
      ]),
      scanSchedule: {
        mode: "manual",
        retentionRuns: 30,
        lastScheduledScanAt: null,
        lastScheduledScanStatus: null,
        lastScheduledScanMessage: null
      }
    });
  });

  it("falls back to default settings on malformed JSON or empty string", async () => {
    const { getAppSettings, sqlite } = await loadSettings();
    const insert = sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('app', ?)");

    for (const rawValue of ["{not-json", ""]) {
      insert.run(rawValue);
      const loaded = getAppSettings();
      expect(loaded.customFolders).toEqual([]);
      expect(loaded.storeRawMessageContent).toBe(false);
      expect(loaded.usageGuardrails).toEqual({
        monthlyCostLimitUsd: null,
        monthlyTokenLimit: null,
        scoped: []
      });
    }
  });

  it("propagates real SQLite errors instead of swallowing them", async () => {
    const { getAppSettings, sqlite } = await loadSettings();
    sqlite.exec("DROP TABLE settings;");
    expect(() => getAppSettings()).toThrow(/no such table: settings/i);

    sqlite.close();
    activeSqlite = null;
    expect(() => getAppSettings()).toThrow(/database connection is not open/i);
  });

  it("returns fresh default copies from getAppSettings and normalizeUsageGuardrails", async () => {
    const { getAppSettings, normalizeUsageGuardrails } = await loadSettings();

    const firstGuardrails = normalizeUsageGuardrails(null);
    firstGuardrails.monthlyCostLimitUsd = 999;
    firstGuardrails.scoped.push({
      id: "mutated",
      scope: "tool",
      name: "mutated",
      monthlyCostLimitUsd: 1,
      monthlyTokenLimit: null,
      warningThreshold: 0.8
    });
    expect(normalizeUsageGuardrails(null)).toEqual({
      monthlyCostLimitUsd: null,
      monthlyTokenLimit: null,
      scoped: []
    });

    const firstSettings = getAppSettings();
    firstSettings.customFolders.push("/tmp/mutated");
    firstSettings.storeRawMessageContent = true;
    firstSettings.usageGuardrails.monthlyCostLimitUsd = 123;
    expect(getAppSettings().customFolders).toEqual([]);
    expect(getAppSettings().storeRawMessageContent).toBe(false);
    expect(getAppSettings().usageGuardrails.monthlyCostLimitUsd).toBeNull();
  });

  it("strips unsafe customFolders on both getAppSettings and saveAppSettings", async () => {
    const { getAppSettings, saveAppSettings, sqlite } = await loadSettings();
    const homeLogs = path.join(os.homedir(), "tokentrace-logs");
    const dirtyFolders = [
      ".",
      "../etc",
      "relative/path",
      "/tmp/a\0b",
      "/",
      "///",
      "/tmp/../..",
      "~/tokentrace-logs",
      homeLogs,
      "/tmp/usage",
      " /tmp/usage/ "
    ];

    sqlite
      .prepare("INSERT INTO settings (key, value) VALUES ('app', ?)")
      .run(JSON.stringify({ customFolders: dirtyFolders }));
    expect(getAppSettings().customFolders).toEqual([homeLogs, "/tmp/usage"]);

    const saved = saveAppSettings({
      ...getAppSettings(),
      customFolders: dirtyFolders
    });
    expect(saved.customFolders).toEqual([homeLogs, "/tmp/usage"]);

    const stored = sqlite.prepare("SELECT value FROM settings WHERE key = 'app'").get() as { value: string };
    expect(JSON.parse(stored.value).customFolders).toEqual([homeLogs, "/tmp/usage"]);
  });
});

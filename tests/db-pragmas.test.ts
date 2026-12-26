import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

describe("runtime SQLite pragmas", () => {
  let tempDir: string;
  let originalDb: string | undefined;
  let activeSqlite: Database.Database | null = null;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tokentrace-pragma-"));
    originalDb = process.env.TOKENTRACE_DB;
    process.env.TOKENTRACE_DB = path.join(tempDir, "test.db");
    vi.resetModules();
  });

  afterEach(() => {
    activeSqlite?.close();
    activeSqlite = null;
    vi.restoreAllMocks();
    if (originalDb === undefined) delete process.env.TOKENTRACE_DB;
    else process.env.TOKENTRACE_DB = originalDb;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("applies analytics-tuned pragmas to the connection", async () => {
    const { sqlite } = await import("@/src/db/client");
    activeSqlite = sqlite;
    expect(String(sqlite.pragma("journal_mode", { simple: true })).toLowerCase()).toBe("wal");
    expect(Number(sqlite.pragma("synchronous", { simple: true }))).toBe(1);
    expect(String(sqlite.pragma("temp_store", { simple: true }))).toBe("2");
    expect(Number(sqlite.pragma("cache_size", { simple: true }))).toBe(-65536);
    expect(Number(sqlite.pragma("mmap_size", { simple: true }))).toBe(268435456);
    expect(Number(sqlite.pragma("busy_timeout", { simple: true }))).toBe(10000);
    expect(Number(sqlite.pragma("foreign_keys", { simple: true }))).toBe(1);
  });

  it("applies busy_timeout before journal_mode = WAL", async () => {
    const pragmaCalls: string[] = [];
    const originalPragma = Database.prototype.pragma;
    vi.spyOn(Database.prototype, "pragma").mockImplementation(function (
      this: Database.Database,
      source: string,
      options?: Database.PragmaOptions
    ) {
      pragmaCalls.push(source);
      return originalPragma.call(this, source, options);
    });

    const { sqlite } = await import("@/src/db/client");
    activeSqlite = sqlite;

    const busyTimeoutIndex = pragmaCalls.indexOf("busy_timeout = 10000");
    const walIndex = pragmaCalls.indexOf("journal_mode = WAL");
    expect(busyTimeoutIndex).toBeGreaterThanOrEqual(0);
    expect(walIndex).toBeGreaterThan(busyTimeoutIndex);
  });

  it("waits for a brief BEGIN IMMEDIATE lock held by another connection during startup", async () => {
    const dbPath = process.env.TOKENTRACE_DB!;
    const seed = new Database(dbPath);
    seed.pragma("journal_mode = WAL");
    seed.exec("CREATE TABLE lock_probe (id INTEGER PRIMARY KEY, note TEXT)");
    seed.close();

    const locker = spawn(
      process.execPath,
      [
        "-e",
        [
          "const Database = require('better-sqlite3');",
          "const db = new Database(process.argv[1]);",
          "db.exec('BEGIN IMMEDIATE');",
          "db.exec(\"INSERT INTO lock_probe (id, note) VALUES (1, 'committed')\");",
          "process.stdout.write('LOCKED\\n');",
          "setTimeout(() => { db.exec('COMMIT'); db.close(); }, 250);"
        ].join(" "),
        dbPath
      ],
      { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] }
    );

    const exitPromise = new Promise<void>((resolve, reject) => {
      let stderr = "";
      locker.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      locker.on("error", reject);
      locker.on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Lock holder exited with code ${code}: ${stderr}`));
      });
    });

    await new Promise<void>((resolve, reject) => {
      let output = "";
      locker.stdout.on("data", (chunk) => {
        output += String(chunk);
        if (output.includes("LOCKED")) resolve();
      });
      locker.on("error", reject);
      locker.on("exit", (code) => {
        if (!output.includes("LOCKED")) {
          reject(new Error(`Lock holder exited before locking (code ${code})`));
        }
      });
    });

    const { sqlite } = await import("@/src/db/client");
    activeSqlite = sqlite;
    const probe = sqlite.prepare("SELECT note FROM lock_probe WHERE id = 1").get() as { note: string } | undefined;
    expect(probe?.note).toBe("committed");
    await exitPromise;

    expect(String(sqlite.pragma("journal_mode", { simple: true })).toLowerCase()).toBe("wal");
    expect(Number(sqlite.pragma("busy_timeout", { simple: true }))).toBe(10000);
  });

  it("closes the handle and throws a contextualized error for a non-SQLite database file", async () => {
    const dbPath = process.env.TOKENTRACE_DB!;
    fs.writeFileSync(dbPath, "not a valid sqlite database file");

    const closeSpy = vi.spyOn(Database.prototype, "close");

    await expect(import("@/src/db/client")).rejects.toThrow(
      new RegExp(`Failed to initialize SQLite database at ${dbPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*not a valid SQLite database`, "i")
    );

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(() => fs.rmSync(tempDir, { recursive: true, force: true })).not.toThrow();
  });
});

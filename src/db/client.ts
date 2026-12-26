import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { applyMigrations } from "./migrate-core";
import { registerSqliteFunctions } from "./sqlite-functions";
import * as schema from "./schema";

const defaultDbPath = path.join(process.cwd(), ".tokentrace", "tokentrace.db");

function databaseUrlPath(value: string | undefined) {
  if (!value?.startsWith("file:")) return null;
  try {
    return fileURLToPath(value);
  } catch {
    return value.slice("file:".length);
  }
}

const dbPath = process.env.TOKENTRACE_DB ?? databaseUrlPath(process.env.DATABASE_URL) ?? defaultDbPath;

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const sqlite = new Database(dbPath);
try {
  sqlite.pragma("busy_timeout = 10000");
  if (String(sqlite.pragma("journal_mode", { simple: true })).toLowerCase() !== "wal") {
    sqlite.pragma("journal_mode = WAL");
  }
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("temp_store = MEMORY");
  sqlite.pragma("cache_size = -65536");
  sqlite.pragma("mmap_size = 268435456");
  sqlite.pragma("foreign_keys = ON");
  registerSqliteFunctions(sqlite);
  applyMigrations(sqlite);
} catch (error) {
  try {
    sqlite.close();
  } catch {
    // Ignore close errors while reporting the initialization failure.
  }
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  const hint =
    code === "SQLITE_CORRUPT" || code === "SQLITE_NOTADB"
      ? " The file may be corrupted or is not a valid SQLite database; back it up and remove or replace it before retrying."
      : "";
  throw new Error(`Failed to initialize SQLite database at ${dbPath}: ${message}${hint}`, { cause: error });
}

export const db = drizzle(sqlite, { schema });

export function getDatabasePath() {
  return dbPath;
}

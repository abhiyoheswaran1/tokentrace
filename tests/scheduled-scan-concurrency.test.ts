import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

let activeSqlite: SqliteDatabase | null = null;
const tempDirs: string[] = [];

async function loadModule() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-sched-concurrency-"));
  tempDirs.push(tempDir);
  const dbPath = path.join(tempDir, "tokentrace.db");
  process.env.TOKENTRACE_DB = dbPath;
  process.env.DATABASE_URL = `file:${dbPath}`;
  vi.resetModules();

  const scanModule = await import("@/src/ingestion/scan");
  const runScanSpy = vi.spyOn(scanModule, "runScan");

  const [{ runDueScheduledScan }, { saveAppSettings, getAppSettings }, dbClient] = await Promise.all([
    import("@/src/lib/scheduled-scan"),
    import("@/src/db/settings"),
    import("@/src/db/client")
  ]);
  activeSqlite = dbClient.sqlite;
  return { runDueScheduledScan, runScanSpy, saveAppSettings, getAppSettings, sqlite: dbClient.sqlite };
}

afterEach(async () => {
  activeSqlite?.close();
  activeSqlite = null;
  delete process.env.TOKENTRACE_DB;
  delete process.env.DATABASE_URL;
  vi.restoreAllMocks();
  vi.resetModules();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("runDueScheduledScan concurrency guard", () => {
  it("coalesces overlapping calls into a single scan run", async () => {
    const { runDueScheduledScan, runScanSpy, saveAppSettings, getAppSettings } = await loadModule();

    // Enable on-open scheduling so a never-scanned DB is due.
    const settings = getAppSettings();
    saveAppSettings({
      ...settings,
      scanSchedule: { ...settings.scanSchedule, mode: "on-open" }
    });

    // A gate the scan blocks on until we open it, so all overlapping callers
    // are guaranteed to be in-flight when we assert the call count.
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    runScanSpy.mockImplementation(async () => {
      await gate;
      return { filesScanned: 1, recordsImported: 1, warnings: [], errors: [] } as never;
    });

    // Fire three overlapping calls before the first scan resolves.
    const a = runDueScheduledScan();
    const b = runDueScheduledScan();
    const c = runDueScheduledScan();

    // Let microtasks settle so all three have entered the function, then
    // release the scan and await all callers.
    await Promise.resolve();
    openGate();
    const [ra, rb, rc] = await Promise.all([a, b, c]);

    // runScan must have been invoked exactly once despite three callers.
    expect(runScanSpy).toHaveBeenCalledTimes(1);
    expect(ra.ran).toBe(true);
    expect(rb.ran).toBe(true);
    expect(rc.ran).toBe(true);
  });

  it("allows a fresh scan after the in-flight one settles", async () => {
    const { runDueScheduledScan, runScanSpy, saveAppSettings, getAppSettings, sqlite } =
      await loadModule();
    const settings = getAppSettings();
    saveAppSettings({
      ...settings,
      scanSchedule: { ...settings.scanSchedule, mode: "on-open" }
    });

    // A realistic runScan records a scan_runs row, which is what the due-check
    // reads. Mock that side effect so the subsequent due-check sees a recent scan.
    runScanSpy.mockImplementation(async () => {
      sqlite
        .prepare(
          "INSERT INTO scan_runs (id, started_at, completed_at, files_scanned, records_imported) VALUES (?, ?, ?, 1, 1)"
        )
        .run(`run-${Date.now()}-${Math.random()}`, Date.now(), Date.now());
      return { filesScanned: 1, recordsImported: 1, warnings: [], errors: [] } as never;
    });

    // First call runs (DB never scanned -> due).
    const first = await runDueScheduledScan();
    expect(first.ran).toBe(true);
    expect(runScanSpy).toHaveBeenCalledTimes(1);

    // Guard has cleared, but on-open requires >5 min elapsed since the recorded
    // scan, so the next call is not due — proving the guard didn't permanently block.
    const second = await runDueScheduledScan();
    expect(second.ran).toBe(false);
    expect(runScanSpy).toHaveBeenCalledTimes(1);
  });

  it("preserves concurrent settings updates when runScan completes", async () => {
    const { runDueScheduledScan, runScanSpy, saveAppSettings, getAppSettings } = await loadModule();
    saveAppSettings({
      ...getAppSettings(),
      customFolders: ["/tmp/original"],
      scanSchedule: { ...getAppSettings().scanSchedule, mode: "on-open" }
    });

    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    runScanSpy.mockImplementation(async () => {
      await gate;
      return { filesScanned: 2, recordsImported: 3, warnings: [], errors: [] } as never;
    });

    const now = new Date("2026-05-19T12:00:00.000Z");
    const pending = runDueScheduledScan(now);
    await Promise.resolve();

    saveAppSettings({
      ...getAppSettings(),
      customFolders: ["/tmp/concurrent-update"],
      storeRawMessageContent: true,
      scanSchedule: { ...getAppSettings().scanSchedule, mode: "manual" }
    });

    openGate();
    const outcome = await pending;
    expect(outcome.ran).toBe(true);

    const saved = getAppSettings();
    expect(saved.customFolders).toEqual(["/tmp/concurrent-update"]);
    expect(saved.storeRawMessageContent).toBe(true);
    expect(saved.scanSchedule).toMatchObject({
      mode: "manual",
      lastScheduledScanAt: now.toISOString(),
      lastScheduledScanStatus: "success",
      lastScheduledScanMessage: "3 records imported"
    });
  });

  it("preserves concurrent settings updates when runScan throws", async () => {
    const { runDueScheduledScan, runScanSpy, saveAppSettings, getAppSettings } = await loadModule();
    saveAppSettings({
      ...getAppSettings(),
      customFolders: ["/tmp/original"],
      scanSchedule: { ...getAppSettings().scanSchedule, mode: "hourly" }
    });

    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    runScanSpy.mockImplementation(async () => {
      await gate;
      throw new Error("disk unavailable");
    });

    const now = new Date("2026-05-19T12:00:00.000Z");
    const pending = runDueScheduledScan(now);
    await Promise.resolve();

    saveAppSettings({
      ...getAppSettings(),
      customFolders: ["/tmp/updated-during-failure"],
      scanSchedule: { ...getAppSettings().scanSchedule, mode: "manual" }
    });

    openGate();
    const outcome = await pending;
    expect(outcome).toMatchObject({
      ran: true,
      summary: {
        headline: "Scheduled scan failed",
        tone: "destructive"
      }
    });

    const saved = getAppSettings();
    expect(saved.customFolders).toEqual(["/tmp/updated-during-failure"]);
    expect(saved.scanSchedule).toMatchObject({
      mode: "manual",
      lastScheduledScanAt: now.toISOString(),
      lastScheduledScanStatus: "failed",
      lastScheduledScanMessage: "disk unavailable"
    });
  });

  it("respects hourly and daily cooldowns when a scan fails before writing scan_runs", async () => {
    const { runDueScheduledScan, runScanSpy, saveAppSettings, getAppSettings } = await loadModule();
    saveAppSettings({
      ...getAppSettings(),
      scanSchedule: { ...getAppSettings().scanSchedule, mode: "hourly" }
    });

    runScanSpy.mockRejectedValue(new Error("pre-insert failure"));

    const t0 = new Date("2026-05-19T12:00:00.000Z");
    const first = await runDueScheduledScan(t0);
    expect(first.ran).toBe(true);
    expect(runScanSpy).toHaveBeenCalledTimes(1);

    const withinHour = await runDueScheduledScan(new Date("2026-05-19T12:30:00.000Z"));
    expect(withinHour.ran).toBe(false);
    expect(runScanSpy).toHaveBeenCalledTimes(1);

    const afterHour = await runDueScheduledScan(new Date("2026-05-19T13:01:00.000Z"));
    expect(afterHour.ran).toBe(true);
    expect(runScanSpy).toHaveBeenCalledTimes(2);

    saveAppSettings({
      ...getAppSettings(),
      scanSchedule: { ...getAppSettings().scanSchedule, mode: "daily" }
    });

    const withinDay = await runDueScheduledScan(new Date("2026-05-20T12:00:00.000Z"));
    expect(withinDay.ran).toBe(false);
    expect(runScanSpy).toHaveBeenCalledTimes(2);

    const afterDay = await runDueScheduledScan(new Date("2026-05-20T13:02:00.000Z"));
    expect(afterDay.ran).toBe(true);
    expect(runScanSpy).toHaveBeenCalledTimes(3);
  });

  it("does not run scheduled and manual scans concurrently", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-sched-manual-"));
    tempDirs.push(tempDir);
    const dbPath = path.join(tempDir, "tokentrace.db");
    const scanDir = path.join(tempDir, "logs");
    await fs.mkdir(scanDir, { recursive: true });
    process.env.TOKENTRACE_DB = dbPath;
    process.env.DATABASE_URL = `file:${dbPath}`;
    vi.resetModules();

    const discoveryModule = await import("@/src/ingestion/discovery");
    let activeDiscoveries = 0;
    let maxConcurrentDiscoveries = 0;
    let openGate: () => void = () => {};
    let gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let signalStarted: () => void = () => {};
    let started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const discoverSpy = vi
      .spyOn(discoveryModule, "discoverFilesWithIgnored")
      .mockImplementation(async () => {
        activeDiscoveries += 1;
        maxConcurrentDiscoveries = Math.max(maxConcurrentDiscoveries, activeDiscoveries);
        signalStarted();
        try {
          await gate;
          return { candidates: [], ignored: [] };
        } finally {
          activeDiscoveries -= 1;
        }
      });

    const [{ runScan }, { runDueScheduledScan }, { saveAppSettings, getAppSettings }, dbClient] =
      await Promise.all([
        import("@/src/ingestion/scan"),
        import("@/src/lib/scheduled-scan"),
        import("@/src/db/settings"),
        import("@/src/db/client")
      ]);
    activeSqlite = dbClient.sqlite;

    saveAppSettings({
      ...getAppSettings(),
      customFolders: [scanDir],
      scanSchedule: { ...getAppSettings().scanSchedule, mode: "on-open" }
    });

    // Direction 1: manual scan starts first -> scheduled scan skips immediately.
    const manualFirst = runScan({ folders: [scanDir], includeDefaults: false });
    await started;
    const skippedScheduled = await runDueScheduledScan(new Date(Date.now() + 10 * 60 * 1000));
    expect(skippedScheduled).toEqual({ ran: false, summary: null });
    openGate();
    await manualFirst;
    expect(discoverSpy).toHaveBeenCalledTimes(1);
    expect(maxConcurrentDiscoveries).toBe(1);

    // Direction 2: scheduled scan starts first -> manual scan waits instead of overlapping.
    gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const scheduledFirst = runDueScheduledScan(new Date(Date.now() + 10 * 60 * 1000));
    await started;
    const manualSecond = runScan({ folders: [scanDir], includeDefaults: false });
    await Promise.resolve();
    expect(activeDiscoveries).toBe(1);
    openGate();
    const [scheduledOutcome] = await Promise.all([scheduledFirst, manualSecond]);
    expect(scheduledOutcome.ran).toBe(true);
    expect(discoverSpy).toHaveBeenCalledTimes(3);
    expect(maxConcurrentDiscoveries).toBe(1);
  });
});

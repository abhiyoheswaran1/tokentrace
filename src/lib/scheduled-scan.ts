import { prepareCached } from "@/src/db/prepared";
import { getAppSettings, saveAppSettings } from "@/src/db/settings";
import { isScanInFlight, runScan } from "@/src/ingestion/scan";
import { isScanDue, summarizeScheduledScanResult } from "@/src/lib/scan-schedule";

function parseValidDate(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function latestScanDate() {
  const row = prepareCached(
    "SELECT COALESCE(completed_at, started_at) AS scanAt FROM scan_runs ORDER BY started_at DESC LIMIT 1"
  ).get() as { scanAt: number | null } | undefined;
  if (typeof row?.scanAt !== "number" || !Number.isFinite(row.scanAt)) return null;
  const date = new Date(row.scanAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

function latestKnownScanDate(lastScheduledScanAt?: string | null) {
  const dbDate = latestScanDate();
  const scheduledDate = parseValidDate(lastScheduledScanAt);
  if (!dbDate) return scheduledDate;
  if (!scheduledDate) return dbDate;
  return scheduledDate.getTime() > dbDate.getTime() ? scheduledDate : dbDate;
}

function persistScheduledScanStatus(
  timestamp: string,
  status: "success" | "warning" | "failed",
  message: string
) {
  const latestSettings = getAppSettings();
  saveAppSettings({
    ...latestSettings,
    scanSchedule: {
      ...latestSettings.scanSchedule,
      lastScheduledScanAt: timestamp,
      lastScheduledScanStatus: status,
      lastScheduledScanMessage: message
    }
  });
}

type ScheduledScanOutcome = Awaited<ReturnType<typeof runScheduledScan>>;

// The dashboard fires runDueScheduledScan() on every overview page load. Two
// overlapping loads (a second tab, a quick refresh, prefetch) would otherwise
// both pass the due-check and both call runScan(), producing duplicate scan
// runs and wasted work. The Next.js server is a single process, so a
// module-scoped promise guard coalesces concurrent callers into one scan.
let inFlightScheduledScan: Promise<ScheduledScanOutcome> | null = null;

export function runDueScheduledScan(now = new Date()): Promise<ScheduledScanOutcome> {
  if (inFlightScheduledScan) return inFlightScheduledScan;
  if (isScanInFlight()) {
    return Promise.resolve({
      ran: false,
      summary: null
    });
  }
  inFlightScheduledScan = runScheduledScan(now).finally(() => {
    inFlightScheduledScan = null;
  });
  return inFlightScheduledScan;
}

async function runScheduledScan(now: Date) {
  const settings = getAppSettings();
  if (!isScanDue(settings.scanSchedule, latestKnownScanDate(settings.scanSchedule.lastScheduledScanAt), now)) {
    return {
      ran: false,
      summary: null
    };
  }

  try {
    const result = await runScan();
    const summary = summarizeScheduledScanResult(result);
    persistScheduledScanStatus(
      now.toISOString(),
      summary.tone === "destructive" ? "failed" : summary.tone === "warning" ? "warning" : "success",
      summary.headline
    );
    return {
      ran: true,
      summary
    };
  } catch (error) {
    persistScheduledScanStatus(
      now.toISOString(),
      "failed",
      error instanceof Error ? error.message : "Scheduled scan failed."
    );
    return {
      ran: true,
      summary: {
        headline: "Scheduled scan failed",
        tone: "destructive" as const,
        nextAction: "Open Scan Health" as const
      }
    };
  }
}

import os from "node:os";
import path from "node:path";
import { normalizeImportProfiles, type ImportProfile } from "@/src/lib/import-profiles";
import { normalizeScanSchedule, type ScanSchedule } from "@/src/lib/scan-schedule";
import { db, sqlite } from "./client";
import { settings } from "./schema";

export type AppSettings = {
  customFolders: string[];
  storeRawMessageContent: boolean;
  usageGuardrails: UsageGuardrails;
  importProfiles: ImportProfile[];
  scanSchedule: ScanSchedule;
};

export type UsageGuardrails = {
  monthlyCostLimitUsd: number | null;
  monthlyTokenLimit: number | null;
  scoped: ScopedUsageGuardrail[];
};

export type ScopedUsageGuardrail = {
  id: string;
  scope: "project" | "model" | "tool";
  name: string;
  monthlyCostLimitUsd: number | null;
  monthlyTokenLimit: number | null;
  warningThreshold: number;
};

function defaultUsageGuardrails(): UsageGuardrails {
  return {
    monthlyCostLimitUsd: null,
    monthlyTokenLimit: null,
    scoped: []
  };
}

function defaultAppSettings(): AppSettings {
  return {
    customFolders: [],
    storeRawMessageContent: false,
    usageGuardrails: defaultUsageGuardrails(),
    importProfiles: normalizeImportProfiles(null),
    scanSchedule: normalizeScanSchedule(null)
  };
}

function normalizeCustomFolders(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const home = os.homedir();
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.includes("\0")) continue;
    const expanded =
      trimmed === "~"
        ? home
        : trimmed.startsWith("~/")
          ? path.join(home, trimmed.slice(2))
          : trimmed;
    if (!path.isAbsolute(expanded)) continue;
    const resolved = path.resolve(expanded);
    if (path.parse(resolved).root === resolved) continue;
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    normalized.push(resolved);
  }

  return normalized;
}

function positiveLimit(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function normalizeUsageGuardrails(value: unknown): UsageGuardrails {
  if (!value || typeof value !== "object") return defaultUsageGuardrails();
  const candidate = value as Partial<UsageGuardrails>;
  return {
    monthlyCostLimitUsd: positiveLimit(candidate.monthlyCostLimitUsd),
    monthlyTokenLimit: positiveLimit(candidate.monthlyTokenLimit),
    scoped: normalizeScopedUsageGuardrails(candidate.scoped)
  };
}

function normalizeScope(value: unknown): ScopedUsageGuardrail["scope"] | null {
  if (value === "project" || value === "model" || value === "tool") return value;
  return null;
}

function normalizeWarningThreshold(value: unknown) {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : 0.8;
  if (!Number.isFinite(parsed)) return 0.8;
  return Math.min(0.99, Math.max(0.1, parsed));
}

function normalizeScopedUsageGuardrails(value: unknown): ScopedUsageGuardrail[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item, index) => {
      const scope = normalizeScope(item.scope);
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!scope || !name) return null;
      const id =
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : `${scope}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || index}`;
      return {
        id,
        scope,
        name: name.slice(0, 120),
        monthlyCostLimitUsd: positiveLimit(item.monthlyCostLimitUsd),
        monthlyTokenLimit: positiveLimit(item.monthlyTokenLimit),
        warningThreshold: normalizeWarningThreshold(item.warningThreshold)
      };
    })
    .filter((item): item is ScopedUsageGuardrail => Boolean(item))
    .slice(0, 100);
}

function normalizeSettings(value: unknown): AppSettings {
  if (!value || typeof value !== "object") return defaultAppSettings();
  const candidate = value as Partial<AppSettings>;
  return {
    customFolders: normalizeCustomFolders(candidate.customFolders),
    storeRawMessageContent: candidate.storeRawMessageContent === true,
    usageGuardrails: normalizeUsageGuardrails(candidate.usageGuardrails),
    importProfiles: normalizeImportProfiles(candidate.importProfiles),
    scanSchedule: normalizeScanSchedule(candidate.scanSchedule)
  };
}

export function getAppSettings(): AppSettings {
  const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get("app") as
    | { value: unknown }
    | undefined;
  if (!row || typeof row.value !== "string") return defaultAppSettings();
  try {
    return normalizeSettings(JSON.parse(row.value));
  } catch (error) {
    if (error instanceof SyntaxError) return defaultAppSettings();
    throw error;
  }
}

export function saveAppSettings(nextSettings: AppSettings) {
  const normalized = normalizeSettings(nextSettings);
  db.insert(settings)
    .values({
      key: "app",
      value: normalized,
      updatedAt: new Date()
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        value: normalized,
        updatedAt: new Date()
      }
    })
    .run();
  return normalized;
}

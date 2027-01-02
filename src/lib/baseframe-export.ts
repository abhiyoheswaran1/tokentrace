import fs from "node:fs/promises";
import path from "node:path";
import type {
  ModelAnalyticsRow,
  SummaryMetrics,
  ToolComparisonRow
} from "@/src/lib/analytics-types";

export const BASEFRAME_COST_SUMMARY_SCHEMA = "1.0";
export const BASEFRAME_COST_SUMMARY_KIND = "baseframe-cost-summary";
export const DEFAULT_BASEFRAME_COST_EXPORT_PATH = ".baseframe/cost-summary.json";

export type ExportCliOptions = {
  baseframe: boolean;
  outPath: string;
  stdout: boolean;
  json: boolean;
  since: string | null;
  project: string | null;
  help: boolean;
};

export type BaseframeCostSummaryV1 = {
  schemaVersion: typeof BASEFRAME_COST_SUMMARY_SCHEMA;
  kind: typeof BASEFRAME_COST_SUMMARY_KIND;
  producer: {
    name: "tokentrace";
    version: string;
  };
  generatedAt: string;
  scope: {
    label: string;
    project: string | null;
  };
  totals: {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    reasoningTokens: number;
    totalCostUsd: number;
    exactCostUsd: number;
    estimatedCostUsd: number;
    sessions: number;
    interactions: number;
    unknownCostInteractions: number;
  };
  byTool: Array<{
    tool: string;
    sessions: number;
    interactions: number;
    totalTokens: number;
    totalCostUsd: number;
  }>;
  byModel: Array<{
    provider: string;
    model: string;
    interactions: number;
    totalTokens: number;
    totalCostUsd: number;
  }>;
};

export function exportUsage(): string {
  return `Usage: tokentrace export --baseframe [--out <path>] [--stdout] [--json] [--since <window>] [--project <name>]

Options:
  --baseframe         Emit a metadata-only Baseframe cost summary JSON artifact
  --out <path>        Output file path (default: ${DEFAULT_BASEFRAME_COST_EXPORT_PATH})
  --stdout            Print JSON to stdout instead of writing a file
  --json              Print JSON to stdout after writing the file
  --since <window>    Time window filter (e.g. 7d, 30d, today, month)
  --project <name>    Filter to a single project name
  -h, --help          Print export help`;
}

function readFlagValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined || value.trim().length === 0 || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value.trim();
}

export function parseExportArgs(args: readonly string[]): ExportCliOptions {
  const options: ExportCliOptions = {
    baseframe: false,
    outPath: DEFAULT_BASEFRAME_COST_EXPORT_PATH,
    stdout: false,
    json: false,
    since: null,
    project: null,
    help: false
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--baseframe") {
      options.baseframe = true;
      continue;
    }
    if (arg === "--stdout") {
      options.stdout = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (arg === "--out") {
      options.outPath = readFlagValue(args, index, "--out");
      index += 1;
      continue;
    }
    if (arg === "--since") {
      options.since = readFlagValue(args, index, "--since");
      index += 1;
      continue;
    }
    if (arg === "--project") {
      options.project = readFlagValue(args, index, "--project");
      index += 1;
      continue;
    }
    throw new Error(`Unknown export option: ${arg}`);
  }

  return options;
}

function safeNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function roundUsd(value: number): number {
  return Math.round(safeNumber(value) * 1_000_000) / 1_000_000;
}

export function buildBaseframeCostSummary(input: {
  summary: Pick<
    SummaryMetrics,
    | "totalTokens"
    | "inputTokens"
    | "outputTokens"
    | "cachedTokens"
    | "reasoningTokens"
    | "totalCost"
    | "exactCost"
    | "estimatedCost"
    | "sessions"
    | "interactions"
    | "unknownCostInteractions"
  >;
  tools: readonly Pick<
    ToolComparisonRow,
    "tool" | "sessions" | "interactions" | "totalTokens" | "cost"
  >[];
  models: readonly Pick<
    ModelAnalyticsRow,
    "provider" | "model" | "interactions" | "totalTokens" | "cost"
  >[];
  scope: {
    label: string;
    project?: string | null;
  };
  producerVersion: string;
  generatedAt?: Date;
}): BaseframeCostSummaryV1 {
  const generatedAt = (input.generatedAt ?? new Date()).toISOString();
  return {
    schemaVersion: BASEFRAME_COST_SUMMARY_SCHEMA,
    kind: BASEFRAME_COST_SUMMARY_KIND,
    producer: {
      name: "tokentrace",
      version: input.producerVersion
    },
    generatedAt,
    scope: {
      label: input.scope.label,
      project: input.scope.project ?? null
    },
    totals: {
      totalTokens: Math.max(0, Math.round(safeNumber(input.summary.totalTokens))),
      inputTokens: Math.max(0, Math.round(safeNumber(input.summary.inputTokens))),
      outputTokens: Math.max(0, Math.round(safeNumber(input.summary.outputTokens))),
      cachedTokens: Math.max(0, Math.round(safeNumber(input.summary.cachedTokens))),
      reasoningTokens: Math.max(0, Math.round(safeNumber(input.summary.reasoningTokens))),
      totalCostUsd: Math.max(0, roundUsd(input.summary.totalCost)),
      exactCostUsd: Math.max(0, roundUsd(input.summary.exactCost)),
      estimatedCostUsd: Math.max(0, roundUsd(input.summary.estimatedCost)),
      sessions: Math.max(0, Math.round(safeNumber(input.summary.sessions))),
      interactions: Math.max(0, Math.round(safeNumber(input.summary.interactions))),
      unknownCostInteractions: Math.max(
        0,
        Math.round(safeNumber(input.summary.unknownCostInteractions))
      )
    },
    byTool: [...input.tools]
      .map((row) => ({
        tool: row.tool,
        sessions: Math.max(0, Math.round(safeNumber(row.sessions))),
        interactions: Math.max(0, Math.round(safeNumber(row.interactions))),
        totalTokens: Math.max(0, Math.round(safeNumber(row.totalTokens))),
        totalCostUsd: Math.max(0, roundUsd(row.cost))
      }))
      .sort((a, b) => b.totalCostUsd - a.totalCostUsd || b.totalTokens - a.totalTokens),
    byModel: [...input.models]
      .map((row) => ({
        provider: row.provider,
        model: row.model,
        interactions: Math.max(0, Math.round(safeNumber(row.interactions))),
        totalTokens: Math.max(0, Math.round(safeNumber(row.totalTokens))),
        totalCostUsd: Math.max(0, roundUsd(row.cost))
      }))
      .sort((a, b) => b.totalCostUsd - a.totalCostUsd || b.totalTokens - a.totalTokens)
  };
}

export async function writeBaseframeCostSummary(
  outPath: string,
  payload: BaseframeCostSummaryV1,
  baseDir: string = process.cwd()
): Promise<string> {
  const resolved = path.isAbsolute(outPath) ? outPath : path.resolve(baseDir, outPath);
  if (resolved.includes("\0")) {
    throw new Error("Output path must not contain NUL bytes.");
  }
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return resolved;
}

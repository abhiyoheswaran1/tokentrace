import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agentGuide } from "@/src/lib/mcp/agent-guide";
import { HumanConfirmationError, parseToolResponse, toolError, toolResult } from "@/src/lib/mcp/envelope";
import { mcpTools } from "@/src/lib/mcp/tools";
import { protocolVersion, registryName } from "@/src/lib/mcp/types";

export { mcpTools } from "@/src/lib/mcp/tools";

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
};

type ToolCallParams = {
  name?: string;
  arguments?: Record<string, unknown>;
};

class McpValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpValidationError";
  }
}

class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpToolError";
  }
}

const HOST_PATH_PATTERN = /(?:\/(?:Users|home|var|tmp|private|etc|root|opt|usr|lib|bin|proc|sys)\/|[A-Za-z]:\\)/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeErrorMessage(message: string): string {
  const firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (
    !firstLine ||
    firstLine.includes("\t") ||
    /\bat\s+[^\s(]+\s+\([^)]+:\d+:\d+\)/.test(firstLine) ||
    /\bat\s+[^:\s]+:\d+:\d+/.test(firstLine) ||
    /SQLITE_/i.test(firstLine) ||
    /\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ELOOP|MODULE_NOT_FOUND)\b/.test(firstLine) ||
    HOST_PATH_PATTERN.test(firstLine)
  ) {
    return "TokenTrace MCP tool failed due to an internal error.";
  }
  return firstLine.length > 300 ? `${firstLine.slice(0, 297)}...` : firstLine;
}

function toSafeToolError(error: unknown) {
  if (error instanceof HumanConfirmationError) {
    return toolError(error);
  }
  if (error instanceof McpValidationError || error instanceof McpToolError) {
    return toolError(new Error(sanitizeErrorMessage(error.message)));
  }
  return toolError(new Error("TokenTrace MCP tool failed due to an internal error."));
}

function runParser<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new McpValidationError(error instanceof Error ? error.message : String(error));
  }
}

function resolvePackageRoot(): string {
  const start = path.dirname(fileURLToPath(import.meta.url));
  let current = start;
  for (let depth = 0; depth < 5; depth += 1) {
    const candidatePkg = path.join(current, "package.json");
    const candidateBin = path.join(current, "bin", "tokentrace.js");
    if (fs.existsSync(candidatePkg) && fs.existsSync(candidateBin)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

function packageVersion() {
  try {
    const packageJson = JSON.parse(fs.readFileSync(path.join(resolvePackageRoot(), "package.json"), "utf8"));
    return typeof packageJson.version === "string" ? packageJson.version : "unknown";
  } catch {
    return "unknown";
  }
}

function jsonRpcResponse(id: JsonRpcId | undefined, result: unknown) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    result
  };
}

export function jsonRpcError(id: JsonRpcId | undefined, code: number, message: string) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message }
  };
}

// get_report is the only tool still served by spawning the CLI: its JSON and
// Markdown payloads are composed inline in scripts/report.ts (owned elsewhere),
// so there is no shared lib function to call yet. Every other tool calls the
// same src/lib functions the CLI runtime scripts call.
function command(args: string[]) {
  const bin = path.join(resolvePackageRoot(), "bin", "tokentrace.js");
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      BASEFRAME_NO_WORK_HINT: "1"
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024
  });

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") {
      throw new McpToolError("TokenTrace report command timed out.");
    }
    throw new McpToolError("Failed to execute TokenTrace report command.");
  }
  if (result.status !== 0) {
    throw new McpToolError(`TokenTrace report command failed with exit code ${result.status ?? "unknown"}.`);
  }
  return result.stdout;
}

function optionalStringArg(args: Record<string, unknown>, key: string, toolName: string): string | null {
  const value = args[key];
  if (value === undefined) return null;
  if (typeof value !== "string" || !value.trim()) {
    throw new McpValidationError(`${toolName} ${key} must be a non-empty string.`);
  }
  return value.trim();
}

function requiredStringArg(args: Record<string, unknown>, key: string, toolName: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new McpValidationError(`${toolName} requires a non-empty string ${key} argument.`);
  }
  return value.trim();
}

function optionalIntegerArg(args: Record<string, unknown>, key: string, toolName: string): number | null {
  const value = args[key];
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new McpValidationError(`${toolName} ${key} must be an integer.`);
  }
  return value;
}

function optionalFiniteNumberArg(args: Record<string, unknown>, key: string, toolName: string): number | null {
  const value = args[key];
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new McpValidationError(`${toolName} ${key} must be a finite number.`);
  }
  return value;
}

function validateReportFormat(value: unknown): "markdown" | "json" {
  if (value === undefined) return "markdown";
  if (value === "markdown" || value === "json") return value;
  throw new McpValidationError('get_report format must be "markdown" or "json".');
}

function validateReportSince(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !value.trim()) {
    throw new McpValidationError(
      "get_report since must be a non-empty string (last-scan, yesterday, or YYYY-MM-DD)."
    );
  }
  const trimmed = value.trim();
  if (trimmed.startsWith("-")) {
    throw new McpValidationError("get_report since must not start with '-'.");
  }
  const lower = trimmed.toLowerCase();
  if (lower === "last-scan" || lower === "yesterday") {
    return lower;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split("-").map(Number);
    if (year !== undefined && month !== undefined && day !== undefined) {
      const parsed = new Date(year, month - 1, day);
      if (
        !Number.isNaN(parsed.getTime()) &&
        parsed.getFullYear() === year &&
        parsed.getMonth() === month - 1 &&
        parsed.getDate() === day
      ) {
        return trimmed;
      }
    }
  }
  throw new McpValidationError(
    "get_report since must be last-scan, yesterday, or a valid YYYY-MM-DD date."
  );
}

function queryUsageArgs(args: Record<string, unknown>) {
  const cliArgs: string[] = ["query"];
  const groupBy = requiredStringArg(args, "groupBy", "query_usage");
  const metric = requiredStringArg(args, "metric", "query_usage");
  cliArgs.push("--group-by", groupBy, "--metric", metric);

  if (args.range !== undefined) {
    if (!isPlainObject(args.range)) {
      throw new McpValidationError("query_usage range must be a plain object.");
    }
    const preset = optionalStringArg(args.range, "preset", "query_usage range");
    const from = optionalStringArg(args.range, "from", "query_usage range");
    const to = optionalStringArg(args.range, "to", "query_usage range");
    if (preset) cliArgs.push("--range", preset);
    if (from) cliArgs.push("--from", from);
    if (to) cliArgs.push("--to", to);
  }

  if (args.filters !== undefined) {
    if (!isPlainObject(args.filters)) {
      throw new McpValidationError("query_usage filters must be a plain object.");
    }
    const model = optionalStringArg(args.filters, "model", "query_usage filters");
    const project = optionalStringArg(args.filters, "project", "query_usage filters");
    const tool = optionalStringArg(args.filters, "tool", "query_usage filters");
    if (model) cliArgs.push("--model", model);
    if (project) cliArgs.push("--project", project);
    if (tool) cliArgs.push("--tool", tool);
  }

  const topN = optionalIntegerArg(args, "topN", "query_usage");
  if (topN !== null) {
    cliArgs.push(`--top=${topN}`);
  }
  const sort = optionalStringArg(args, "sort", "query_usage");
  if (sort) cliArgs.push(`--sort=${sort}`);
  cliArgs.push("--json");
  return cliArgs;
}

function isWithinRoot(target: string, root: string): boolean {
  if (target === root) return true;
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function realpathWithNearestAncestor(target: string, depth = 0): Promise<string> {
  if (depth > 40) {
    throw new McpValidationError("run_scan folder contains too many symbolic links.");
  }
  const resolved = path.resolve(target);
  const trailing: string[] = [];
  let current = resolved;

  while (true) {
    try {
      const real = await fsPromises.realpath(current);
      return trailing.length ? path.join(real, ...trailing.reverse()) : real;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw new McpValidationError("run_scan folder could not be resolved safely.");
      }
      try {
        const stat = await fsPromises.lstat(current);
        if (stat.isSymbolicLink()) {
          const linkTarget = await fsPromises.readlink(current);
          const resolvedLink = path.resolve(path.dirname(current), linkTarget);
          const realLink = await realpathWithNearestAncestor(resolvedLink, depth + 1);
          return trailing.length ? path.join(realLink, ...trailing.reverse()) : realLink;
        }
      } catch (linkError) {
        if (linkError instanceof McpValidationError) throw linkError;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

async function getAllowedScanRoots(): Promise<string[]> {
  const { expandHome } = await import("@/src/ingestion/discovery");
  let customFolders: string[] = [];
  try {
    const { getAppSettings } = await import("@/src/db/settings");
    customFolders = getAppSettings().customFolders;
  } catch {
    customFolders = [];
  }

  const candidates = [
    os.homedir(),
    os.tmpdir(),
    process.cwd(),
    ...customFolders.map((folder) => expandHome(folder.trim()))
  ].filter(Boolean);

  const resolved = await Promise.all(
    candidates.map((root) => realpathWithNearestAncestor(root).catch(() => null))
  );
  return Array.from(new Set(resolved.filter((root): root is string => Boolean(root))));
}

async function validateScanFolders(folders: string[]): Promise<string[]> {
  if (!folders.length) return [];
  const { expandHome } = await import("@/src/ingestion/discovery");
  const roots = await getAllowedScanRoots();
  const validated: string[] = [];

  for (const folder of folders) {
    const realTarget = await realpathWithNearestAncestor(expandHome(folder));
    if (!roots.some((root) => isWithinRoot(realTarget, root))) {
      throw new McpValidationError(
        "run_scan folder is outside allowed directories (home, temp, current working directory, or configured custom folders)."
      );
    }
    validated.push(realTarget);
  }

  return validated;
}

function scanOptions(args: Record<string, unknown>) {
  if (args.confirmLocalScan !== true) {
    throw new HumanConfirmationError(
      "run_scan requires confirmLocalScan=true to acknowledge local file reads and local database writes."
    );
  }
  if (args.force !== undefined && typeof args.force !== "boolean") {
    throw new McpValidationError("run_scan force must be a boolean.");
  }

  const folders: string[] = [];
  if (args.folders !== undefined) {
    if (!Array.isArray(args.folders)) {
      throw new McpValidationError("run_scan folders must be an array of non-empty strings.");
    }
    for (const folder of args.folders) {
      if (typeof folder !== "string" || !folder.trim()) {
        throw new McpValidationError("run_scan folders must be non-empty strings.");
      }
      if (folder.includes("\0")) {
        throw new McpValidationError("run_scan folders must not contain null bytes.");
      }
      folders.push(folder.trim());
    }
  }
  return { force: args.force === true, folders };
}

async function callTool(params: ToolCallParams) {
  try {
    if (typeof params.name !== "string" || !params.name.trim()) {
      throw new McpValidationError("tools/call requires a non-empty string params.name.");
    }
    if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
      throw new McpValidationError("tools/call params.arguments must be a plain object.");
    }
    const toolName = params.name.trim();
    const args = params.arguments ?? {};

    if (toolName === "get_agent_guide") {
      return toolResult(agentGuide(), {
        summary: "Returned the recommended TokenTrace MCP operating loop for agents.",
        confidence: "high",
        nextActions: [
          "Call get_preflight before starting or continuing a potentially expensive agent run.",
          "Call get_status to inspect the current local usage snapshot.",
          "Call run_doctor before reporting data quality, parser trust, or cost confidence.",
          "Call get_evidence before making numeric usage or cost claims."
        ],
        warnings: [],
        evidence: [
          {
            label: "MCP registry server name",
            tool: registryName
          },
          {
            label: "Local stdio command",
            command: ["tokentrace", "mcp"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_capabilities") {
      const { buildAgentDiscoveryManifest } = await import("@/src/lib/agent-discovery");
      return toolResult(buildAgentDiscoveryManifest({ version: packageVersion() }), {
        summary: "Returned the TokenTrace agent discovery manifest.",
        confidence: "high",
        nextActions: [
          "Call get_status for the current local usage snapshot.",
          "Call run_doctor before making trust or cost-confidence claims."
        ],
        warnings: [],
        evidence: [
          {
            label: "Agent discovery manifest",
            command: ["tokentrace", "agent", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_status") {
      const { getLiveStatusSnapshot } = await import("@/src/lib/live-status");
      return toolResult(getLiveStatusSnapshot({ sourceFile: null }), {
        summary: "Returned the current local TokenTrace status snapshot.",
        confidence: "medium",
        nextActions: [
          "Call run_doctor to validate freshness, parser trust, and repair recommendations.",
          "Call get_evidence before reporting totals."
        ],
        warnings: ["Status reflects the current local database; run_scan is needed only when the human expects a refresh."],
        evidence: [
          {
            label: "Local status JSON",
            command: ["tokentrace", "status", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_preflight") {
      const { buildPreflightReportSnapshot } = await import("@/src/lib/preflight");
      return toolResult(await buildPreflightReportSnapshot(), {
        summary: "Returned the local TokenTrace preflight decision for the next agent run.",
        confidence: "high",
        nextActions: [
          "Follow the preflight nextActions before starting a long or expensive agent run.",
          "Call run_doctor or get_evidence when the preflight finding asks for deeper proof."
        ],
        warnings: [],
        evidence: [
          {
            label: "Local preflight JSON",
            command: ["tokentrace", "preflight", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "run_doctor") {
      const { buildDoctorReportSnapshot } = await import("@/src/lib/doctor");
      return toolResult(await buildDoctorReportSnapshot(), {
        summary: "Returned Scan Health, parser trust, source coverage, and repair recommendations.",
        confidence: "high",
        nextActions: [
          "Call get_repair_queue if doctor reports unknown-cost or model-rate gaps.",
          "Call get_evidence before making token, cost, or session claims."
        ],
        warnings: [],
        evidence: [
          {
            label: "Scan Health JSON",
            command: ["tokentrace", "doctor", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_evidence") {
      const metric = optionalStringArg(args, "metric", "get_evidence");
      const { evidenceMetrics, parseEvidenceMetric } = await import("@/src/lib/evidence/metrics");
      if (metric && !evidenceMetrics.includes(metric as (typeof evidenceMetrics)[number])) {
        throw new McpValidationError(`Invalid evidence metric: ${metric}`);
      }
      const { buildEvidenceReport } = await import("@/src/lib/evidence-trail");
      return toolResult(buildEvidenceReport({ metric: runParser(() => parseEvidenceMetric(metric ?? undefined)) }), {
        summary: `Returned TokenTrace evidence${metric ? ` for ${metric}` : ""}.`,
        confidence: "high",
        nextActions: [
          "Use the evidence totals and confidence labels when reporting usage.",
          "Call get_repair_queue if the evidence shows unknown cost."
        ],
        warnings: [],
        evidence: [
          {
            label: "Metric evidence JSON",
            command: metric ? ["tokentrace", "evidence", "--json", `--metric=${metric}`] : ["tokentrace", "evidence", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_repair_queue") {
      const { buildUnknownCostRepairReport } = await import("@/src/lib/unknown-cost-repair");
      return toolResult(buildUnknownCostRepairReport(), {
        summary: "Returned the unknown-cost repair queue.",
        confidence: "high",
        nextActions: [
          "Use the top repair cause and next best repair before making cost claims.",
          "Call get_evidence with metric=unknown-cost for source-backed details."
        ],
        warnings: [],
        evidence: [
          {
            label: "Unknown-cost repair queue",
            command: ["tokentrace", "repair", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_handoff") {
      const { buildHandoffEnvelope } = await import("@/src/lib/handoff");
      return toolResult(buildHandoffEnvelope(), {
        summary: "Returned the tokentrace.handoff.v1 envelope for the next agent.",
        confidence: "high",
        nextActions: [
          "Read suggestedNextActions for the recommended local commands.",
          "Call get_evidence before quoting any numeric claim from the envelope."
        ],
        warnings: [],
        evidence: [
          {
            label: "Agent handoff envelope",
            command: ["tokentrace", "agent", "--handoff", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_report") {
      const format = validateReportFormat(args.format);
      const since = validateReportSince(args.since);
      const cliArgs = ["report", format === "json" ? "--json" : "--markdown"];
      if (since) cliArgs.push("--since", since);
      const output = command(cliArgs);
      let data: unknown;
      if (format === "json") {
        try {
          data = JSON.parse(output);
        } catch {
          throw new McpToolError("TokenTrace report command returned invalid JSON.");
        }
      } else {
        data = { format: "markdown", report: output.trimEnd() };
      }
      return toolResult(data, {
        summary: `Returned a local TokenTrace ${format === "json" ? "JSON" : "Markdown"} report.`,
        confidence: "high",
        nextActions: [
          "Use this report for handoffs after checking Scan Health.",
          "Call get_evidence for any numeric claim that needs source details."
        ],
        warnings: [],
        evidence: [
          {
            label: "Local report",
            command: cliArgs
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "run_scan") {
      const options = scanOptions(args);
      const folders = await validateScanFolders(options.folders);
      const { executeScanRun } = await import("@/src/lib/scan-cli");
      return toolResult(await executeScanRun({ force: options.force, folders, surface: "mcp" }), {
        summary: "Local scan completed after explicit confirmation.",
        confidence: "high",
        nextActions: [
          "Call run_doctor to inspect Scan Health after the scan.",
          "Call get_report or get_evidence before summarizing updated totals."
        ],
        warnings: [],
        evidence: [
          {
            label: "Local scan JSON",
            command: ["tokentrace", "scan", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_anomalies") {
      const cliArgs: string[] = [];
      const windowValue = optionalIntegerArg(args, "window", "get_anomalies");
      if (windowValue !== null) {
        cliArgs.push(`--window=${windowValue}`);
      }
      const metric = optionalStringArg(args, "metric", "get_anomalies");
      if (metric) cliArgs.push(`--metric=${metric}`);
      const { parseAnomaliesArgs } = await import("@/src/lib/anomalies-cli");
      const options = runParser(() => parseAnomaliesArgs(cliArgs));
      const [{ getTrends }, { detectAnomalies, filterAnomalyReportByMetric }] = await Promise.all([
        import("@/src/lib/analytics/trends"),
        import("@/src/lib/anomaly-detection")
      ]);
      const report = filterAnomalyReportByMetric(
        detectAnomalies(getTrends(), { windowSize: options.window }),
        options.metric
      );
      return toolResult(report, {
        summary: "Returned the local daily-trend anomaly report (modified-z-score, MAD detector). Zero AI tokens spent.",
        confidence: "high",
        nextActions: [
          "Inspect anomalies[] for severity, metric, and date.",
          "Call get_evidence before reporting any underlying cost or token totals."
        ],
        warnings: [],
        evidence: [
          {
            label: "Local anomaly report",
            command: ["tokentrace", "anomalies", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "query_usage") {
      const cliArgs = queryUsageArgs(args);
      const [{ parseStructuredQueryArgs }, { runStructuredQuery }] = await Promise.all([
        import("@/src/lib/structured-query-cli"),
        import("@/src/lib/structured-query")
      ]);
      const parsed = runParser(() => parseStructuredQueryArgs(cliArgs.slice(1)));
      return toolResult(runStructuredQuery(parsed.args), {
        summary: "Returned a structured local usage query result. No natural-language parsing happened server-side.",
        confidence: "high",
        nextActions: [
          "Use rows[] for deterministic group-by aggregations.",
          "Call get_evidence before quoting individual numbers."
        ],
        warnings: [],
        evidence: [
          {
            label: "Structured local query",
            command: ["tokentrace", ...cliArgs]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    if (toolName === "get_classifications") {
      const cliArgs: string[] = [];
      const minConfidence = optionalFiniteNumberArg(args, "minConfidence", "get_classifications");
      if (minConfidence !== null) {
        cliArgs.push(`--min-confidence=${minConfidence}`);
      }
      const { buildAutoClassifyResult, parseAutoClassifyArgs } = await import(
        "@/src/lib/unknown-cost-repair/auto-classify-cli"
      );
      const options = runParser(() => parseAutoClassifyArgs(cliArgs));
      const { buildUnknownCostRepairWorkbench } = await import("@/src/lib/unknown-cost-repair");
      const result = buildAutoClassifyResult(buildUnknownCostRepairWorkbench(), {
        minConfidence: options.minConfidence
      });
      return toolResult(result, {
        summary: "Returned local unknown-cost groups with deterministic classification suggestions.",
        confidence: "high",
        nextActions: [
          "Inspect each group's classification field for suggestedModel and confidence.",
          "Call `tokentrace repair auto-classify --apply --min-confidence=0.9` only after a human approves the suggestions."
        ],
        warnings: ["Suggestions are advisory; --apply writes to the local parser-override store."],
        evidence: [
          {
            label: "Local classification suggestions",
            command: ["tokentrace", "repair", "auto-classify", "--json"]
          }
        ],
        requiresHumanConfirmation: false
      });
    }
    throw new McpValidationError(`Unknown TokenTrace MCP tool: ${toolName}`);
  } catch (error) {
    return toSafeToolError(error);
  }
}

function selfTestCheck(id: string, detail: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => ({ id, ok: true, detail }))
    .catch((error) => ({
      id,
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    }));
}

export async function runMcpSelfTest() {
  const checks = [];
  let listedTools: string[] = [];

  checks.push(
    await selfTestCheck("initialize", "MCP initialize returns TokenTrace server metadata.", async () => {
      const response = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion }
      });
      const serverInfo = (response as { result?: { serverInfo?: { name?: string } } }).result?.serverInfo;
      if (serverInfo?.name !== "tokentrace") throw new Error("initialize did not return tokentrace serverInfo.");
    })
  );

  checks.push(
    await selfTestCheck("tools-list", "MCP tools/list exposes agent guide and local scan guardrails.", async () => {
      const response = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      listedTools =
        (response as { result?: { tools?: Array<{ name?: string }> } }).result?.tools
          ?.map((tool) => tool.name)
          .filter((name): name is string => Boolean(name)) ?? [];
      if (!listedTools.includes("get_agent_guide")) throw new Error("tools/list is missing get_agent_guide.");
      if (!listedTools.includes("run_scan")) throw new Error("tools/list is missing run_scan.");
    })
  );

  checks.push(
    await selfTestCheck("agent-guide", "get_agent_guide returns registry, npm, workflow, and guardrail instructions.", async () => {
      const response = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_agent_guide", arguments: {} }
      });
      const payload = parseToolResponse(response);
      const data = payload.data as { registryName?: string; workflow?: Array<{ tool?: string }> };
      if (data.registryName !== registryName) throw new Error("Agent guide registryName is incorrect.");
      if (!data.workflow?.some((step) => step.tool === "get_evidence")) {
        throw new Error("Agent guide workflow is missing get_evidence.");
      }
    })
  );

  checks.push(
    await selfTestCheck("scan-confirmation-refusal", "run_scan refuses to scan without confirmLocalScan=true.", async () => {
      const response = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "run_scan", arguments: {} }
      });
      const result = (response as { result?: { isError?: boolean } }).result;
      const payload = parseToolResponse(response);
      if (result?.isError !== true) throw new Error("run_scan without confirmation did not return an MCP tool error.");
      if (payload.requiresHumanConfirmation !== true) {
        throw new Error("run_scan refusal did not mark requiresHumanConfirmation.");
      }
    })
  );

  const ok = checks.every((check) => check.ok);
  return {
    ok,
    protocolVersion,
    server: "tokentrace",
    registryName,
    mutatedLocalState: false,
    tools: listedTools,
    checks
  };
}

export async function handleMcpMessage(message: JsonRpcRequest) {
  if (!isPlainObject(message)) {
    return jsonRpcError(null, -32600, "Invalid JSON-RPC request: expected an object.");
  }

  const rawId = message.id;
  const id: JsonRpcId | undefined =
    rawId === undefined
      ? undefined
      : rawId === null || typeof rawId === "string" || (typeof rawId === "number" && Number.isFinite(rawId))
        ? rawId
        : null;
  const method = message.method;

  if (typeof method !== "string" || !method.trim()) {
    return jsonRpcError(id, -32600, "Invalid JSON-RPC request: method must be a non-empty string.");
  }

  if (method.startsWith("notifications/")) return null;

  if (method === "initialize") {
    return jsonRpcResponse(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: {
        name: "tokentrace",
        version: packageVersion()
      },
      instructions:
        "TokenTrace is local-first. Tools read local TokenTrace data; run_scan requires explicit confirmation before local file reads and database writes."
    });
  }

  if (method === "ping") {
    return jsonRpcResponse(id, {});
  }

  if (method === "tools/list") {
    return jsonRpcResponse(id, { tools: mcpTools });
  }

  if (method === "tools/call") {
    return jsonRpcResponse(
      id,
      await callTool(isPlainObject(message.params) ? (message.params as ToolCallParams) : {})
    );
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}

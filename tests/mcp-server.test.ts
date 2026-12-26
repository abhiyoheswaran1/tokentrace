import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpMessage } from "@/src/lib/mcp-server";

const tempDirs: string[] = [];

async function tempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-mcp-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function runMcp(messages: unknown[], env: Partial<NodeJS.ProcessEnv> = {}) {
  const input = `${messages.map((message) => JSON.stringify(message)).join("\n")}\n`;
  const result = spawnSync(process.execPath, ["bin/tokentrace.js", "mcp"], {
    cwd: process.cwd(),
    encoding: "utf8",
    input,
    timeout: 90_000,
    env: {
      ...process.env,
      ...env
    }
  });

  return {
    ...result,
    responses: result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  };
}

function parseToolPayload(response: { result: { content: Array<{ text: string }> } }) {
  const [firstContent] = response.result.content;
  if (!firstContent) throw new Error("expected tool response content");
  return JSON.parse(firstContent.text);
}

describe("TokenTrace MCP server", () => {
  it("lists local-first tools without initializing app data", async () => {
    const blockedHome = path.join(await tempDir(), "not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = runMcp(
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "vitest", version: "0" }
          }
        },
        { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }
      ],
      {
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.responses).toHaveLength(2);
    expect(result.responses[0].result.serverInfo.name).toBe("tokentrace");
    expect(result.responses[0].result.capabilities.tools).toEqual({});
    expect(result.responses[1].result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "get_agent_guide",
      "get_capabilities",
      "get_status",
      "get_preflight",
      "run_doctor",
      "get_evidence",
      "get_repair_queue",
      "get_handoff",
      "get_report",
      "run_scan",
      "get_anomalies",
      "query_usage",
      "get_classifications"
    ]);
  });

  it("returns preflight guidance through an enveloped MCP tool call", async () => {
    const home = await tempDir();
    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_preflight", arguments: {} }
        }
      ],
      {
        TOKENTRACE_HOME: home,
        TOKENTRACE_DB: path.join(home, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("preflight");
    expect(payload.confidence).toBe("high");
    expect(payload.requiresHumanConfirmation).toBe(false);
    expect(payload.data.schemaVersion).toBe("tokentrace.preflight.v1");
    expect(["proceed", "caution", "blocked"]).toContain(payload.data.decision);
  });

  it("returns deterministic classification suggestions through an enveloped MCP tool call", async () => {
    const home = await tempDir();
    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_classifications", arguments: { minConfidence: 0.5 } }
        }
      ],
      {
        TOKENTRACE_HOME: home,
        TOKENTRACE_DB: path.join(home, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("classification suggestions");
    expect(payload.confidence).toBe("high");
    expect(payload.data).toHaveProperty("suggestions");
    expect(payload.data).toHaveProperty("summary");
    expect(payload.data.minConfidence).toBe(0.5);
  });

  it("runs query_usage with structured args through an enveloped MCP tool call", async () => {
    const home = await tempDir();
    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "query_usage",
            arguments: { groupBy: "model", metric: "cost", topN: 5 }
          }
        }
      ],
      {
        TOKENTRACE_HOME: home,
        TOKENTRACE_DB: path.join(home, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("structured local usage query");
    expect(payload.confidence).toBe("high");
    expect(payload.data.groupBy).toBe("model");
    expect(payload.data.metric).toBe("cost");
    expect(Array.isArray(payload.data.rows)).toBe(true);
    expect(payload.data.topN).toBe(5);
  });

  it("returns the local anomaly report through an enveloped MCP tool call", async () => {
    const home = await tempDir();
    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_anomalies", arguments: {} }
        }
      ],
      {
        TOKENTRACE_HOME: home,
        TOKENTRACE_DB: path.join(home, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("anomaly");
    expect(payload.confidence).toBe("high");
    expect(payload.requiresHumanConfirmation).toBe(false);
    expect(payload.data).toHaveProperty("anomalies");
    expect(payload.data).toHaveProperty("summary");
    expect(payload.data.summary).toHaveProperty("total");
  });

  it("returns an agent guide with MCP registry install snippets and copy-paste repo instructions", async () => {
    const blockedHome = path.join(await tempDir(), "not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_agent_guide", arguments: {} }
        }
      ],
      {
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("recommended TokenTrace MCP operating loop");
    expect(payload.confidence).toBe("high");
    expect(payload.requiresHumanConfirmation).toBe(false);
    expect(payload.nextActions).toEqual(
      expect.arrayContaining([
        expect.stringContaining("get_preflight"),
        expect.stringContaining("get_status"),
        expect.stringContaining("run_doctor"),
        expect.stringContaining("get_evidence")
      ])
    );
    expect(payload.data.registryName).toBe("io.github.abhiyoheswaran1/tokentrace");
    expect(payload.data.npmCommand).toEqual(["npx", "tokentrace", "mcp"]);
    expect(payload.data.agentsMdBlock).toContain("Before reporting AI token, cost, model, or session usage");
    expect(payload.data.workflow.map((step: { tool: string }) => step.tool)).toEqual([
      "get_capabilities",
      "get_preflight",
      "get_status",
      "run_doctor",
      "get_evidence",
      "get_repair_queue",
      "get_handoff",
      "get_report",
      "run_scan"
    ]);
  });

  it("returns agent capabilities through an enveloped MCP tool call", async () => {
    const blockedHome = path.join(await tempDir(), "not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_capabilities", arguments: {} }
        }
      ],
      {
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("agent discovery manifest");
    expect(payload.confidence).toBe("high");
    expect(payload.nextActions).toEqual(expect.arrayContaining([expect.stringContaining("run_doctor")]));
    expect(payload.warnings).toEqual([]);
    expect(payload.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: ["tokentrace", "agent", "--json"] })
      ])
    );
    expect(payload.requiresHumanConfirmation).toBe(false);
    expect(payload.data.schemaVersion).toBe(1);
    expect(payload.data.product.name).toBe("TokenTrace");
    expect(payload.data.privacy.localFirst).toBe(true);
  });

  it("requires an explicit acknowledgement before scanning local files", async () => {
    const home = await tempDir();
    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "run_scan", arguments: { folders: ["fixtures/generic-jsonl"] } }
        }
      ],
      {
        TOKENTRACE_HOME: home,
        TOKENTRACE_DB: path.join(home, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.responses[1].result.isError).toBe(true);
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("confirmLocalScan");
    expect(payload.requiresHumanConfirmation).toBe(true);
    expect(payload.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("local file reads and local database writes")])
    );
  });

  it("runs a local fixture scan only after explicit acknowledgement", async () => {
    const home = await tempDir();
    const result = runMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "run_scan",
            arguments: {
              confirmLocalScan: true,
              folders: ["fixtures/generic-jsonl"]
            }
          }
        }
      ],
      {
        TOKENTRACE_HOME: home,
        TOKENTRACE_DB: path.join(home, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.responses[1].result.isError).toBeUndefined();
    const payload = parseToolPayload(result.responses[1]);
    expect(payload.summary).toContain("Local scan completed");
    expect(payload.requiresHumanConfirmation).toBe(false);
    expect(payload.data.filesScanned).toBeGreaterThanOrEqual(1);
    expect(payload.data.recordsImported).toBeGreaterThanOrEqual(1);
  });

  it("self-tests the MCP server without initializing app data or scanning files", async () => {
    const blockedHome = path.join(await tempDir(), "not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "mcp", "selftest", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 45_000,
      env: {
        ...process.env,
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const payload = JSON.parse(result.stdout);
    expect(payload.ok).toBe(true);
    expect(payload.checks.map((check: { id: string }) => check.id)).toEqual([
      "initialize",
      "tools-list",
      "agent-guide",
      "scan-confirmation-refusal"
    ]);
    expect(payload.mutatedLocalState).toBe(false);
  });

  it("uses appDataDir() DB for mcp and agent commands when only TOKENTRACE_HOME is set", async () => {
    const home = await tempDir();
    const childEnv: NodeJS.ProcessEnv = { ...process.env, TOKENTRACE_HOME: home };
    delete childEnv.TOKENTRACE_DB;
    delete childEnv.DATABASE_URL;

    const scanResult = spawnSync(
      process.execPath,
      ["bin/tokentrace.js", "scan", "--json", "fixtures/generic-jsonl"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 90_000,
        env: childEnv
      }
    );
    expect(scanResult.status).toBe(0);
    const scanSummary = JSON.parse(scanResult.stdout);
    expect(scanSummary.recordsImported).toBeGreaterThanOrEqual(1);

    const mcpInput = `${[
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_status", arguments: {} } }
    ]
      .map((message) => JSON.stringify(message))
      .join("\n")}\n`;
    const mcpResult = spawnSync(process.execPath, ["bin/tokentrace.js", "mcp"], {
      cwd: process.cwd(),
      encoding: "utf8",
      input: mcpInput,
      timeout: 90_000,
      env: childEnv
    });
    expect(mcpResult.status).toBe(0);
    expect(mcpResult.stderr).toBe("");
    const mcpResponses = mcpResult.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const statusPayload = parseToolPayload(mcpResponses[1]);
    expect(statusPayload.data.interactions).toBeGreaterThanOrEqual(1);

    const handoffResult = spawnSync(
      process.execPath,
      ["bin/tokentrace.js", "agent", "--handoff", "--json"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: childEnv
      }
    );
    expect(handoffResult.status).toBe(0);
    expect(handoffResult.stderr).toBe("");
    const handoff = JSON.parse(handoffResult.stdout);
    expect(handoff.scan.recordsImported).toBeGreaterThanOrEqual(1);

    const actionsResult = spawnSync(
      process.execPath,
      ["bin/tokentrace.js", "agent", "--actions", "--json"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: childEnv
      }
    );
    expect(actionsResult.status).toBe(0);
    expect(actionsResult.stderr).toBe("");
    const actionsPayload = JSON.parse(actionsResult.stdout);
    expect(actionsPayload.actions.some((entry: { command: string }) => entry.command === "scan")).toBe(true);
  });

  it("returns -32600 Invalid Request for null, array, and non-string method JSON-RPC payloads", async () => {
    const nullRes = await handleMcpMessage(null as unknown as Parameters<typeof handleMcpMessage>[0]);
    expect(nullRes).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32600 } });

    const arrayRes = await handleMcpMessage([] as unknown as Parameters<typeof handleMcpMessage>[0]);
    expect(arrayRes).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32600 } });

    const badMethodRes = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 7,
      method: 123
    } as unknown as Parameters<typeof handleMcpMessage>[0]);
    expect(badMethodRes).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32600 } });

    const missingMethodRes = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 8
    } as unknown as Parameters<typeof handleMcpMessage>[0]);
    expect(missingMethodRes).toMatchObject({ jsonrpc: "2.0", id: 8, error: { code: -32600 } });
  });

  it("returns -32600 over stdio when receiving malformed JSON-RPC objects", async () => {
    const home = await tempDir();
    const result = runMcp([null, [], { jsonrpc: "2.0", id: 9, method: 42 }], {
      TOKENTRACE_HOME: home,
      TOKENTRACE_DB: path.join(home, "tokentrace.db"),
      DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
    });

    expect(result.status).toBe(0);
    expect(result.responses).toHaveLength(3);
    for (const response of result.responses) {
      expect(response.error.code).toBe(-32600);
    }
  });

  it("rejects non-object tool arguments, missing names, invalid get_report flags, and wrong-typed params", async () => {
    const cases: Array<{ name: unknown; arguments?: unknown; match: RegExp }> = [
      { name: 123, arguments: {}, match: /params\.name/i },
      { name: "get_status", arguments: ["not-an-object"], match: /plain object/i },
      { name: "get_status", arguments: "bad", match: /plain object/i },
      { name: "get_status", arguments: null, match: /plain object/i },
      { name: "get_report", arguments: { format: "csv" }, match: /markdown.*json/i },
      { name: "get_report", arguments: { since: "--list-saved" }, match: /'-'|since/i },
      { name: "get_report", arguments: { since: "--saved foo" }, match: /'-'|since/i },
      { name: "get_report", arguments: { since: "not-a-date" }, match: /last-scan|since/i },
      { name: "get_report", arguments: { since: "2026-02-31" }, match: /valid YYYY-MM-DD/i },
      { name: "get_anomalies", arguments: { window: "14" }, match: /integer/i },
      { name: "get_anomalies", arguments: { window: 7.5 }, match: /integer/i },
      { name: "get_anomalies", arguments: { metric: 123 }, match: /non-empty string/i },
      { name: "query_usage", arguments: { groupBy: "model", metric: "cost", topN: "5" }, match: /integer/i },
      { name: "query_usage", arguments: { groupBy: "model", metric: "cost", topN: 2.5 }, match: /integer/i },
      { name: "query_usage", arguments: { groupBy: "model", metric: "cost", range: "7d" }, match: /plain object/i },
      { name: "query_usage", arguments: { groupBy: "model", metric: "cost", filters: [] }, match: /plain object/i },
      { name: "get_classifications", arguments: { minConfidence: Number.NaN }, match: /finite number/i },
      { name: "get_classifications", arguments: { minConfidence: "0.5" }, match: /finite number/i },
      { name: "get_evidence", arguments: { metric: 99 }, match: /non-empty string/i },
      { name: "run_scan", arguments: { confirmLocalScan: true, folders: "fixtures/generic-jsonl" }, match: /array/i },
      { name: "run_scan", arguments: { confirmLocalScan: true, force: "yes" }, match: /boolean/i }
    ];

    for (const testCase of cases) {
      const response = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 100,
        method: "tools/call",
        params: { name: testCase.name, arguments: testCase.arguments }
      });
      const result = (response as { result?: { isError?: boolean } }).result;
      expect(result?.isError, `expected isError for ${JSON.stringify(testCase)}`).toBe(true);
      const payload = parseToolPayload(response as { result: { content: Array<{ text: string }> } });
      expect(payload.summary).toMatch(testCase.match);
    }
  });

  it("blocks run_scan for /etc and symlink-escaped paths while allowing temp folders", async () => {
    const allowedTemp = await tempDir();
    const escapeLink = path.join(allowedTemp, "escape-to-etc");
    await fs.symlink("/etc", escapeLink);
    const danglingEscapeLink = path.join(allowedTemp, "escape-dangling");
    await fs.symlink("/etc/tokentrace-does-not-exist", danglingEscapeLink);

    for (const folder of ["/etc", escapeLink, danglingEscapeLink]) {
      const response = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 200,
        method: "tools/call",
        params: {
          name: "run_scan",
          arguments: { confirmLocalScan: true, folders: [folder] }
        }
      });
      const result = (response as { result?: { isError?: boolean } }).result;
      expect(result?.isError, `expected rejection for ${folder}`).toBe(true);
      const payload = parseToolPayload(response as { result: { content: Array<{ text: string }> } });
      expect(payload.summary).toMatch(/outside allowed directories/i);
      expect(payload.summary).not.toContain("/etc");
    }

    const home = await tempDir();
    const scanDir = path.join(allowedTemp, "allowed-logs");
    await fs.mkdir(scanDir, { recursive: true });
    await fs.writeFile(
      path.join(scanDir, "usage.jsonl"),
      `${JSON.stringify({ timestamp: "2026-06-01T12:00:00Z", model: "gpt-4o", input_tokens: 10, output_tokens: 5 })}\n`
    );

    const allowedResult = runMcp(
      [
        {
          jsonrpc: "2.0",
          id: 201,
          method: "tools/call",
          params: {
            name: "run_scan",
            arguments: { confirmLocalScan: true, folders: [scanDir] }
          }
        }
      ],
      {
        TOKENTRACE_HOME: home,
        TOKENTRACE_DB: path.join(home, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(home, "tokentrace.db")}`
      }
    );
    expect(allowedResult.status).toBe(0);
    expect(allowedResult.responses[0].result.isError).toBeUndefined();
    const allowedPayload = parseToolPayload(allowedResult.responses[0]);
    expect(allowedPayload.summary).toContain("Local scan completed");
  });

  it("sanitizes subprocess failures and resolves package metadata/bin outside repo cwd", async () => {
    const otherCwd = await tempDir();
    const blockedDbDir = path.join(otherCwd, "db-blocker");
    await fs.writeFile(blockedDbDir, "not a directory");
    const originalCwd = process.cwd();
    const originalHome = process.env.TOKENTRACE_HOME;
    const originalDb = process.env.TOKENTRACE_DB;
    const originalUrl = process.env.DATABASE_URL;

    process.chdir(otherCwd);
    try {
      const initRes = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 300,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" }
      });
      const version = (initRes as { result?: { serverInfo?: { version?: string } } }).result?.serverInfo?.version;
      expect(version).toBeDefined();
      expect(version).not.toBe("unknown");

      const reportHome = path.join(otherCwd, "report-home");
      process.env.TOKENTRACE_HOME = reportHome;
      process.env.TOKENTRACE_DB = path.join(reportHome, "tokentrace.db");
      process.env.DATABASE_URL = `file:${path.join(reportHome, "tokentrace.db")}`;

      const reportRes = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 301,
        method: "tools/call",
        params: { name: "get_report", arguments: { format: "json" } }
      });
      const reportResult = (reportRes as { result?: { isError?: boolean } }).result;
      expect(reportResult?.isError).toBeUndefined();
      const reportPayload = parseToolPayload(reportRes as { result: { content: Array<{ text: string }> } });
      expect(reportPayload.data).toHaveProperty("digest");

      process.env.TOKENTRACE_HOME = blockedDbDir;
      process.env.TOKENTRACE_DB = path.join(blockedDbDir, "tokentrace.db");
      process.env.DATABASE_URL = `file:${path.join(blockedDbDir, "tokentrace.db")}`;

      const errorRes = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 302,
        method: "tools/call",
        params: { name: "get_report", arguments: { format: "json" } }
      });
      const errorResult = (errorRes as { result?: { isError?: boolean } }).result;
      expect(errorResult?.isError).toBe(true);
      const errorPayload = parseToolPayload(errorRes as { result: { content: Array<{ text: string }> } });
      expect(errorPayload.summary).not.toMatch(/\n\s+at\s+/);
      expect(errorPayload.summary).not.toContain(otherCwd);
      expect(errorPayload.summary).not.toContain(blockedDbDir);
      expect(errorPayload.summary).toMatch(/failed with exit code|internal error/i);
    } finally {
      process.chdir(originalCwd);
      if (originalHome === undefined) delete process.env.TOKENTRACE_HOME;
      else process.env.TOKENTRACE_HOME = originalHome;
      if (originalDb === undefined) delete process.env.TOKENTRACE_DB;
      else process.env.TOKENTRACE_DB = originalDb;
      if (originalUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalUrl;
    }
  });
});

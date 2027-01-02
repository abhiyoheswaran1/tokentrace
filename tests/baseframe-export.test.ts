import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BASEFRAME_COST_SUMMARY_KIND,
  BASEFRAME_COST_SUMMARY_SCHEMA,
  DEFAULT_BASEFRAME_COST_EXPORT_PATH,
  buildBaseframeCostSummary,
  parseExportArgs,
  writeBaseframeCostSummary
} from "@/src/lib/baseframe-export";

const FORBIDDEN_KEYS = new Set([
  "prompt",
  "prompts",
  "source",
  "sourceCode",
  "fileContents",
  "content",
  "contents",
  "stdout",
  "stderr",
  "transcript",
  "messages",
  "sourceFile",
  "path"
]);

function assertNoForbiddenKeys(node: unknown, trail = ""): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => assertNoForbiddenKeys(item, `${trail}[${index}]`));
    return;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const next = trail ? `${trail}.${key}` : key;
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Forbidden key "${key}" found at ${next}`);
      }
      assertNoForbiddenKeys(value, next);
    }
  }
}

describe("baseframe cost export", () => {
  it("parses export CLI arguments with defaults and overrides", () => {
    expect(parseExportArgs(["--baseframe"])).toEqual({
      baseframe: true,
      outPath: DEFAULT_BASEFRAME_COST_EXPORT_PATH,
      stdout: false,
      json: false,
      since: null,
      project: null,
      help: false
    });

    expect(
      parseExportArgs([
        "--baseframe",
        "--out",
        "custom/cost.json",
        "--since",
        "7d",
        "--project",
        "projscan",
        "--json"
      ])
    ).toEqual({
      baseframe: true,
      outPath: "custom/cost.json",
      stdout: false,
      json: true,
      since: "7d",
      project: "projscan",
      help: false
    });

    expect(() => parseExportArgs(["--out"])).toThrow("Missing value for --out.");
    expect(() => parseExportArgs(["--bogus"])).toThrow("Unknown export option: --bogus");
  });

  it("builds a metadata-only Baseframe cost summary without prompts, paths, or source code", () => {
    const payload = buildBaseframeCostSummary({
      summary: {
        totalTokens: 125_400,
        inputTokens: 80_000,
        outputTokens: 25_000,
        cachedTokens: 18_400,
        reasoningTokens: 2_000,
        totalCost: 1.23456789,
        exactCost: 1.0,
        estimatedCost: 0.23456789,
        sessions: 4,
        interactions: 22,
        unknownCostInteractions: 1
      },
      tools: [
        {
          tool: "Claude Code",
          sessions: 3,
          interactions: 18,
          totalTokens: 100_000,
          cost: 1.0
        },
        {
          tool: "Codex CLI",
          sessions: 1,
          interactions: 4,
          totalTokens: 25_400,
          cost: 0.234568
        }
      ],
      models: [
        {
          provider: "anthropic",
          model: "claude-sonnet-4.6",
          interactions: 18,
          totalTokens: 100_000,
          cost: 1.0
        }
      ],
      scope: { label: "Last 7 days", project: "projscan" },
      producerVersion: "0.22.0",
      generatedAt: new Date("2027-01-02T12:00:00.000Z")
    });

    expect(payload.schemaVersion).toBe(BASEFRAME_COST_SUMMARY_SCHEMA);
    expect(payload.kind).toBe(BASEFRAME_COST_SUMMARY_KIND);
    expect(payload.producer).toEqual({ name: "tokentrace", version: "0.22.0" });
    expect(payload.generatedAt).toBe("2027-01-02T12:00:00.000Z");
    expect(payload.scope).toEqual({ label: "Last 7 days", project: "projscan" });
    expect(payload.totals).toEqual({
      totalTokens: 125_400,
      inputTokens: 80_000,
      outputTokens: 25_000,
      cachedTokens: 18_400,
      reasoningTokens: 2_000,
      totalCostUsd: 1.234568,
      exactCostUsd: 1,
      estimatedCostUsd: 0.234568,
      sessions: 4,
      interactions: 22,
      unknownCostInteractions: 1
    });
    expect(payload.byTool[0]?.tool).toBe("Claude Code");
    expect(payload.byModel[0]?.model).toBe("claude-sonnet-4.6");

    assertNoForbiddenKeys(payload);
    expect(() =>
      assertNoForbiddenKeys({
        ...payload,
        extra: { prompt: "secret user prompt" }
      })
    ).toThrow(/Forbidden key "prompt"/);
  });

  it("writes the summary file creating parent directories inside a temp directory", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-baseframe-export-"));
    try {
      const payload = buildBaseframeCostSummary({
        summary: {
          totalTokens: 1000,
          inputTokens: 700,
          outputTokens: 300,
          cachedTokens: 0,
          reasoningTokens: 0,
          totalCost: 0.01,
          exactCost: 0,
          estimatedCost: 0.01,
          sessions: 1,
          interactions: 2,
          unknownCostInteractions: 0
        },
        tools: [],
        models: [],
        scope: { label: "All time" },
        producerVersion: "0.22.0",
        generatedAt: new Date("2027-01-02T12:00:00.000Z")
      });

      const writtenPath = await writeBaseframeCostSummary(
        DEFAULT_BASEFRAME_COST_EXPORT_PATH,
        payload,
        tmpDir
      );
      expect(writtenPath).toBe(path.join(tmpDir, DEFAULT_BASEFRAME_COST_EXPORT_PATH));

      const raw = await fs.readFile(writtenPath, "utf8");
      const parsed = JSON.parse(raw);
      expect(parsed).toEqual(payload);
      assertNoForbiddenKeys(parsed);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

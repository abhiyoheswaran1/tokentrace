import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cursorChatAdapter } from "@/src/ingestion/adapters/cursor-chat";
import { structuredUsageLogAdapter } from "@/src/ingestion/adapters/structured-usage-log";
import { selectAdapter } from "@/src/ingestion/scan-adapters";
import type { FileCandidate } from "@/src/ingestion/types";

const tempDirs: string[] = [];

async function tempFile(name: string, content: string): Promise<FileCandidate> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-native-adapter-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, content);
  const stat = await fs.stat(filePath);
  return {
    path: filePath,
    modifiedTime: stat.mtime,
    sizeBytes: stat.size
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("0.12 native source adapters", () => {
  it("imports structured local usage logs with source-provided costs", async () => {
    const file = await tempFile(
      "team-ai-usage.jsonl",
      `${JSON.stringify({
        type: "ai.usage",
        session_id: "team-session-1",
        id: "event-1",
        timestamp: "2026-05-19T08:00:00.000Z",
        provider: "OpenAI",
        tool: "Team Wrapper",
        cwd: "/repo/token-usage",
        role: "assistant",
        model: "gpt-5.4",
        content: "Private answer text should only be previewed.",
        usage: {
          input_tokens: 120,
          output_tokens: 45,
          cache_read_input_tokens: 30
        },
        cost_usd: 0.42
      })}\n`
    );

    await expect(structuredUsageLogAdapter.detect(file)).resolves.toMatchObject({
      detected: true,
      confidence: expect.any(Number)
    });

    const result = await structuredUsageLogAdapter.parse(file, { storeRawMessageContent: false });

    expect(result.errors).toEqual([]);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({
      externalId: "team-session-1",
      provider: { id: "openai", name: "OpenAI" },
      tool: { id: "team-wrapper", name: "Team Wrapper" },
      projectPath: "/repo/token-usage"
    });
    expect(result.sessions[0]!.interactions[0]).toMatchObject({
      modelName: "gpt-5.4",
      totalTokens: 195,
      tokenConfidence: "exact",
      costUsd: 0.42
    });
    expect(result.sessions[0]!.interactions[0]!.rawText).toBeNull();
  });

  it("imports Cursor-style chat exports as native local source evidence", async () => {
    const file = await tempFile(
      "cursor-chat-export.json",
      JSON.stringify({
        conversations: [
          {
            id: "cursor-session-1",
            title: "Refactor plan",
            workspacePath: "/repo/token-usage",
            messages: [
              {
                id: "msg-1",
                role: "assistant",
                createdAt: "2026-05-19T09:00:00.000Z",
                modelName: "claude-4-opus",
                text: "Private Cursor export message.",
                usage: {
                  prompt_tokens: 50,
                  completion_tokens: 75
                }
              }
            ]
          }
        ]
      })
    );

    await expect(cursorChatAdapter.detect(file)).resolves.toMatchObject({
      detected: true,
      confidence: expect.any(Number)
    });

    const result = await cursorChatAdapter.parse(file, { storeRawMessageContent: false });

    expect(result.errors).toEqual([]);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({
      externalId: "cursor-session-1",
      provider: { id: "cursor", name: "Cursor" },
      tool: { id: "cursor", name: "Cursor" },
      projectPath: "/repo/token-usage",
      title: "Refactor plan"
    });
    expect(result.sessions[0]!.interactions[0]).toMatchObject({
      externalId: "msg-1",
      modelName: "claude-4-opus",
      totalTokens: 125,
      tokenConfidence: "exact"
    });
  });

  it("warns on malformed JSONL lines and records missing session_id in structured usage logs", async () => {
    const file = await tempFile(
      "mixed-usage.jsonl",
      [
        JSON.stringify({
          type: "ai.usage",
          session_id: "team-session-1",
          model: "gpt-5.4",
          usage: { input_tokens: 10, output_tokens: 20 }
        }),
        "{not valid json",
        JSON.stringify({ type: "ai.usage", usage: { input_tokens: 5, output_tokens: 5 } }),
        JSON.stringify("just-a-string")
      ].join("\n") + "\n"
    );

    const result = await structuredUsageLogAdapter.parse(file, { storeRawMessageContent: false });

    expect(result.errors).toEqual([]);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]!.interactions).toHaveLength(1);
    expect(result.warnings).toEqual([
      "Line 2 is not a JSON object.",
      "Line 3 is missing required structured usage fields.",
      "Line 4 is not a JSON object."
    ]);
  });

  it("streams structured usage JSONL files larger than 25 MB", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-structured-large-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "large-usage.jsonl");
    await fs.writeFile(
      filePath,
      JSON.stringify({
        type: "ai.usage",
        session_id: "large-session-1",
        model: "gpt-5.4",
        usage: { input_tokens: 100, output_tokens: 50 }
      }) + "\n"
    );
    await fs.truncate(filePath, 26 * 1024 * 1024);
    const stat = await fs.stat(filePath);

    const result = await structuredUsageLogAdapter.parse(
      { path: filePath, modifiedTime: stat.mtime, sizeBytes: stat.size },
      { storeRawMessageContent: false }
    );

    expect(result.errors).toEqual([]);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]!.interactions[0]).toMatchObject({
      modelName: "gpt-5.4",
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150
    });
  });

  it("does not hijack Claude Code or Codex CLI path-matched transcripts with explicit usage type", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-native-precedence-"));
    tempDirs.push(dir);
    const payload =
      JSON.stringify({
        type: "usage",
        session_id: "native-session-1",
        model: "gpt-5.4",
        usage: { input_tokens: 10, output_tokens: 20 }
      }) + "\n";

    const claudePath = path.join(dir, ".claude", "projects", "-repo-app", "session.jsonl");
    const codexPath = path.join(dir, ".codex", "sessions", "2026", "05", "19", "session.jsonl");
    await fs.mkdir(path.dirname(claudePath), { recursive: true });
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    await fs.writeFile(claudePath, payload);
    await fs.writeFile(codexPath, payload);

    const claudeStat = await fs.stat(claudePath);
    const codexStat = await fs.stat(codexPath);

    const claudeChoice = await selectAdapter({
      path: claudePath,
      modifiedTime: claudeStat.mtime,
      sizeBytes: claudeStat.size
    });
    const codexChoice = await selectAdapter({
      path: codexPath,
      modifiedTime: codexStat.mtime,
      sizeBytes: codexStat.size
    });

    expect(claudeChoice.selected?.adapter.id).toBe("claude-code");
    expect(codexChoice.selected?.adapter.id).toBe("codex-cli");
  });
});

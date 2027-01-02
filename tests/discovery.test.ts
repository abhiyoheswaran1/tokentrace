import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  discoverFiles,
  discoverFilesWithIgnored,
  expandHome,
  getDefaultSearchRoots
} from "@/src/ingestion/discovery";

describe("file discovery", () => {
  it("keeps Claude project transcripts and ignores Claude support files", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-discovery-"));
    try {
      const claudeRoot = path.join(tempDir, ".claude");
      const transcript = path.join(claudeRoot, "projects", "-Users-abhyoh-project", "session.jsonl");
      const cacheJson = path.join(claudeRoot, "cache", "my-closed-issues.json");
      const pluginDoc = path.join(claudeRoot, "plugins", "marketplace", "README.md");
      const todoJson = path.join(claudeRoot, "todos", "todo.json");

      await fs.mkdir(path.dirname(transcript), { recursive: true });
      await fs.mkdir(path.dirname(cacheJson), { recursive: true });
      await fs.mkdir(path.dirname(pluginDoc), { recursive: true });
      await fs.mkdir(path.dirname(todoJson), { recursive: true });

      await fs.writeFile(transcript, JSON.stringify({ type: "assistant" }) + "\n");
      await fs.writeFile(cacheJson, JSON.stringify({ cached: true }));
      await fs.writeFile(pluginDoc, "tokens model session cost");
      await fs.writeFile(todoJson, JSON.stringify({ todos: [] }));

      const files = await discoverFiles([claudeRoot]);
      const paths = files.map((file) => file.path);

      expect(paths).toEqual([transcript]);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("reports ignored Claude and Codex support files separately from usage candidates", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-discovery-detail-"));
    try {
      const claudeRoot = path.join(tempDir, ".claude");
      const claudeTranscript = path.join(claudeRoot, "projects", "-Users-abhyoh-project", "session.jsonl");
      const claudeCache = path.join(claudeRoot, "cache", "my-closed-issues.json");
      const codexRoot = path.join(tempDir, ".codex");
      const codexSession = path.join(codexRoot, "sessions", "2026", "05", "09", "session.jsonl");
      const codexConfig = path.join(codexRoot, "history.json");

      await fs.mkdir(path.dirname(claudeTranscript), { recursive: true });
      await fs.mkdir(path.dirname(claudeCache), { recursive: true });
      await fs.mkdir(path.dirname(codexSession), { recursive: true });
      await fs.mkdir(path.dirname(codexConfig), { recursive: true });

      await fs.writeFile(claudeTranscript, JSON.stringify({ type: "assistant" }) + "\n");
      await fs.writeFile(claudeCache, JSON.stringify({ cached: true }));
      await fs.writeFile(codexSession, JSON.stringify({ type: "response.completed" }) + "\n");
      await fs.writeFile(codexConfig, JSON.stringify({ history: [] }));

      const discovery = await discoverFilesWithIgnored([claudeRoot, codexRoot]);

      expect(discovery.candidates.map((file) => file.path)).toEqual([claudeTranscript, codexSession]);
      expect(discovery.ignored.map((file) => [file.path, file.ignoreReason])).toEqual([
        [claudeCache, "Claude support file outside project transcripts"],
        [codexConfig, "Codex support file outside session artifacts"]
      ]);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("skips unreadable sibling directories without aborting discovery", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      return;
    }
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-discovery-eacces-"));
    const claudeRoot = path.join(tempDir, ".claude");
    const lockedDir = path.join(claudeRoot, "projects", "locked");
    const siblingTranscript = path.join(claudeRoot, "projects", "readable", "session.jsonl");
    const hiddenTranscript = path.join(lockedDir, "hidden.jsonl");

    try {
      await fs.mkdir(lockedDir, { recursive: true });
      await fs.mkdir(path.dirname(siblingTranscript), { recursive: true });
      await fs.writeFile(siblingTranscript, JSON.stringify({ type: "assistant" }) + "\n");
      await fs.writeFile(hiddenTranscript, JSON.stringify({ type: "assistant" }) + "\n");
      await fs.chmod(lockedDir, 0o000);

      const discovery = await discoverFilesWithIgnored([claudeRoot]);

      expect(discovery.candidates.map((file) => file.path)).toEqual([siblingTranscript]);
      expect(discovery.ignored).toEqual([]);
    } finally {
      await fs.chmod(lockedDir, 0o755).catch(() => {});
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("ignores symlinked files, symlink escapes, and cyclic directory symlinks", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-discovery-symlink-"));
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-discovery-outside-"));
    try {
      const claudeRoot = path.join(tempDir, ".claude");
      const projectDir = path.join(claudeRoot, "projects", "demo");
      const realTranscript = path.join(projectDir, "session.jsonl");
      const outsideFile = path.join(outsideDir, "escape.jsonl");
      const localTarget = path.join(tempDir, "target.jsonl");

      await fs.mkdir(projectDir, { recursive: true });
      await fs.writeFile(realTranscript, JSON.stringify({ type: "assistant" }) + "\n");
      await fs.writeFile(outsideFile, JSON.stringify({ type: "assistant" }) + "\n");
      await fs.writeFile(localTarget, JSON.stringify({ type: "assistant" }) + "\n");

      try {
        await fs.symlink(localTarget, path.join(projectDir, "linked-session.jsonl"));
        await fs.symlink(outsideFile, path.join(projectDir, "escape-session.jsonl"));
        await fs.symlink(claudeRoot, path.join(projectDir, "cycle"));
      } catch {
        return; // environment without symlink permission; nothing to assert
      }

      const discovery = await discoverFilesWithIgnored([claudeRoot]);

      expect(discovery.candidates.map((file) => file.path)).toEqual([realTranscript]);
      expect(discovery.ignored).toEqual([]);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});

describe("expandHome", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

  function withPlatform(platform: NodeJS.Platform, fn: () => void) {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    try {
      fn();
    } finally {
      if (originalPlatform) {
        Object.defineProperty(process, "platform", originalPlatform);
      }
    }
  }

  it("expands '~' and '~/...' paths", () => {
    expect(expandHome("~")).toBe(os.homedir());
    expect(expandHome("~/.claude/session.jsonl")).toBe(
      path.join(os.homedir(), ".claude/session.jsonl")
    );
    expect(expandHome("/tmp/logs")).toBe("/tmp/logs");
  });

  it("expands '~\\\\...' paths only on Windows", () => {
    withPlatform("win32", () => {
      expect(expandHome("~\\.claude\\session.jsonl")).toBe(
        path.join(os.homedir(), ".claude\\session.jsonl")
      );
    });
    withPlatform("darwin", () => {
      expect(expandHome("~\\.claude\\session.jsonl")).toBe("~\\.claude\\session.jsonl");
    });
  });
});

describe("getDefaultSearchRoots", () => {
  it("discovers Gemini CLI, Cursor, OpenCode, Copilot, and platform Cursor storage when present", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-home-"));
    const workingDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-workdir-"));
    try {
      const geminiHome = path.join(homeDir, ".gemini");
      const cursorHome = path.join(homeDir, ".cursor");
      const opencodeHome = path.join(homeDir, ".opencode");
      const opencodeShare = path.join(homeDir, ".local", "share", "opencode");
      const copilotHome = path.join(homeDir, ".copilot");
      const copilotConfig = path.join(homeDir, ".config", "github-copilot");
      const cursorMacStorage = path.join(
        homeDir,
        "Library",
        "Application Support",
        "Cursor",
        "User",
        "globalStorage"
      );
      const localGemini = path.join(workingDirectory, ".gemini");
      const localCursor = path.join(workingDirectory, ".cursor");

      await Promise.all(
        [
          geminiHome,
          cursorHome,
          opencodeHome,
          opencodeShare,
          copilotHome,
          copilotConfig,
          cursorMacStorage,
          localGemini,
          localCursor
        ].map((dir) => fs.mkdir(dir, { recursive: true }))
      );

      const roots = await getDefaultSearchRoots([], {
        homeDir,
        workingDirectory,
        platform: "darwin"
      });

      expect(roots).toEqual(
        expect.arrayContaining([
          geminiHome,
          cursorHome,
          opencodeHome,
          opencodeShare,
          copilotHome,
          copilotConfig,
          cursorMacStorage,
          localGemini,
          localCursor
        ])
      );
      expect(roots).not.toContain(path.join(homeDir, ".claude"));
      expect(roots).not.toContain(path.join(homeDir, ".codex"));
    } finally {
      await fs.rm(homeDir, { recursive: true, force: true });
      await fs.rm(workingDirectory, { recursive: true, force: true });
    }
  });

  it("uses Linux and Windows Cursor globalStorage locations appropriately", async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-cursor-"));
    const workingDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-cursor-wd-"));
    try {
      const linuxStorage = path.join(homeDir, ".config", "Cursor", "User", "globalStorage");
      const winAppData = path.join(homeDir, "Roaming");
      const winStorage = path.join(winAppData, "Cursor", "User", "globalStorage");
      await fs.mkdir(linuxStorage, { recursive: true });
      await fs.mkdir(winStorage, { recursive: true });

      const linuxRoots = await getDefaultSearchRoots([], {
        homeDir,
        workingDirectory,
        platform: "linux"
      });
      const winRoots = await getDefaultSearchRoots([], {
        homeDir,
        workingDirectory,
        platform: "win32",
        winAppData
      });

      expect(linuxRoots).toContain(linuxStorage);
      expect(linuxRoots).not.toContain(winStorage);
      expect(winRoots).toContain(winStorage);
      expect(winRoots).not.toContain(linuxStorage);
    } finally {
      await fs.rm(homeDir, { recursive: true, force: true });
      await fs.rm(workingDirectory, { recursive: true, force: true });
    }
  });
});

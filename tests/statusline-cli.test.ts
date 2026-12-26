import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const tempDirs: string[] = [];

async function tempPath(name: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-statusline-cli-"));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("statusline CLI safety", () => {
  it("prints agent discovery JSON without touching the TokenTrace app data directory", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "agent", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const manifest = JSON.parse(result.stdout);
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.discoveryCommands).toContainEqual(["tokentrace", "agent", "--json"]);
    expect(manifest.privacy.localFirst).toBe(true);
  });

  it("prints roadmap status JSON without touching the TokenTrace app data directory", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "roadmap", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const roadmap = JSON.parse(result.stdout);
    expect(roadmap.version).toBe("0.12.0");
    expect(roadmap.release.releaseAllowed).toBe(true);
    expect(roadmap.cards).toHaveLength(10);
    expect(roadmap.handoff.schemaVersion).toBe("tokentrace.roadmap.v2");
  });

  it("prints Claude setup JSON without touching the TokenTrace app data directory", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "statusline", "setup", "claude"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("\"statusLine\"");
    expect(result.stdout).toContain("\"command\": \"tokentrace statusline claude\"");
  });

  it("prints help for statusline --help and -h without touching TOKENTRACE_HOME", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    for (const flag of ["--help", "-h"]) {
      const result = spawnSync(
        process.execPath,
        ["bin/tokentrace.js", "statusline", flag],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            ...process.env,
            TOKENTRACE_HOME: blockedHome,
            TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
            DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
          }
        }
      );

      expect(result.status, flag).toBe(0);
      expect(result.stderr, flag).toBe("");
      expect(result.stdout, flag).toContain("Usage:");
      expect(result.stdout, flag).toContain("tokentrace statusline claude");
    }
  });

  it("reports unavailable status input for empty, malformed, or non-object stdin JSON", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    for (const stdin of ["", "{bad", "null", "123", "true", "\"foo\"", "[]"]) {
      const result = spawnSync(
        process.execPath,
        ["bin/tokentrace.js", "statusline", "claude"],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          input: stdin,
          timeout: 25_000,
          env: {
            ...process.env,
            TOKENTRACE_HOME: blockedHome,
            TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
            DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
          }
        }
      );

      expect(result.status, `stdin=${stdin}`).toBe(0);
      expect(result.stderr, `stdin=${stdin}`).toBe("");
      expect(result.stdout.trim(), `stdin=${stdin}`).toBe(
        "TokenTrace | Claude | status input unavailable"
      );
    }
  });

  it("prints help for statusline setup claude --help without touching TOKENTRACE_HOME", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = spawnSync(
      process.execPath,
      ["bin/tokentrace.js", "statusline", "setup", "claude", "--help"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {
          ...process.env,
          TOKENTRACE_HOME: blockedHome,
          TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
          DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
        }
      }
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage:");
    expect(result.stdout).toContain("tokentrace statusline setup claude");
    expect(result.stdout).not.toContain("\"statusLine\"");
  });

  it("rejects unknown options on statusline setup claude", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = spawnSync(
      process.execPath,
      ["bin/tokentrace.js", "statusline", "setup", "claude", "--bogus"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {
          ...process.env,
          TOKENTRACE_HOME: blockedHome,
          TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
          DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
        }
      }
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Unknown option: --bogus");
  });

  it("prints usage for reset --help without creating or touching TOKENTRACE_HOME", async () => {
    const missingHome = await tempPath("missing-home");

    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "reset", "--help"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        TOKENTRACE_HOME: missingHome,
        TOKENTRACE_DB: path.join(missingHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(missingHome, "tokentrace.db")}`
      }
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: tokentrace reset");
    await expect(fs.stat(missingHome)).rejects.toThrow();
  });

  it("rejects unknown options on reset before touching the database", async () => {
    const missingHome = await tempPath("missing-home");

    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "reset", "--bogus"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        TOKENTRACE_HOME: missingHome,
        TOKENTRACE_DB: path.join(missingHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(missingHome, "tokentrace.db")}`
      }
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Unknown option: --bogus");
    await expect(fs.stat(missingHome)).rejects.toThrow();
  });

  it("prints help for repair and report subcommand forms without touching databases", async () => {
    const missingHome = await tempPath("missing-home");
    const defaultDb = path.join(process.cwd(), ".tokentrace", "tokentrace.db");
    const defaultDbExistedBefore = await fs
      .stat(defaultDb)
      .then(() => true)
      .catch(() => false);
    const env = {
      ...process.env,
      TOKENTRACE_HOME: missingHome,
      TOKENTRACE_DB: path.join(missingHome, "tokentrace.db"),
      DATABASE_URL: `file:${path.join(missingHome, "tokentrace.db")}`
    };

    const cases: Array<{ args: string[]; expected: string }> = [
      { args: ["repair", "set-parser", "/tmp/x", "--help"], expected: "tokentrace repair set-parser" },
      { args: ["repair", "--json", "--help"], expected: "tokentrace repair [--json]" },
      { args: ["report", "--list-saved", "--help"], expected: "Usage: tokentrace report" },
      { args: ["report", "--saved", "weekly", "--help"], expected: "Usage: tokentrace report" }
    ];

    for (const testCase of cases) {
      const result = spawnSync(process.execPath, ["bin/tokentrace.js", ...testCase.args], {
        cwd: process.cwd(),
        encoding: "utf8",
        env
      });

      expect(result.status, JSON.stringify(testCase.args) + ": " + result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(testCase.expected);
    }

    await expect(fs.stat(missingHome)).rejects.toThrow();
    const defaultDbExistsAfter = await fs
      .stat(defaultDb)
      .then(() => true)
      .catch(() => false);
    expect(defaultDbExistsAfter).toBe(defaultDbExistedBefore);
  });

  it("does not treat -h after -- or as a flag value as a help short-circuit", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");
    const env = {
      ...process.env,
      TOKENTRACE_HOME: blockedHome,
      TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
      DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
    };

    const afterDoubleDash = spawnSync(process.execPath, ["bin/tokentrace.js", "scan", "--", "-h"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env
    });
    expect(afterDoubleDash.status).not.toBe(0);
    expect(afterDoubleDash.stdout).not.toContain("Usage: tokentrace scan");

    const asFlagValue = spawnSync(
      process.execPath,
      ["bin/tokentrace.js", "repair", "set-parser", "/tmp/x", "--note", "-h"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env
      }
    );
    expect(asFlagValue.status).not.toBe(0);
    expect(asFlagValue.stdout).not.toContain("Usage:");
  });

  it("treats piped Claude statusLine JSON as status-line input instead of starting the dashboard", async () => {
    const blockedHome = await tempPath("not-a-directory");
    await fs.writeFile(blockedHome, "blocked");

    const result = spawnSync(process.execPath, ["bin/tokentrace.js"], {
      cwd: process.cwd(),
      encoding: "utf8",
      input: JSON.stringify({
        transcript_path: path.join(os.tmpdir(), "missing-token-trace-transcript.jsonl"),
        model: { display_name: "Claude" },
        cost: { total_cost_usd: 0.01 }
      }),
      timeout: 25_000,
      env: {
        ...process.env,
        TOKENTRACE_HOME: blockedHome,
        TOKENTRACE_DB: path.join(blockedHome, "tokentrace.db"),
        DATABASE_URL: `file:${path.join(blockedHome, "tokentrace.db")}`
      }
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("TokenTrace | Claude");
    expect(result.stdout).not.toContain("Starting TokenTrace at");
  });
});

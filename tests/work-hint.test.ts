import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isCiEnvironment,
  isWorkHintDisabledByEnv,
  shouldEmitWorkHint,
  stripWorkHintFlag,
  WORK_HINT_LINE
} from "@/src/cli/work-hint";

const tempDirs: string[] = [];

const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "BUILDKITE",
  "JENKINS_URL",
  "TF_BUILD"
] as const;

async function tempHome() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-work-hint-"));
  tempDirs.push(dir);
  return dir;
}

function cleanLocalEnv(home: string, overrides: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of CI_ENV_VARS) {
    delete env[key];
  }
  delete env.BASEFRAME_NO_WORK_HINT;
  delete env.TOKENTRACE_DB;
  delete env.DATABASE_URL;
  return {
    ...env,
    TOKENTRACE_HOME: home,
    ...overrides
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("work-hint pure helpers", () => {
  it("uses the exact static hint line", () => {
    expect(WORK_HINT_LINE).toBe(
      "Using this at work? https://www.baseframelabs.com/team (set BASEFRAME_NO_WORK_HINT=1 to hide)"
    );
  });

  it("detects CI env vars and treats 0/false/empty as non-CI", () => {
    expect(isCiEnvironment({})).toBe(false);
    expect(isCiEnvironment({ CI: "0" })).toBe(false);
    expect(isCiEnvironment({ CI: "false" })).toBe(false);
    expect(isCiEnvironment({ CI: "FALSE" })).toBe(false);
    expect(isCiEnvironment({ CI: "" })).toBe(false);
    expect(isCiEnvironment({ GITHUB_ACTIONS: "false" })).toBe(false);

    for (const key of CI_ENV_VARS) {
      expect(isCiEnvironment({ [key]: "true" }), key).toBe(true);
      expect(isCiEnvironment({ [key]: "1" }), key).toBe(true);
    }
    expect(isCiEnvironment({ JENKINS_URL: "https://ci.example.com" })).toBe(true);
  });

  it("checks BASEFRAME_NO_WORK_HINT values", () => {
    expect(isWorkHintDisabledByEnv({})).toBe(false);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: "0" })).toBe(false);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: "false" })).toBe(false);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: "1" })).toBe(true);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: "true" })).toBe(true);
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: "YES" })).toBe(true);
  });

  it("strips --no-work-hint before subcommand execution while keeping wrapped run args intact", () => {
    expect(stripWorkHintFlag(["doctor"])).toEqual({ args: ["doctor"], noWorkHint: false });
    expect(stripWorkHintFlag(["doctor", "--no-work-hint"])).toEqual({
      args: ["doctor"],
      noWorkHint: true
    });
    expect(stripWorkHintFlag(["--no-work-hint", "status"])).toEqual({
      args: ["status"],
      noWorkHint: true
    });
    expect(stripWorkHintFlag(["run", "echo", "--no-work-hint"])).toEqual({
      args: ["run", "echo", "--no-work-hint"],
      noWorkHint: false
    });
    expect(stripWorkHintFlag(["doctor", "--", "--no-work-hint"])).toEqual({
      args: ["doctor", "--", "--no-work-hint"],
      noWorkHint: false
    });
  });

  it("emits for human-readable subcommands locally and suppresses machine/long-lived/error modes", () => {
    expect(shouldEmitWorkHint({ args: ["doctor"], env: {} })).toBe(true);
    expect(shouldEmitWorkHint({ args: ["status"], env: {} })).toBe(true);
    expect(shouldEmitWorkHint({ args: ["digest"], env: {} })).toBe(true);

    // Explicit opt-outs & CI
    expect(shouldEmitWorkHint({ args: ["doctor"], noWorkHint: true, env: {} })).toBe(false);
    expect(shouldEmitWorkHint({ args: ["doctor"], env: { CI: "true" } })).toBe(false);
    expect(shouldEmitWorkHint({ args: ["doctor"], env: { GITHUB_ACTIONS: "true" } })).toBe(false);
    expect(shouldEmitWorkHint({ args: ["doctor"], env: { BASEFRAME_NO_WORK_HINT: "1" } })).toBe(false);

    // Non-zero exit code
    expect(shouldEmitWorkHint({ args: ["doctor"], env: {}, exitCode: 1 })).toBe(false);

    // Suppressed commands & flags
    const suppressedArgs: string[][] = [
      [],
      ["serve"],
      ["mcp"],
      ["mcp", "selftest", "--json"],
      ["chatgpt-app"],
      ["run", "echo", "hi"],
      ["statusline", "claude"],
      ["statusline", "setup", "claude"],
      ["watch", "--session"],
      ["--version"],
      ["-v"],
      ["--help"],
      ["-h"],
      ["help"],
      ["doctor", "--help"],
      ["doctor", "-h"],
      ["doctor", "--json"],
      ["report"],
      ["report", "--since", "yesterday"],
      ["report", "--type", "weekly-usage"],
      ["report", "--saved", "weekly"],
      ["report", "--markdown"],
      ["report", "--html"],
      ["report", "--csv"],
      ["report", "--list-saved", "--json"],
      ["report", "--saved", "weekly", "--format", "json"],
      ["report", "--saved", "weekly", "--format=html"],
      ["pricing", "refresh"]
    ];

    for (const args of suppressedArgs) {
      expect(shouldEmitWorkHint({ args, env: {} }), JSON.stringify(args)).toBe(false);
    }

    expect(shouldEmitWorkHint({ args: ["report", "--list-saved"], env: {} })).toBe(true);
  });
});

describe("work-hint CLI integration", () => {
  it("emits the hint once locally on a successful human-readable run", async () => {
    const home = await tempHome();
    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "status"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: cleanLocalEnv(home)
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const occurrences = result.stdout.split(WORK_HINT_LINE).length - 1;
    expect(occurrences).toBe(1);
    expect(result.stdout.trimEnd().endsWith(WORK_HINT_LINE)).toBe(true);
  });

  it("hides the hint when CI=true or GITHUB_ACTIONS=true", async () => {
    const home = await tempHome();

    for (const ciEnv of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }] as const) {
      const result = spawnSync(process.execPath, ["bin/tokentrace.js", "status"], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: cleanLocalEnv(home, ciEnv)
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain(WORK_HINT_LINE);
    }
  });

  it("hides the hint when BASEFRAME_NO_WORK_HINT=1", async () => {
    const home = await tempHome();
    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "status"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: cleanLocalEnv(home, { BASEFRAME_NO_WORK_HINT: "1" })
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain(WORK_HINT_LINE);
  });

  it("hides the hint and does not reject --no-work-hint as an unknown flag", async () => {
    const home = await tempHome();
    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "status", "--no-work-hint"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: cleanLocalEnv(home)
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(WORK_HINT_LINE);
  });

  it("hides the hint when --json is passed", async () => {
    const home = await tempHome();
    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "status", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: cleanLocalEnv(home)
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(WORK_HINT_LINE);
    expect(() => JSON.parse(result.stdout)).not.toThrow();
  });

  it("hides the hint for default Markdown report output", async () => {
    const home = await tempHome();
    const result = spawnSync(process.execPath, ["bin/tokentrace.js", "report"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: cleanLocalEnv(home)
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(WORK_HINT_LINE);
  });
});

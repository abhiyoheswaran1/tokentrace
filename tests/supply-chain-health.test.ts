import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-supply-chain-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.resetModules();
  vi.doUnmock("node:child_process");
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("getSupplyChainHealth", () => {
  it("returns not-run when scripts/security-ioc.mjs is absent in cwd", async () => {
    const dir = await makeTempDir();
    const originalCwd = process.cwd();
    const originalRoot = process.env.TOKENTRACE_PACKAGE_ROOT;
    delete process.env.TOKENTRACE_PACKAGE_ROOT;
    process.chdir(dir);

    try {
      const { getSupplyChainHealth } = await import("@/src/lib/supply-chain-health");
      const result = getSupplyChainHealth();
      expect(result.status).toBe("not-run");
      expect(result.findings).toBe(0);
      expect(result.summary).toContain("unavailable");
      expect(typeof result.checkedAt).toBe("number");
    } finally {
      process.chdir(originalCwd);
      if (originalRoot === undefined) delete process.env.TOKENTRACE_PACKAGE_ROOT;
      else process.env.TOKENTRACE_PACKAGE_ROOT = originalRoot;
    }
  });

  it("returns passed when the IOC script exits with status 0", async () => {
    const dir = await makeTempDir();
    const scriptDir = path.join(dir, "scripts");
    await fs.mkdir(scriptDir, { recursive: true });
    await fs.writeFile(path.join(scriptDir, "security-ioc.mjs"), "console.log('Supply-chain IOC scan passed:');\n");

    const originalCwd = process.cwd();
    process.chdir(dir);

    try {
      const { getSupplyChainHealth } = await import("@/src/lib/supply-chain-health");
      const result = getSupplyChainHealth();
      expect(result.status).toBe("passed");
      expect(result.findings).toBe(0);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("counts all '- ' finding lines and summarizes the first finding detail on failure", async () => {
    const dir = await makeTempDir();
    const scriptDir = path.join(dir, "scripts");
    await fs.mkdir(scriptDir, { recursive: true });
    await fs.writeFile(
      path.join(scriptDir, "security-ioc.mjs"),
      [
        "console.error('Supply-chain IOC scan failed:');",
        "console.error('- project: package.json: known malicious package version foo@1.0.0');",
        "console.error('- project: .github/workflows/ci.yml: workflow uses pull_request_target');",
        "process.exit(1);"
      ].join("\n")
    );

    const originalCwd = process.cwd();
    process.chdir(dir);

    try {
      const { getSupplyChainHealth } = await import("@/src/lib/supply-chain-health");
      const result = getSupplyChainHealth();
      expect(result.status).toBe("failed");
      expect(result.findings).toBe(2);
      expect(result.summary).toContain("package.json: known malicious package version foo@1.0.0");
      expect(result.summary).not.toBe("Supply-chain IOC scan failed:");
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("handles spawn and timeout errors without crashing or ignoring result.error", async () => {
    const dir = await makeTempDir();
    const scriptDir = path.join(dir, "scripts");
    await fs.mkdir(scriptDir, { recursive: true });
    await fs.writeFile(path.join(scriptDir, "security-ioc.mjs"), "");

    const timeoutError = Object.assign(new Error("spawnSync ETIMEDOUT /secret/host/path"), { code: "ETIMEDOUT" });
    const spawnMock = vi
      .fn()
      .mockReturnValueOnce({ status: null, stdout: "", stderr: "", error: timeoutError })
      .mockReturnValueOnce({
        status: null,
        stdout: "",
        stderr: "",
        error: Object.assign(new Error("spawnSync ENOENT /secret/bin"), { code: "ENOENT" })
      });

    vi.doMock("node:child_process", async () => {
      const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
      return { ...actual, spawnSync: spawnMock };
    });

    const originalCwd = process.cwd();
    process.chdir(dir);

    try {
      const { getSupplyChainHealth } = await import("@/src/lib/supply-chain-health");
      const timedOut = getSupplyChainHealth();
      expect(timedOut.status).toBe("failed");
      expect(timedOut.findings).toBe(0);
      expect(timedOut.summary).toMatch(/timed out/i);
      expect(timedOut.summary).not.toContain("/secret/host/path");

      const spawnFailed = getSupplyChainHealth();
      expect(spawnFailed.status).toBe("failed");
      expect(spawnFailed.findings).toBe(0);
      expect(spawnFailed.summary).toContain("ENOENT");
      expect(spawnFailed.summary).not.toContain("/secret/bin");
    } finally {
      process.chdir(originalCwd);
    }
  });
});

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { SupplyChainHealth } from "@/src/lib/scan-health";

function resolveIocScript(): { scriptPath: string; root: string } | null {
  const cwd = process.cwd();
  const cwdScript = path.join(cwd, "scripts", "security-ioc.mjs");
  if (fs.existsSync(cwdScript)) {
    return { scriptPath: cwdScript, root: cwd };
  }

  const envRoot = process.env.TOKENTRACE_PACKAGE_ROOT?.trim();
  if (envRoot) {
    const envScript = path.join(envRoot, "scripts", "security-ioc.mjs");
    if (fs.existsSync(envScript)) {
      return { scriptPath: envScript, root: envRoot };
    }
  }

  return null;
}

function formatSpawnError(error: Error): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ETIMEDOUT") {
    return "Supply-chain IOC check timed out.";
  }
  return code ? `Supply-chain IOC check failed to run (${code}).` : "Supply-chain IOC check failed to run.";
}

export function getSupplyChainHealth(): SupplyChainHealth {
  const resolved = resolveIocScript();
  if (!resolved) {
    return {
      status: "not-run",
      checkedAt: Date.now(),
      findings: 0,
      summary: "Supply-chain IOC script is unavailable in this runtime directory."
    };
  }

  const result = spawnSync(process.execPath, [resolved.scriptPath, "--no-home"], {
    cwd: resolved.root,
    encoding: "utf8",
    timeout: 12_000
  });

  if (result.error) {
    return {
      status: "failed",
      checkedAt: Date.now(),
      findings: 0,
      summary: formatSpawnError(result.error)
    };
  }

  if (result.status === 0) {
    return {
      status: "passed",
      checkedAt: Date.now(),
      findings: 0,
      summary: "No known Shai-Hulud-style package, lockfile, hook, or local config indicators were found in this package."
    };
  }

  const stderrLines = (result.stderr ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const stdoutLines = (result.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const output = [...stdoutLines, ...stderrLines].join("\n");
  const findingLines = stderrLines.filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim());
  const match = output.match(/(\d+)\s+finding/);
  const findings = findingLines.length > 0 ? findingLines.length : match ? Number(match[1]) : 1;
  const summary =
    findingLines[0] ||
    stderrLines[0] ||
    stdoutLines[0] ||
    "Supply-chain IOC check needs review.";

  return {
    status: "failed",
    checkedAt: Date.now(),
    findings,
    summary
  };
}

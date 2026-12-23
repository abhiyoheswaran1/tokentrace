import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import packageJson from "@/package.json";
import { createCliContext } from "@/src/cli/context.js";
import { copyDashboardSource } from "@/src/cli/runtime.js";
import { describe, expect, it } from "vitest";

describe("package trust policy", () => {
  it("keeps npm install free of lifecycle scripts", () => {
    expect(packageJson.scripts).not.toHaveProperty("preinstall");
    expect(packageJson.scripts).not.toHaveProperty("install");
    expect(packageJson.scripts).not.toHaveProperty("postinstall");
  });

  it("keeps generated Next server bundles readable for package scanners", () => {
    const nextConfig = readFileSync(join(process.cwd(), "next.config.mjs"), "utf8");

    expect(nextConfig).toContain("serverMinification: false");
  });

  it("does not publish generated Next.js output in the npm package", () => {
    expect(packageJson.files).not.toContain(".next/BUILD_ID");
    expect(packageJson.files).not.toContain(".next/*.json");
    expect(packageJson.files).not.toContain(".next/server");
    expect(packageJson.files).not.toContain(".next/static");
  });

  it("declares common local dev origins and the dev indicator preference", () => {
    const nextConfig = readFileSync(join(process.cwd(), "next.config.mjs"), "utf8");

    expect(nextConfig).toContain("allowedDevOrigins");
    expect(nextConfig).toContain("devIndicators: false");
    expect(nextConfig).toContain('"127.0.0.1"');
    expect(nextConfig).toContain('"localhost"');
  });

  it("keeps production CSP strict while allowing React dev diagnostics to run", () => {
    const nextConfig = readFileSync(join(process.cwd(), "next.config.mjs"), "utf8");

    expect(nextConfig).toContain("const scriptSrc");
    expect(nextConfig).toContain('process.env.NODE_ENV === "production"');
    expect(nextConfig).toContain('"script-src \'self\' \'unsafe-inline\'"');
    expect(nextConfig).toContain('"script-src \'self\' \'unsafe-inline\' \'unsafe-eval\'"');
    expect(nextConfig).toContain("scriptSrc,");
  });

  it("declares a patched Next.js dependency floor", () => {
    expect(packageJson.dependencies.next).toBe("^16.2.6");
  });

  it("points package metadata and README links to the product page and creator site", () => {
    const readme = readFileSync(join(process.cwd(), "README.md"), "utf8");

    expect(packageJson.homepage).toBe("https://www.baseframelabs.com/apps/tokentrace");
    expect(packageJson.author).toMatchObject({
      name: "Abhi Yoheswaran",
      url: "https://www.abhiyoheswaran.com"
    });
    expect(readme).toContain("[Website](https://www.baseframelabs.com/apps/tokentrace)");
    expect(readme).toContain("[Source](https://github.com/abhiyoheswaran1/tokentrace)");
    expect(readme).toContain("Open source by [Abhi Yoheswaran](https://www.abhiyoheswaran.com).");
  });

  it("declares patched dependency floors for production audit findings", () => {
    expect(packageJson.dependencies["drizzle-orm"]).toBe("^0.45.2");
    expect(packageJson.overrides?.postcss).toBe("^8.5.15");
    expect(packageJson.dependencies).not.toHaveProperty("date-fns");
  });

  it("runs CLI and packed-install smoke checks before package release checks complete", () => {
    expect(packageJson.scripts["smoke:cli"]).toContain("scripts/smoke-cli.mjs");
    expect(packageJson.scripts["smoke:packed"]).toContain("scripts/smoke-packed-install.mjs");
    expect(packageJson.scripts["release:check"]).toContain("npm run smoke:cli");
    expect(packageJson.scripts["release:check"]).toContain("npm run smoke:packed");
    expect(packageJson.scripts["release:check"]).toContain("npm run security:ioc");
    expect(packageJson.scripts["release:check"]).toContain("npm run security:package");
  });

  it("publishes agent discovery docs, schema, and CLI bin entry", () => {
    expect(packageJson.bin).toEqual({ tokentrace: "bin/tokentrace.js" });
    expect(packageJson.mcpName).toBe("io.github.abhiyoheswaran1/tokentrace");
    expect(packageJson.files).toEqual(
      expect.arrayContaining([
        "bin",
        "middleware.ts",
        "TOKENTRACE_AGENT.md",
        "llms.txt",
        "docs/CHATGPT_APP_RELEASE.md",
        "server.json",
        "docs/CHATGPT_APP_PROTOTYPE.md",
        "docs/agent-adoption.md",
        "docs/agent-discovery.schema.json"
      ])
    );
  });

  it("ships middleware.ts in the copied dashboard runtime", () => {
    const context = createCliContext({
      binMetaUrl: pathToFileURL(join(process.cwd(), "bin", "tokentrace.js")).href
    });
    const targetRoot = mkdtempSync(join(os.tmpdir(), "tokentrace-dashboard-copy-"));

    try {
      copyDashboardSource(context, targetRoot);
      expect(existsSync(join(targetRoot, "middleware.ts"))).toBe(true);
      expect(existsSync(join(targetRoot, "next.config.mjs"))).toBe(true);
    } finally {
      rmSync(targetRoot, { recursive: true, force: true });
    }
  });

  it("package inspection enforces the release-hardening payload contract", () => {
    const inspectScript = readFileSync(join(process.cwd(), "scripts/package-inspect.mjs"), "utf8");

    expect(inspectScript).toContain("requiredPackageFiles");
    expect(inspectScript).toContain("middleware.ts");
    expect(inspectScript).toContain("TOKENTRACE_AGENT.md");
    expect(inspectScript).toContain("docs/CHATGPT_APP_RELEASE.md");
    expect(inspectScript).toContain("docs/CHATGPT_APP_PROTOTYPE.md");
    expect(inspectScript).toContain("docs/agent-adoption.md");
    expect(inspectScript).toContain("docs/agent-discovery.schema.json");
    expect(inspectScript).toContain("server.json");
    expect(inspectScript).toContain("bin/tokentrace.js");
    expect(inspectScript).toContain("executable");
  });

  it("runs a supply-chain IOC scan during local and CI release checks", () => {
    const scanner = readFileSync(join(process.cwd(), "scripts/security-ioc.mjs"), "utf8");
    const securityWorkflow = readFileSync(join(process.cwd(), ".github/workflows/security.yml"), "utf8");

    expect(packageJson.scripts["security:ioc"]).toBe("node scripts/security-ioc.mjs");
    expect(scanner).toContain("CVE-2026-45321");
    expect(scanner).toContain("gh-token-monitor");
    expect(scanner).toContain("pull_request_target");
    expect(securityWorkflow).toContain("npm run security:ioc -- --no-home");
  });

  it("packed install smoke covers agent discovery and roadmap commands", () => {
    const smokeScript = readFileSync(join(process.cwd(), "scripts/smoke-packed-install.mjs"), "utf8");

    expect(smokeScript).toContain("agent");
    expect(smokeScript).toContain("capabilities");
    expect(smokeScript).toContain("roadmap");
    expect(smokeScript).toContain("chatgpt-app");
    expect(smokeScript).toContain("mcp");
    expect(smokeScript).toContain("selftest");
    expect(smokeScript).toContain("get_agent_guide");
    expect(smokeScript).toContain("schemaVersion");
    expect(smokeScript).toContain("releaseAllowed");
  });
});

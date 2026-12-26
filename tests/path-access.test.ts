import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PathAccessError, resolveReadablePath } from "@/src/lib/path-access";

const tempDirs: string[] = [];

async function tempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentrace-path-access-"));
  tempDirs.push(dir);
  // realpath so comparisons survive macOS /var -> /private/var symlinking.
  return fs.realpath(dir);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("resolveReadablePath", () => {
  it("resolves a file inside the OS temp dir (an allowed root)", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "usage.jsonl");
    await fs.writeFile(file, "{}\n");

    const resolved = await resolveReadablePath(file);
    expect(resolved).toBe(await fs.realpath(file));
  });

  it("resolves a file inside an explicitly configured extra root", async () => {
    const dir = await tempDir();
    const sub = path.join(dir, "nested");
    await fs.mkdir(sub);
    const file = path.join(sub, "log.json");
    await fs.writeFile(file, "{}");

    const resolved = await resolveReadablePath(file, { extraRoots: [dir] });
    expect(resolved).toBe(await fs.realpath(file));
  });

  it("rejects a relative path", async () => {
    await expect(resolveReadablePath("relative/path.json")).rejects.toMatchObject({
      code: "invalid"
    });
  });

  it("rejects an empty path", async () => {
    await expect(resolveReadablePath("   ")).rejects.toBeInstanceOf(PathAccessError);
  });

  it("reports not_found for a non-existent absolute path inside a root", async () => {
    const dir = await tempDir();
    await expect(resolveReadablePath(path.join(dir, "missing.json"))).rejects.toMatchObject({
      code: "not_found"
    });
  });

  it("forbids reading a system file outside all allowed roots", async () => {
    // /etc/hosts exists on macOS/Linux and is outside home/temp/configured roots.
    await expect(resolveReadablePath("/etc/hosts")).rejects.toMatchObject({
      code: "forbidden"
    });
  });

  it("blocks a symlink that escapes the allowed roots", async () => {
    const dir = await tempDir();
    const link = path.join(dir, "escape.json");
    try {
      await fs.symlink("/etc/hosts", link);
    } catch {
      return; // environment without symlink permission; nothing to assert
    }
    await expect(resolveReadablePath(link)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("rejects a path containing null bytes as invalid without echoing it", async () => {
    const dir = await tempDir();
    const badPath = path.join(dir, "bad\0usage.jsonl");
    await expect(resolveReadablePath(badPath)).rejects.toMatchObject({
      code: "invalid",
      message: "File path must not contain null bytes."
    });
  });

  it("reports forbidden for a path inside an unreadable directory", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      return;
    }
    const dir = await tempDir();
    const locked = path.join(dir, "locked");
    const file = path.join(locked, "usage.jsonl");
    await fs.mkdir(locked);
    await fs.writeFile(file, "{}\n");
    await fs.chmod(locked, 0o000);
    try {
      await expect(resolveReadablePath(file)).rejects.toMatchObject({
        code: "forbidden"
      });
    } finally {
      await fs.chmod(locked, 0o755);
    }
  });

  it("allows files and directories starting with '..' inside a root while rejecting traversal", async () => {
    const dir = await tempDir();
    const dotDotFile = path.join(dir, "..usage.jsonl");
    const dotDotDir = path.join(dir, "..logs");
    const nestedFile = path.join(dotDotDir, "usage.json");
    await fs.writeFile(dotDotFile, "{}\n");
    await fs.mkdir(dotDotDir);
    await fs.writeFile(nestedFile, "{}");

    expect(await resolveReadablePath(dotDotFile, { extraRoots: [dir] })).toBe(
      await fs.realpath(dotDotFile)
    );
    expect(await resolveReadablePath(nestedFile, { extraRoots: [dir] })).toBe(
      await fs.realpath(nestedFile)
    );
    await expect(resolveReadablePath(path.join(dir, "..", "outside.jsonl"))).rejects.toMatchObject(
      {
        code: expect.stringMatching(/^(forbidden|not_found)$/)
      }
    );
  });
});

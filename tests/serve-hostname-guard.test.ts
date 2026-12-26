import { describe, expect, it } from "vitest";
import {
  assertHostnameAllowed,
  formatServeUrl,
  formatUrlHostname,
  isLoopbackHostname,
  normalizeBindHostname,
  parseServeOptions
} from "@/src/cli/serve.js";

describe("serve hostname guard", () => {
  it("recognises loopback hostnames", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]", "LOCALHOST"]) {
      expect(isLoopbackHostname(host)).toBe(true);
    }
  });

  it("treats bind-all and LAN addresses as non-loopback", () => {
    for (const host of ["0.0.0.0", "192.168.1.10", "10.0.0.5", "::", "myhost.local"]) {
      expect(isLoopbackHostname(host)).toBe(false);
    }
  });

  it("allows loopback binds without any override", () => {
    expect(() => assertHostnameAllowed("127.0.0.1", {})).not.toThrow();
    expect(() => assertHostnameAllowed("localhost", {})).not.toThrow();
    expect(() => assertHostnameAllowed("::1", {})).not.toThrow();
    expect(() => assertHostnameAllowed("[::1]", {})).not.toThrow();
  });

  it("refuses non-loopback binds by default and explains the risk", () => {
    expect(() => assertHostnameAllowed("0.0.0.0", {})).toThrow(/non-loopback/i);
    expect(() => assertHostnameAllowed("0.0.0.0", {})).toThrow(/TOKENTRACE_ALLOW_REMOTE/);
  });

  it("permits non-loopback binds only when explicitly opted in", () => {
    expect(() => assertHostnameAllowed("0.0.0.0", { TOKENTRACE_ALLOW_REMOTE: "1" })).not.toThrow();
    expect(() => assertHostnameAllowed("192.168.1.10", { TOKENTRACE_ALLOW_REMOTE: "1" })).not.toThrow();
  });

  it("normalizes IPv6 bind hosts and brackets IPv6 URLs", () => {
    expect(normalizeBindHostname("::1")).toBe("::1");
    expect(normalizeBindHostname("[::1]")).toBe("::1");
    expect(normalizeBindHostname(" 127.0.0.1 ")).toBe("127.0.0.1");

    expect(formatUrlHostname("::1")).toBe("[::1]");
    expect(formatUrlHostname("[::1]")).toBe("[::1]");
    expect(formatUrlHostname("::")).toBe("[::]");
    expect(formatUrlHostname("127.0.0.1")).toBe("127.0.0.1");
    expect(formatUrlHostname("localhost")).toBe("localhost");

    expect(formatServeUrl("::1", 3030)).toBe("http://[::1]:3030");
    expect(formatServeUrl("[::1]", 3030)).toBe("http://[::1]:3030");
    expect(formatServeUrl("127.0.0.1", 3030)).toBe("http://127.0.0.1:3030");
    expect(() => new URL(formatServeUrl("::1", 3030))).not.toThrow();
    expect(() => new URL(formatServeUrl("[::1]", 3030))).not.toThrow();
  });

  it("falls back to PORT and default hostname when TOKENTRACE_* env vars are empty", () => {
    expect(parseServeOptions([], { TOKENTRACE_PORT: "", PORT: "3210" }).port).toBe(3210);
    expect(parseServeOptions([], { TOKENTRACE_PORT: "4040", PORT: "3210" }).port).toBe(4040);
    expect(parseServeOptions([], { TOKENTRACE_PORT: "", PORT: "" }).port).toBeNull();
    expect(parseServeOptions([], { TOKENTRACE_HOSTNAME: "" }).hostname).toBe("127.0.0.1");
  });
});

import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, middleware } from "@/middleware";

function matchesMiddleware(pathname: string): boolean {
  const matcher = new RegExp(`^${config.matcher}$`);
  return matcher.test(pathname);
}

describe("middleware", () => {
  it("matches page and API routes while excluding static assets", () => {
    for (const pathname of ["/", "/sessions", "/sessions/123", "/debug", "/settings", "/api/analytics"]) {
      expect(matchesMiddleware(pathname), `expected matcher to include ${pathname}`).toBe(true);
    }

    for (const pathname of [
      "/_next/static/chunks/main.js",
      "/_next/image",
      "/favicon.ico",
      "/icon.svg"
    ]) {
      expect(matchesMiddleware(pathname), `expected matcher to exclude ${pathname}`).toBe(false);
    }
  });

  it("blocks non-loopback Host headers on SSR page routes with 421", async () => {
    for (const pathname of ["/", "/sessions", "/debug"]) {
      const request = new NextRequest(`http://evil.example.com:3030${pathname}`, {
        method: "GET",
        headers: { host: "evil.example.com:3030" }
      });

      const response = middleware(request);
      expect(response.status, pathname).toBe(421);
      const body = await response.json();
      expect(body.error).toMatch(/loopback/i);
    }
  });

  it("allows loopback GET / and HEAD / requests through", () => {
    for (const method of ["GET", "HEAD"]) {
      const request = new NextRequest("http://127.0.0.1:3030/", {
        method,
        headers: { host: "127.0.0.1:3030" }
      });

      const response = middleware(request);
      expect(response.status, method).toBe(200);
      expect(response.headers.get("x-middleware-next"), method).toBe("1");
    }
  });
});

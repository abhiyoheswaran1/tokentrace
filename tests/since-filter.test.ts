import { describe, expect, it } from "vitest";
import { resolveSinceFilter } from "@/src/lib/since-filter";

describe("since filter", () => {
  it("resolves yesterday and ISO dates into deterministic analytics filters", () => {
    const now = new Date("2026-05-13T15:30:00");

    expect(resolveSinceFilter("yesterday", { now })).toMatchObject({
      label: "Since yesterday",
      filters: {
        from: new Date("2026-05-12T00:00:00").getTime(),
        to: undefined
      }
    });
    expect(resolveSinceFilter("2026-05-01", { now })).toMatchObject({
      label: "Since 2026-05-01",
      filters: {
        from: new Date("2026-05-01T00:00:00").getTime(),
        to: undefined
      }
    });
  });

  it("uses the latest scan timestamp for --since last-scan and falls back to all time", () => {
    expect(
      resolveSinceFilter("last-scan", {
        now: new Date("2026-05-13T15:30:00"),
        latestScanStartedAt: 1_800_000_000_000
      })
    ).toEqual({
      label: "Since latest scan",
      filters: { from: 1_800_000_000_000, to: undefined }
    });

    expect(resolveSinceFilter("last-scan", { now: new Date("2026-05-13T15:30:00") })).toEqual({
      label: "All time",
      filters: {}
    });
  });

  it("rejects unsupported relative periods", () => {
    expect(() => resolveSinceFilter("soon", { now: new Date("2026-05-13T15:30:00") })).toThrow(
      "Unsupported --since value"
    );
  });

  it("keeps yesterday at local midnight across midnight spring-forward transitions", () => {
    const previousTz = process.env.TZ;
    process.env.TZ = "America/Havana";
    try {
      const springForwardNoon = new Date(2026, 2, 8, 12);
      const resolved = resolveSinceFilter("yesterday", { now: springForwardNoon });
      const from = new Date(resolved.filters.from as number);

      expect([from.getFullYear(), from.getMonth() + 1, from.getDate(), from.getHours(), from.getMinutes(), from.getSeconds()]).toEqual([
        2026, 3, 7, 0, 0, 0
      ]);
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});

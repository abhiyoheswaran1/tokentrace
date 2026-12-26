import { describe, expect, it } from "vitest";
import { buildDataConfidenceScore } from "@/src/lib/data-confidence";

describe("data confidence score", () => {
  it("rewards exact tokens, priced costs, parser confidence, and fresh scans", () => {
    const score = buildDataConfidenceScore({
      totalInteractions: 10,
      exactTokenInteractions: 8,
      tokenizerEstimateInteractions: 2,
      simpleEstimateInteractions: 0,
      unknownTokenInteractions: 0,
      pricedCostInteractions: 10,
      unknownCostInteractions: 0,
      parserConfidence: 0.95,
      scanFreshness: "fresh"
    });

    expect(score.score).toBeGreaterThanOrEqual(90);
    expect(score.grade).toBe("high");
    expect(score.drivers[0]).toContain("Token coverage");
  });

  it("shows fix drivers when data has simple estimates, unknown costs, and stale scans", () => {
    const score = buildDataConfidenceScore({
      totalInteractions: 10,
      exactTokenInteractions: 2,
      tokenizerEstimateInteractions: 1,
      simpleEstimateInteractions: 4,
      unknownTokenInteractions: 3,
      pricedCostInteractions: 4,
      unknownCostInteractions: 6,
      parserConfidence: 0.4,
      scanFreshness: "stale"
    });

    expect(score.score).toBeLessThan(60);
    expect(score.grade).toBe("low");
    expect(score.drivers.join(" ")).toContain("Repair unknown costs");
    expect(score.drivers.join(" ")).toContain("Run a fresh scan");
  });

  it("handles zero interactions as empty without NaN drivers", () => {
    const score = buildDataConfidenceScore({
      totalInteractions: 0,
      exactTokenInteractions: 0,
      tokenizerEstimateInteractions: 0,
      simpleEstimateInteractions: 0,
      unknownTokenInteractions: 0,
      pricedCostInteractions: 0,
      unknownCostInteractions: 0,
      parserConfidence: null,
      scanFreshness: "no-scan"
    });

    expect(score.grade).toBe("empty");
    expect(Number.isInteger(score.score)).toBe(true);
    expect(score.score).toBeGreaterThanOrEqual(0);
    expect(score.score).toBeLessThanOrEqual(100);
    expect(score.drivers.join(" ")).not.toContain("NaN");
  });

  it("guards against NaN, Infinity, and negative counts and parserConfidence", () => {
    const cases = [
      {
        totalInteractions: Number.NaN,
        exactTokenInteractions: Number.NaN,
        tokenizerEstimateInteractions: Number.POSITIVE_INFINITY,
        simpleEstimateInteractions: -5,
        unknownTokenInteractions: Number.NaN,
        pricedCostInteractions: Number.POSITIVE_INFINITY,
        unknownCostInteractions: Number.NaN,
        parserConfidence: Number.NaN,
        scanFreshness: "fresh" as const
      },
      {
        totalInteractions: Number.POSITIVE_INFINITY,
        exactTokenInteractions: 10,
        tokenizerEstimateInteractions: 0,
        simpleEstimateInteractions: 0,
        unknownTokenInteractions: 0,
        pricedCostInteractions: Number.POSITIVE_INFINITY,
        unknownCostInteractions: 0,
        parserConfidence: Number.POSITIVE_INFINITY,
        scanFreshness: "stale" as const
      },
      {
        totalInteractions: 10,
        exactTokenInteractions: Number.NaN,
        tokenizerEstimateInteractions: Number.NEGATIVE_INFINITY,
        simpleEstimateInteractions: 0,
        unknownTokenInteractions: 0,
        pricedCostInteractions: Number.NaN,
        unknownCostInteractions: -2,
        parserConfidence: Number.NaN,
        scanFreshness: "fresh" as const
      }
    ];

    for (const input of cases) {
      const score = buildDataConfidenceScore(input);
      expect(Number.isFinite(score.score)).toBe(true);
      expect(Number.isInteger(score.score)).toBe(true);
      expect(score.score).toBeGreaterThanOrEqual(0);
      expect(score.score).toBeLessThanOrEqual(100);
      expect(score.drivers.join(" ")).not.toContain("NaN");
      expect(score.drivers.join(" ")).not.toContain("Infinity");
      if (!Number.isFinite(input.totalInteractions) || input.totalInteractions <= 0) {
        expect(score.grade).toBe("empty");
      }
    }
  });
});

import { describe, expect, it } from "vitest";
import { buildUsageGuardrailProgress } from "@/src/lib/usage-guardrails";

describe("usage guardrails", () => {
  it("marks monthly limits as warning or exceeded from local month-to-date usage", () => {
    const progress = buildUsageGuardrailProgress({
      guardrails: {
        monthlyCostLimitUsd: 100,
        monthlyTokenLimit: 1_000,
        scoped: [
          {
            id: "project-token-trace",
            scope: "project",
            name: "TokenTrace",
            monthlyCostLimitUsd: 50,
            monthlyTokenLimit: 500,
            warningThreshold: 0.7
          }
        ]
      },
      usage: {
        cost: 85,
        tokens: 1_250,
        scoped: [
          {
            scope: "project",
            name: "TokenTrace",
            cost: 40,
            tokens: 300
          }
        ]
      },
      now: new Date("2026-05-11T12:00:00.000Z")
    });

    expect(progress.monthLabel).toBe("May 2026");
    expect(progress.cost).toMatchObject({
      configured: true,
      used: 85,
      limit: 100,
      percent: 0.85,
      remaining: 15,
      status: "warning"
    });
    expect(progress.tokens).toMatchObject({
      configured: true,
      used: 1_250,
      limit: 1_000,
      percent: 1.25,
      remaining: 0,
      status: "exceeded"
    });
    expect(progress.scoped[0]).toMatchObject({
      scope: "project",
      name: "TokenTrace",
      cost: {
        used: 40,
        limit: 50,
        status: "warning"
      },
      tokens: {
        used: 300,
        limit: 500,
        status: "ok"
      }
    });
  });

  it("keeps unconfigured guardrails explicit instead of inventing limits", () => {
    const progress = buildUsageGuardrailProgress({
      guardrails: {
        monthlyCostLimitUsd: null,
        monthlyTokenLimit: null,
        scoped: []
      },
      usage: {
        cost: 12.5,
        tokens: 500,
        scoped: []
      },
      now: new Date("2026-05-11T12:00:00.000Z")
    });

    expect(progress.cost).toMatchObject({
      configured: false,
      limit: null,
      status: "not-configured"
    });
    expect(progress.tokens).toMatchObject({
      configured: false,
      limit: null,
      status: "not-configured"
    });
    expect(progress.scoped).toEqual([]);
  });

  it("treats non-finite, zero, and negative limits as unconfigured and sanitizes usage and thresholds", () => {
    const progress = buildUsageGuardrailProgress({
      guardrails: {
        monthlyCostLimitUsd: Number.NaN,
        monthlyTokenLimit: Number.POSITIVE_INFINITY,
        scoped: [
          {
            id: "zero-limit",
            scope: "project",
            name: "Zero",
            monthlyCostLimitUsd: 0,
            monthlyTokenLimit: -100,
            warningThreshold: Number.NaN
          },
          {
            id: "low-threshold",
            scope: "project",
            name: "Low",
            monthlyCostLimitUsd: 100,
            monthlyTokenLimit: 100,
            warningThreshold: 0
          },
          {
            id: "high-threshold",
            scope: "project",
            name: "High",
            monthlyCostLimitUsd: 100,
            monthlyTokenLimit: 100,
            warningThreshold: 1.5
          }
        ]
      },
      usage: {
        cost: Number.NaN,
        tokens: Number.POSITIVE_INFINITY,
        scoped: [
          { scope: "project", name: "Zero", cost: Number.NaN, tokens: 10 },
          { scope: "project", name: "Low", cost: 0, tokens: 15 },
          { scope: "project", name: "High", cost: 99, tokens: 98 }
        ]
      },
      now: new Date("2026-05-11T12:00:00.000Z")
    });

    expect(progress.cost).toMatchObject({
      configured: false,
      used: 0,
      limit: null,
      percent: 0,
      remaining: null,
      status: "not-configured"
    });
    expect(progress.tokens).toMatchObject({
      configured: false,
      used: 0,
      limit: null,
      percent: 0,
      remaining: null,
      status: "not-configured"
    });
    expect(progress.scoped[0]).toMatchObject({
      warningThreshold: 0.8,
      cost: { configured: false, used: 0, limit: null, status: "not-configured" },
      tokens: { configured: false, used: 10, limit: null, status: "not-configured" }
    });
    expect(progress.scoped[1]).toMatchObject({
      warningThreshold: 0.1,
      cost: { configured: true, used: 0, status: "ok" },
      tokens: { configured: true, used: 15, status: "warning" }
    });
    expect(progress.scoped[2]).toMatchObject({
      warningThreshold: 0.99,
      cost: { configured: true, used: 99, status: "warning" },
      tokens: { configured: true, used: 98, status: "ok" }
    });
  });

  it("sums scoped usage entries whose names differ only by case", () => {
    const progress = buildUsageGuardrailProgress({
      guardrails: {
        monthlyCostLimitUsd: null,
        monthlyTokenLimit: null,
        scoped: [
          {
            id: "project-tokentrace",
            scope: "project",
            name: "tokentrace",
            monthlyCostLimitUsd: 100,
            monthlyTokenLimit: 1_000,
            warningThreshold: 0.8
          }
        ]
      },
      usage: {
        cost: 90,
        tokens: 1_100,
        scoped: [
          { scope: "project", name: "TokenTrace", cost: 40, tokens: 450 },
          { scope: "project", name: "tokentrace", cost: 50, tokens: 650 }
        ]
      },
      now: new Date("2026-05-11T12:00:00.000Z")
    });

    expect(progress.scoped[0]).toMatchObject({
      cost: {
        configured: true,
        used: 90,
        percent: 0.9,
        remaining: 10,
        status: "warning"
      },
      tokens: {
        configured: true,
        used: 1_100,
        percent: 1.1,
        remaining: 0,
        status: "exceeded"
      }
    });
  });
});

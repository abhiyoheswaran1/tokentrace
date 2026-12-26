import { describe, expect, it } from "vitest";
import { buildSessionComparisons } from "@/src/lib/session-comparison";
import type { SessionRow } from "@/src/lib/analytics";

function session(overrides: Partial<SessionRow>): SessionRow {
  return {
    id: "session",
    startedAt: 1,
    endedAt: 2,
    title: null,
    sourceFile: "/tmp/session.jsonl",
    tool: "Claude Code",
    provider: "Anthropic",
    project: "TokenTrace",
    projectPath: "/repo/tokentrace",
    models: "claude-sonnet",
    totalTokens: 1_000,
    inputTokens: 400,
    outputTokens: 300,
    cachedTokens: 300,
    reasoningTokens: 0,
    cost: 1,
    costEstimated: false,
    estimatedTokens: false,
    tokenConfidence: "exact",
    parser: "claude-code",
    parserStatus: "imported",
    parserConfidence: 0.99,
    parserReason: null,
    sourceHref: "/sessions?source=%2Ftmp%2Fsession.jsonl",
    parserHref: "/parser-debug?source=%2Ftmp%2Fsession.jsonl",
    pricingHref: "/pricing?model=claude-sonnet",
    interactionCount: 1,
    durationMs: 1_000,
    ...overrides
  };
}

describe("session comparison", () => {
  it("flags sessions that are much larger than peer sessions in the same project tool and model group", () => {
    const comparisons = buildSessionComparisons([
      session({ id: "small-1", totalTokens: 1_000, cost: 1 }),
      session({ id: "small-2", totalTokens: 1_200, cost: 1.1 }),
      session({ id: "large", title: "Large migration", totalTokens: 8_000, cost: 8, sourceHref: "/sessions?source=large" })
    ]);

    expect(comparisons[0]).toMatchObject({
      sessionId: "large",
      severity: "high",
      flag: "token outlier",
      peerSessions: 3,
      href: "/sessions?source=large"
    });
    expect(comparisons[0]!.tokenMultiple).toBeGreaterThan(6);
  });

  it("does not invent peer comparisons for one-off groups", () => {
    const comparisons = buildSessionComparisons([
      session({ id: "only", project: "Solo", totalTokens: 20_000, cost: 20 })
    ]);

    expect(comparisons).toEqual([]);
  });

  it("ranks high-multiple cost outliers ahead of lower-multiple token outliers of the same severity", () => {
    const comparisons = buildSessionComparisons([
      session({ id: "cost-peer-1", project: "CostProj", totalTokens: 1_000, cost: 1 }),
      session({ id: "cost-peer-2", project: "CostProj", totalTokens: 1_000, cost: 1 }),
      session({ id: "cost-outlier", project: "CostProj", totalTokens: 1_500, cost: 15 }),
      session({ id: "token-peer-1", project: "TokenProj", totalTokens: 1_000, cost: 1 }),
      session({ id: "token-peer-2", project: "TokenProj", totalTokens: 1_000, cost: 1 }),
      session({ id: "token-outlier", project: "TokenProj", totalTokens: 5_500, cost: 1 })
    ]);

    expect(comparisons.map((row) => row.sessionId)).toEqual(["cost-outlier", "token-outlier"]);
    expect(comparisons[0]).toMatchObject({ flag: "cost outlier", severity: "high", costMultiple: 15 });
    expect(comparisons[1]).toMatchObject({ flag: "token outlier", severity: "high", tokenMultiple: 5.5 });
  });

  it("normalizes non-finite totalTokens and cost values without yielding NaN multiples", () => {
    const comparisons = buildSessionComparisons([
      session({ id: "peer-1", totalTokens: 1_000, cost: 1 }),
      session({ id: "peer-2", totalTokens: 1_000, cost: 1 }),
      session({ id: "peer-3", totalTokens: 1_000, cost: 1 }),
      session({ id: "peer-4", totalTokens: 1_000, cost: 1 }),
      session({ id: "nan-tokens", totalTokens: Number.NaN, cost: 10 }),
      session({ id: "nan-cost", totalTokens: 8_000, cost: Number.NaN }),
      session({ id: "inf-cost", totalTokens: 6_000, cost: Number.POSITIVE_INFINITY })
    ]);

    expect(comparisons.length).toBe(3);
    for (const row of comparisons) {
      expect(Number.isFinite(row.totalTokens)).toBe(true);
      expect(Number.isFinite(row.tokenMultiple)).toBe(true);
      if (row.cost !== null) expect(Number.isFinite(row.cost)).toBe(true);
      if (row.costMultiple !== null) expect(Number.isFinite(row.costMultiple)).toBe(true);
    }
    expect(comparisons[0]?.sessionId).toBe("nan-tokens");
    expect(comparisons[0]?.tokenMultiple).toBe(0);
    expect(comparisons[0]?.costMultiple).toBe(10);
    const nanCostRow = comparisons.find((row) => row.sessionId === "nan-cost");
    expect(nanCostRow?.cost).toBeNull();
    expect(nanCostRow?.costMultiple).toBeNull();
  });
});

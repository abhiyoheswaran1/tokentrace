import { describe, expect, it } from "vitest";
import { calculateInteractionCost } from "@/src/lib/cost";
import { estimateTokensFromText } from "@/src/lib/token-estimator";

describe("cost engine", () => {
  it("calculates exact interaction cost from configured prices", () => {
    const result = calculateInteractionCost(
      {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadTokens: 100_000,
        cacheWriteTokens: 50_000,
        reasoningTokens: 25_000,
        estimatedTokens: false
      },
      {
        inputTokenPrice: 2,
        outputTokenPrice: 8,
        cachedInputTokenPrice: 0.5,
        cacheWriteTokenPrice: null,
        currency: "USD"
      }
    );

    expect(result.status).toBe("exact");
    expect(result.amount).toBeCloseTo(6.35);
  });

  it("uses explicit cache-write pricing when configured", () => {
    const result = calculateInteractionCost(
      {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 100_000,
        cacheWriteTokens: 100_000,
        reasoningTokens: 0,
        estimatedTokens: false
      },
      {
        inputTokenPrice: 3,
        outputTokenPrice: 15,
        cachedInputTokenPrice: 0.3,
        cacheWriteTokenPrice: 3.75,
        currency: "USD"
      }
    );

    expect(result.amount).toBeCloseTo(0.405);
  });

  it("marks cost unknown when prices are missing", () => {
    const result = calculateInteractionCost(
      {
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        estimatedTokens: true
      },
      {
        inputTokenPrice: null,
        outputTokenPrice: 1,
        cachedInputTokenPrice: null,
        cacheWriteTokenPrice: null,
        currency: "USD"
      }
    );

    expect(result.status).toBe("unknown");
    expect(result.amount).toBeNull();
  });

  it("treats NaN, Infinity, -Infinity, and negative required prices as unknown", () => {
    const usage = {
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      estimatedTokens: false
    };

    for (const badPrice of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) {
      const badInput = calculateInteractionCost(usage, {
        inputTokenPrice: badPrice,
        outputTokenPrice: 1,
        cachedInputTokenPrice: null,
        cacheWriteTokenPrice: null,
        currency: "USD"
      });
      expect(badInput.status).toBe("unknown");
      expect(badInput.amount).toBeNull();

      const badOutput = calculateInteractionCost(usage, {
        inputTokenPrice: 1,
        outputTokenPrice: badPrice,
        cachedInputTokenPrice: null,
        cacheWriteTokenPrice: null,
        currency: "USD"
      });
      expect(badOutput.status).toBe("unknown");
      expect(badOutput.amount).toBeNull();
    }

    const zeroInputWithBadPrice = calculateInteractionCost(
      { ...usage, inputTokens: 0, outputTokens: 0 },
      {
        inputTokenPrice: -1,
        outputTokenPrice: 1,
        cachedInputTokenPrice: null,
        cacheWriteTokenPrice: null,
        currency: "USD"
      }
    );
    expect(zeroInputWithBadPrice.status).toBe("unknown");
    expect(zeroInputWithBadPrice.amount).toBeNull();
  });

  it("falls back to inputTokenPrice for non-finite or negative cache prices", () => {
    for (const badPrice of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5]) {
      const result = calculateInteractionCost(
        {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 1_000_000,
          cacheWriteTokens: 500_000,
          reasoningTokens: 0,
          estimatedTokens: false
        },
        {
          inputTokenPrice: 2,
          outputTokenPrice: 8,
          cachedInputTokenPrice: badPrice,
          cacheWriteTokenPrice: badPrice,
          currency: "USD"
        }
      );

      expect(result.status).toBe("exact");
      expect(result.amount).toBeCloseTo(3);
    }
  });

  it("ignores non-finite and negative token counts without poisoning valid totals", () => {
    const poisonedReasoning = calculateInteractionCost(
      {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadTokens: -100_000,
        cacheWriteTokens: Number.NEGATIVE_INFINITY,
        reasoningTokens: Number.NaN,
        estimatedTokens: false
      },
      {
        inputTokenPrice: 2,
        outputTokenPrice: 8,
        cachedInputTokenPrice: 0.5,
        cacheWriteTokenPrice: 1,
        currency: "USD"
      }
    );

    expect(poisonedReasoning.status).toBe("exact");
    expect(poisonedReasoning.amount).toBeCloseTo(6);

    const infiniteTokensZeroPrice = calculateInteractionCost(
      {
        inputTokens: Number.POSITIVE_INFINITY,
        outputTokens: 250_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        estimatedTokens: false
      },
      {
        inputTokenPrice: 0,
        outputTokenPrice: 4,
        cachedInputTokenPrice: 0,
        cacheWriteTokenPrice: 0,
        currency: "USD"
      }
    );

    expect(infiniteTokensZeroPrice.status).toBe("exact");
    expect(infiniteTokensZeroPrice.amount).toBeCloseTo(1);
  });
});

describe("token estimator", () => {
  it("uses conservative chars divided by four approximation", () => {
    expect(estimateTokensFromText("abcdefghijkl").tokens).toBe(3);
  });
});

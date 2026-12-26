export type PriceConfig = {
  inputTokenPrice: number | null;
  outputTokenPrice: number | null;
  cachedInputTokenPrice: number | null;
  cacheWriteTokenPrice?: number | null;
  currency: string;
};

export type TokenUsageForCost = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  estimatedTokens: boolean;
};

export type CostResult = {
  amount: number | null;
  currency: string;
  estimated: boolean;
  status: "exact" | "estimated" | "unknown";
  explanation: string;
};

function isValidPrice(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function sanitizeTokens(tokens: number): number {
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
}

function pricePart(tokens: number, pricePerMillion: number | null | undefined) {
  const safeTokens = sanitizeTokens(tokens);
  if (!safeTokens || !isValidPrice(pricePerMillion)) return 0;
  return (safeTokens * pricePerMillion) / 1_000_000;
}

export function calculateInteractionCost(
  usage: TokenUsageForCost,
  price: PriceConfig | null | undefined
): CostResult {
  if (!price || !isValidPrice(price.inputTokenPrice) || !isValidPrice(price.outputTokenPrice)) {
    return {
      amount: null,
      currency: price?.currency ?? "USD",
      estimated: usage.estimatedTokens,
      status: "unknown",
      explanation: "No complete provider model rate is configured."
    };
  }

  const cachedInputPrice = isValidPrice(price.cachedInputTokenPrice)
    ? price.cachedInputTokenPrice
    : price.inputTokenPrice;
  const cacheWritePrice = isValidPrice(price.cacheWriteTokenPrice)
    ? price.cacheWriteTokenPrice
    : price.inputTokenPrice;

  const input = pricePart(usage.inputTokens, price.inputTokenPrice);
  const output = pricePart(
    sanitizeTokens(usage.outputTokens) + sanitizeTokens(usage.reasoningTokens),
    price.outputTokenPrice
  );
  const cacheRead = pricePart(usage.cacheReadTokens, cachedInputPrice);
  const cacheWrite = pricePart(usage.cacheWriteTokens, cacheWritePrice);
  const amount = input + output + cacheRead + cacheWrite;

  return {
    amount,
    currency: price.currency,
    estimated: usage.estimatedTokens,
    status: usage.estimatedTokens ? "estimated" : "exact",
    explanation: usage.estimatedTokens
      ? "Token counts were estimated before applying configured prices."
      : "Exact token counts were multiplied by configured prices."
  };
}

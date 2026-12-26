export type DataConfidenceGrade = "high" | "medium" | "low" | "empty";

export type DataConfidenceInput = {
  totalInteractions: number;
  exactTokenInteractions: number;
  tokenizerEstimateInteractions: number;
  simpleEstimateInteractions: number;
  unknownTokenInteractions: number;
  pricedCostInteractions: number;
  unknownCostInteractions: number;
  parserConfidence: number | null;
  scanFreshness: "no-scan" | "no-successful-scan" | "fresh" | "stale";
};

export type DataConfidenceScore = {
  score: number;
  grade: DataConfidenceGrade;
  drivers: string[];
  repairHref: string | null;
};

function nonNegativeFinite(value: number) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function ratio(value: number, total: number) {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(1, value / total));
}

function grade(score: number, totalInteractions: number): DataConfidenceGrade {
  if (totalInteractions <= 0) return "empty";
  if (score >= 85) return "high";
  if (score >= 60) return "medium";
  return "low";
}

export function buildDataConfidenceScore(input: DataConfidenceInput): DataConfidenceScore {
  const total = nonNegativeFinite(input.totalInteractions);
  const exactCount = nonNegativeFinite(input.exactTokenInteractions);
  const tokenizerCount = nonNegativeFinite(input.tokenizerEstimateInteractions);
  const simpleCount = nonNegativeFinite(input.simpleEstimateInteractions);
  const unknownTokenCount = nonNegativeFinite(input.unknownTokenInteractions);
  const pricedCount = nonNegativeFinite(input.pricedCostInteractions);
  const unknownCostCount = nonNegativeFinite(input.unknownCostInteractions);
  const exactRatio = ratio(exactCount, total);
  const tokenizerRatio = ratio(tokenizerCount, total);
  const simpleRatio = ratio(simpleCount, total);
  const unknownTokenRatio = ratio(unknownTokenCount, total);
  const pricedRatio = ratio(pricedCount, total);
  const unknownCostRatio = ratio(unknownCostCount, total);
  const parser =
    input.parserConfidence != null && Number.isFinite(input.parserConfidence)
      ? Math.max(0, Math.min(1, input.parserConfidence))
      : 0.7;
  const freshness =
    input.scanFreshness === "fresh"
      ? 1
      : input.scanFreshness === "stale"
        ? 0.65
        : input.scanFreshness === "no-successful-scan"
          ? 0.3
          : 0;

  const tokenScore = exactRatio * 100 + tokenizerRatio * 82 + simpleRatio * 55 - unknownTokenRatio * 35;
  const costScore = pricedRatio * 100 - unknownCostRatio * 45;
  const score = Math.max(
    0,
    Math.min(100, Math.round(tokenScore * 0.36 + costScore * 0.34 + parser * 100 * 0.18 + freshness * 100 * 0.12))
  );

  const drivers = [
    `Token coverage: ${Math.round((exactRatio + tokenizerRatio) * 100)}% exact or tokenizer-estimated.`,
    `Cost coverage: ${Math.round(pricedRatio * 100)}% priced.`
  ];

  if (unknownCostCount > 0) {
    drivers.push(`Repair unknown costs for ${unknownCostCount.toLocaleString()} interactions.`);
  }
  if (simpleCount > 0 || unknownTokenCount > 0) {
    drivers.push("Improve parser coverage to reduce simple or unknown token estimates.");
  }
  if (input.scanFreshness === "stale") {
    drivers.push("Run a fresh scan.");
  }
  if (input.parserConfidence != null && Number.isFinite(input.parserConfidence) && input.parserConfidence < 0.75) {
    drivers.push("Review parser confidence for this evidence path.");
  }

  return {
    score,
    grade: grade(score, total),
    drivers,
    repairHref: unknownCostCount > 0 ? "/repair" : null
  };
}

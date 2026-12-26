import { formatCurrency, formatTokens } from "@/src/lib/format";

export type MarkdownReportInput = {
  title: string;
  generatedAt: string;
  scopeLabel: string;
  digest: {
    totalTokens: number;
    totalCost: number;
    unknownCostInteractions: number;
    topReviewTitle: string;
    topProjectName: string;
  };
  postSessionReview: {
    headline: string;
    parserWarnings: number;
    unknownCostInteractions: number;
    expensiveSessionTitles: string[];
  };
  accounting: {
    status: string;
    processedTokens: number;
    nonCacheTokens: number;
    cachedTokens: number;
    balanceDeltaTokens: number;
  };
};

function escapeMarkdownInline(value: string) {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_[\]()<>#|]/g, "\\$&");
}

function list(items: string[]) {
  return items.map((item) => `- ${item}`).join("\n");
}

export function renderMarkdownReport(input: MarkdownReportInput) {
  const expensive =
    input.postSessionReview.expensiveSessionTitles.length > 0
      ? input.postSessionReview.expensiveSessionTitles.map(escapeMarkdownInline).join(", ")
      : "None";

  return [
    `# ${escapeMarkdownInline(input.title)}`,
    "",
    `Generated: ${escapeMarkdownInline(input.generatedAt)}`,
    `Scope: ${escapeMarkdownInline(input.scopeLabel)}`,
    "",
    "## Usage Digest",
    list([
      `Tokens: ${formatTokens(input.digest.totalTokens)}`,
      `Cost: ${formatCurrency(input.digest.totalCost)}`,
      `Unknown cost interactions: ${input.digest.unknownCostInteractions.toLocaleString()}`,
      `Top review: ${escapeMarkdownInline(input.digest.topReviewTitle)}`,
      `Top project: ${escapeMarkdownInline(input.digest.topProjectName)}`
    ]),
    "",
    "## Post-Session Review",
    list([
      escapeMarkdownInline(input.postSessionReview.headline),
      `Parser warnings: ${input.postSessionReview.parserWarnings.toLocaleString()}`,
      `Unknown cost interactions: ${input.postSessionReview.unknownCostInteractions.toLocaleString()}`,
      `Expensive sessions: ${expensive}`
    ]),
    "",
    "## Accounting",
    list([
      `Status: ${escapeMarkdownInline(input.accounting.status)}`,
      `Processed tokens: ${formatTokens(input.accounting.processedTokens)}`,
      `Non-cache tokens: ${formatTokens(input.accounting.nonCacheTokens)}`,
      `Cached tokens: ${formatTokens(input.accounting.cachedTokens)}`,
      `Bucket delta: ${formatTokens(Math.abs(input.accounting.balanceDeltaTokens))}`
    ])
  ].join("\n");
}

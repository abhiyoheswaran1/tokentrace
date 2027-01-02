import {
  buildBaseframeCostSummary,
  exportUsage,
  parseExportArgs,
  writeBaseframeCostSummary,
  type ExportCliOptions
} from "@/src/lib/baseframe-export";
import { getAppVersion } from "@/src/lib/app-version";

const args = process.argv.slice(2);
let options: ExportCliOptions;

try {
  options = parseExportArgs(args);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid export arguments.");
  console.error(exportUsage());
  process.exit(1);
}

if (options.help) {
  console.log(exportUsage());
  process.exit(0);
}

if (!options.baseframe) {
  console.error("Specify --baseframe to export a metadata-only Baseframe cost summary.");
  console.error(exportUsage());
  process.exit(1);
}

const [{ getAnalyticsData, getScanTrustData }, { resolveSinceFilter }] = await Promise.all([
  import("@/src/lib/analytics"),
  import("@/src/lib/since-filter")
]);

const trust = getScanTrustData();
const latestRun = trust.health.latestRun;
const since = resolveSinceFilter(options.since, {
  latestScanStartedAt: latestRun?.startedAt ?? null
});
const filters = {
  ...since.filters,
  ...(options.project ? { project: options.project } : {})
};
const data = getAnalyticsData(filters);
const payload = buildBaseframeCostSummary({
  summary: data.summary,
  tools: data.tools,
  models: data.models,
  scope: {
    label: since.label,
    project: options.project
  },
  producerVersion: getAppVersion()
});

if (options.stdout) {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

const writtenPath = await writeBaseframeCostSummary(options.outPath, payload);
if (options.json) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  console.log(
    `Wrote metadata-only Baseframe cost summary to ${writtenPath} (${payload.totals.totalTokens} tokens, $${payload.totals.totalCostUsd.toFixed(4)} USD, ${payload.totals.sessions} sessions).`
  );
}

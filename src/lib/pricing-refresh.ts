import { sqlite } from "@/src/db/client";
import { recalculateInteractionCosts } from "@/src/lib/cost-recalculation";
import { buildUnknownCostRepairWorkbench } from "@/src/lib/unknown-cost-repair";
import { saveUnknownCostReviewWithResolver } from "@/src/lib/unknown-cost-repair/reviews";
import {
  DEFAULT_PRICING_MANIFEST_URL,
  getBundledPricingManifest,
  normalizePricingManifest,
  type PricingManifest
} from "@/src/lib/pricing-manifest";
import {
  buildRepairDelta,
  snapshotRepairWorkbench,
  type RepairDelta,
  type RepairDeltaSnapshot
} from "@/src/lib/repair-delta";

type RefreshOptions = {
  source?: "bundled" | "remote";
  url?: string;
  force?: boolean;
};

export type PricingRefreshResult = {
  source: "bundled" | "remote";
  url: string | null;
  checkedAt: string;
  imported: number;
  updated: number;
  skippedManual: number;
  costsRecalculated: number;
  modelAliasesUpdated: number;
  unknownCostInteractions: number;
  resolvedRepairItems: number;
  repairDelta: RepairDelta;
  error: string | null;
};

const providerNames: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  deepseek: "DeepSeek",
  mistral: "Mistral AI",
  cohere: "Cohere",
  generic: "Generic"
};

function parseMetadata(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function shouldSkipRefresh(rawMetadata: unknown, force: boolean) {
  if (force) return false;
  return parseMetadata(rawMetadata).managedBy === "user";
}

const REMOTE_MANIFEST_TIMEOUT_MS = 5000;
const MAX_PRICING_MANIFEST_BYTES = 2 * 1024 * 1024;

function assertHttpUrl(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid model-rate manifest URL: ${url}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported model-rate manifest URL scheme: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function manifestTooLargeError() {
  return new Error(`Model-rate manifest exceeds maximum allowed size (${MAX_PRICING_MANIFEST_BYTES} bytes).`);
}

function abortReason(signal: AbortSignal) {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("The operation was aborted.", "AbortError");
}

async function readBoundedBodyText(response: Response, signal: AbortSignal): Promise<string> {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_PRICING_MANIFEST_BYTES) {
      void response.body?.cancel().catch(() => {});
      throw manifestTooLargeError();
    }
  }

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    let onAbort: (() => void) | null = null;
    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) {
        void reader.cancel().catch(() => {});
        reject(abortReason(signal));
        return;
      }
      onAbort = () => {
        reject(abortReason(signal));
        void reader.cancel().catch(() => {});
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
      while (true) {
        const readPromise = reader.read();
        readPromise.catch(() => {});
        const { done, value } = await Promise.race([readPromise, aborted]);
        if (signal.aborted) {
          throw abortReason(signal);
        }
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_PRICING_MANIFEST_BYTES) {
          void reader.cancel().catch(() => {});
          throw manifestTooLargeError();
        }
        chunks.push(value);
      }
      if (signal.aborted) {
        throw abortReason(signal);
      }
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      try {
        reader.releaseLock();
      } catch {
        // Ignore if a stalled read is still pending after abort.
      }
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(combined);
  }

  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_PRICING_MANIFEST_BYTES) {
    throw manifestTooLargeError();
  }
  return text;
}

async function fetchRemoteManifest(url: string) {
  const validatedUrl = assertHttpUrl(url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REMOTE_MANIFEST_TIMEOUT_MS);
  try {
    const response = await fetch(validatedUrl, {
      signal: controller.signal,
      headers: {
        accept: "application/json",
        "user-agent": "TokenTrace model-rate refresh"
      }
    });
    if (response.url) {
      assertHttpUrl(response.url);
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`Model-rate manifest request failed with HTTP ${response.status}.`);
    }
    const bodyText = await readBoundedBodyText(response, controller.signal);
    return normalizePricingManifest(JSON.parse(bodyText));
  } finally {
    clearTimeout(timeout);
  }
}

async function loadManifest(options: RefreshOptions) {
  if (options.source === "bundled") {
    return {
      manifest: getBundledPricingManifest(),
      source: "bundled" as const,
      url: null
    };
  }

  const url =
    options.url ??
    process.env.TOKENTRACE_PRICING_MANIFEST_URL ??
    DEFAULT_PRICING_MANIFEST_URL;

  if (process.env.TOKENTRACE_DISABLE_PRICE_REFRESH === "1") {
    return {
      manifest: getBundledPricingManifest(),
      source: "bundled" as const,
      url: null
    };
  }

  return {
    manifest: await fetchRemoteManifest(url),
    source: "remote" as const,
    url
  };
}

function importManifest(manifest: PricingManifest, source: "bundled" | "remote", url: string | null, force: boolean) {
  let imported = 0;
  let updated = 0;
  let skippedManual = 0;
  const effectiveFrom = new Date(manifest.effectiveFrom).getTime();

  const transaction = sqlite.transaction(() => {
    for (const sourceRow of manifest.sources) {
      sqlite
        .prepare("INSERT OR IGNORE INTO providers (id, name, type) VALUES (?, ?, 'llm-provider')")
        .run(sourceRow.providerId, providerNames[sourceRow.providerId] ?? sourceRow.name);
    }

    for (const model of manifest.models) {
      sqlite
        .prepare("INSERT OR IGNORE INTO providers (id, name, type) VALUES (?, ?, 'llm-provider')")
        .run(model.providerId, providerNames[model.providerId] ?? model.providerId);

      const existing = sqlite
        .prepare(
          "SELECT id, raw_metadata FROM models WHERE provider_id = ? AND lower(name) = lower(?)"
        )
        .get(model.providerId, model.name) as
        | { id: string; raw_metadata: unknown }
        | undefined;

      if (existing && shouldSkipRefresh(existing.raw_metadata, force)) {
        skippedManual += 1;
        continue;
      }

      const id = existing?.id ?? model.id;
      const rawMetadata = JSON.stringify({
        managedBy: "tokentrace-pricing-manifest",
        pricingSource: manifest.name,
        pricingManifestSchemaVersion: manifest.schemaVersion,
        pricingRefreshSource: source,
        pricingManifestUrl: url,
        sourceUrl: model.sourceUrl,
        pricingCheckedAt: manifest.checkedAt,
        unit: manifest.unit,
        refreshedAt: new Date().toISOString(),
        note: "Editable public list price. Manual edits are preserved by future refreshes."
      });

      const result = sqlite
        .prepare(
          `INSERT INTO models
            (id, provider_id, name, input_token_price, output_token_price, cached_input_token_price,
             cache_write_token_price, currency, effective_from, raw_metadata)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
            input_token_price = excluded.input_token_price,
            output_token_price = excluded.output_token_price,
            cached_input_token_price = excluded.cached_input_token_price,
            cache_write_token_price = excluded.cache_write_token_price,
            currency = excluded.currency,
            effective_from = excluded.effective_from,
            raw_metadata = excluded.raw_metadata`
        )
        .run(
          id,
          model.providerId,
          model.name,
          model.inputTokenPrice,
          model.outputTokenPrice,
          model.cachedInputTokenPrice,
          model.cacheWriteTokenPrice,
          manifest.currency,
          Number.isNaN(effectiveFrom) ? Date.now() : effectiveFrom,
          rawMetadata
        );

      if (existing) updated += result.changes;
      else imported += result.changes;
    }
  });

  transaction();

  return { imported, updated, skippedManual };
}

function markResolvedPricingRefreshGroups(repairDelta: RepairDelta) {
  if (!repairDelta.resolvedGroups.length) return;
  const transaction = sqlite.transaction(() => {
    for (const group of repairDelta.resolvedGroups) {
      saveUnknownCostReviewWithResolver(
        {
          key: group.key,
          sourceFile: group.sourceFile,
          model: group.model,
          cause: group.cause,
          status: "resolved",
          notes: "Resolved after model-rate refresh recalculated local interaction costs."
        },
        () => ({
          sourceFile: group.sourceFile,
          model: group.model,
          cause: group.cause
        })
      );
    }
  });
  transaction();
}

function pricingRefreshDelta(beforeRepair: RepairDeltaSnapshot) {
  const repairDelta = buildRepairDelta(
    beforeRepair,
    snapshotRepairWorkbench(buildUnknownCostRepairWorkbench())
  );
  markResolvedPricingRefreshGroups(repairDelta);
  return repairDelta;
}

export async function refreshPricing(options: RefreshOptions = {}): Promise<PricingRefreshResult> {
  const beforeRepair = snapshotRepairWorkbench(buildUnknownCostRepairWorkbench());
  try {
    const { manifest, source, url } = await loadManifest(options);
    const result = importManifest(manifest, source, url, Boolean(options.force));
    const recalculation = recalculateInteractionCosts();
    const repairDelta = pricingRefreshDelta(beforeRepair);
    return {
      source,
      url,
      checkedAt: manifest.checkedAt,
      ...result,
      costsRecalculated: recalculation.interactionsUpdated,
      modelAliasesUpdated: recalculation.modelsUpdated,
      unknownCostInteractions: recalculation.unknownCostInteractions,
      resolvedRepairItems: repairDelta.resolvedGroups.length,
      repairDelta,
      error: null
    };
  } catch (error) {
    const fallback = getBundledPricingManifest();
    const result = importManifest(fallback, "bundled", null, Boolean(options.force));
    const recalculation = recalculateInteractionCosts();
    const repairDelta = pricingRefreshDelta(beforeRepair);
    return {
      source: "bundled",
      url: null,
      checkedAt: fallback.checkedAt,
      ...result,
      costsRecalculated: recalculation.interactionsUpdated,
      modelAliasesUpdated: recalculation.modelsUpdated,
      unknownCostInteractions: recalculation.unknownCostInteractions,
      resolvedRepairItems: repairDelta.resolvedGroups.length,
      repairDelta,
      error: error instanceof Error ? error.message : "Model-rate refresh failed."
    };
  }
}

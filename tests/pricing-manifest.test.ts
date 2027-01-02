import { describe, expect, it } from "vitest";
import { getBundledPricingManifest, normalizePricingManifest } from "@/src/lib/pricing-manifest";

describe("pricing manifest normalization", () => {
  it("does not coerce invalid price field types into numeric prices", () => {
    const manifest = normalizePricingManifest({
      schemaVersion: 1,
      models: [
        {
          id: "bad-price-shapes",
          providerId: "openai",
          name: "Bad price shapes",
          inputTokenPrice: true,
          outputTokenPrice: [],
          cachedInputTokenPrice: "",
          cacheWriteTokenPrice: "0.5"
        }
      ]
    });

    expect(manifest.models[0]).toMatchObject({
      inputTokenPrice: null,
      outputTokenPrice: null,
      cachedInputTokenPrice: null,
      cacheWriteTokenPrice: 0.5
    });
  });

  it("treats negative pricing values as unknown instead of valid prices", () => {
    const manifest = normalizePricingManifest({
      schemaVersion: 1,
      models: [
        {
          id: "negative-prices",
          providerId: "openai",
          name: "Negative prices",
          inputTokenPrice: -1,
          outputTokenPrice: "-2"
        }
      ]
    });

    expect(manifest.models[0]).toMatchObject({
      inputTokenPrice: null,
      outputTokenPrice: null
    });
  });

  it("drops malformed source entries and rejects object or whitespace model identifiers", () => {
    const manifest = normalizePricingManifest({
      schemaVersion: 1,
      name: { bad: true },
      effectiveFrom: "   ",
      checkedAt: 12345,
      currency: { code: "EUR" },
      unit: "",
      sources: [
        null,
        "openai",
        { providerId: "", name: "Blank id", url: "https://example.com" },
        { providerId: "xai", name: { bad: true }, url: "https://x.ai" },
        { providerId: "openai", name: "OpenAI", url: "https://openai.com/api/pricing/" },
        { providerId: "anthropic", name: "Anthropic", url: 42 }
      ],
      models: [
        null,
        { id: { bad: true }, providerId: "openai", name: "bad-id" },
        { id: "whitespace-name", providerId: "openai", name: "   " },
        { id: "bad-provider", providerId: {}, name: "Bad Provider" },
        {
          id: "  openai-valid  ",
          providerId: " openai ",
          name: " gpt-test ",
          inputTokenPrice: 1,
          outputTokenPrice: 2,
          sourceUrl: { bad: true }
        }
      ]
    });

    expect(manifest.name).toBe("TokenTrace model-rate manifest");
    expect(manifest.currency).toBe("USD");
    expect(manifest.unit).toBe("USD per 1M tokens");
    expect(manifest.effectiveFrom).not.toBe("   ");
    expect(manifest.checkedAt).not.toBe("12345");
    expect(manifest.sources).toEqual([
      { providerId: "openai", name: "OpenAI", url: "https://openai.com/api/pricing/" },
      { providerId: "anthropic", name: "Anthropic", url: "" }
    ]);
    expect(manifest.models).toEqual([
      {
        id: "openai-valid",
        providerId: "openai",
        name: "gpt-test",
        inputTokenPrice: 1,
        outputTokenPrice: 2,
        cachedInputTokenPrice: null,
        cacheWriteTokenPrice: null,
        sourceUrl: null
      }
    ]);
  });

  it("rejects manifests where every model row has invalid identifiers", () => {
    expect(() =>
      normalizePricingManifest({
        schemaVersion: 1,
        models: [
          { id: {}, providerId: "openai", name: "obj-id" },
          { id: "ws", providerId: "   ", name: "ws-provider" }
        ]
      })
    ).toThrow("Model-rate manifest does not contain any valid model rows.");
  });

  it("ships a refreshed 2027-01-02 bundled manifest covering key coding-agent models", () => {
    const bundled = getBundledPricingManifest();
    const names = new Set(bundled.models.map((model) => model.name));

    expect(bundled.checkedAt).toBe("2027-01-02");
    expect(names.has("gpt-5.3-codex")).toBe(true);
    expect(names.has("o3")).toBe(true);
    expect(names.has("gemini-3-flash")).toBe(true);
    expect(names.has("claude-sonnet-4.7")).toBe(true);
  });
});

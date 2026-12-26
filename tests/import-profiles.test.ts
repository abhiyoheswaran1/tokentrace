import { describe, expect, it } from "vitest";
import {
  builtInImportProfiles,
  enabledImportProfileMatchers,
  importProfileForAdapter,
  normalizeImportProfiles,
  type ImportProfile
} from "@/src/lib/import-profiles";

describe("import profiles", () => {
  it("handles malformed and corrupt profile arrays safely", () => {
    expect(normalizeImportProfiles(null)).toEqual(builtInImportProfiles);
    expect(normalizeImportProfiles("not-an-array")).toEqual(builtInImportProfiles);
    expect(
      normalizeImportProfiles([
        null,
        42,
        {},
        { id: 123, label: "Bad ID", matchers: [".json"] },
        { id: "custom-no-matchers", label: "No matchers", matchers: ["   ", 1] },
        { id: "generic-jsonl", enabled: false }
      ])
    ).toMatchObject(
      builtInImportProfiles.map((profile) =>
        profile.id === "generic-jsonl" ? { ...profile, enabled: false } : profile
      )
    );
  });

  it("sanitizes and deduplicates custom profile IDs and matchers", () => {
    const normalized = normalizeImportProfiles([
      {
        id: "custom-Team Logs!",
        label: "Team Logs",
        kind: "jsonl",
        matchers: [
          ".JSON",
          ".json",
          ".ndjson",
          ".NDJSON",
          "m1",
          "m2",
          "m3",
          "m4",
          "m5",
          "m6",
          "m7",
          "m8",
          "m9",
          "m10",
          "m11",
          "m12"
        ]
      },
      {
        id: "custom-team-logs",
        label: "Duplicate by sanitized ID",
        kind: "text-log",
        matchers: [".txt"]
      },
      {
        id: "non-custom-id",
        label: "Team Logs",
        kind: "text-log",
        matchers: [".log"]
      },
      {
        id: "custom-   ",
        label: "Fallback Label",
        kind: "cursor-chat",
        matchers: [".CSV"]
      }
    ]);

    const custom = normalized.filter((profile) => !profile.builtIn);
    expect(custom.map((profile) => profile.id)).toEqual([
      "custom-team-logs",
      "custom-fallback-label"
    ]);
    expect(custom[0]?.matchers).toHaveLength(12);
    expect(custom[0]?.matchers.slice(0, 3)).toEqual([".json", ".ndjson", "m1"]);
    expect(custom[0]?.matchers).toContain("m10");
    expect(custom[1]?.matchers).toEqual([".csv"]);
  });

  it("lowercases extension matchers in enabledImportProfileMatchers", () => {
    const rawProfiles: ImportProfile[] = [
      {
        id: "custom-upper",
        label: "Upper",
        kind: "jsonl",
        description: "Uppercase extension matchers",
        matchers: [".JSON", ".NDJSON", "Cursor"],
        enabled: true,
        builtIn: false
      },
      {
        id: "custom-disabled",
        label: "Disabled",
        kind: "text-log",
        description: "Disabled profile",
        matchers: [".LOG"],
        enabled: false,
        builtIn: false
      }
    ];

    expect(enabledImportProfileMatchers(rawProfiles)).toEqual([".json", ".ndjson"]);
  });

  it("prefers enabled custom profiles matching the file path over built-in adapters", () => {
    const profiles = normalizeImportProfiles([
      {
        id: "custom-team-export",
        label: "Team Export",
        kind: "jsonl",
        matchers: [".NDJSON", "team-export"],
        enabled: true
      },
      {
        id: "custom-disabled",
        label: "Disabled Export",
        kind: "text-log",
        matchers: ["special"],
        enabled: false
      }
    ]);

    expect(importProfileForAdapter("generic-jsonl", "/tmp/usage.ndjson", profiles)?.id).toBe(
      "custom-team-export"
    );
    expect(importProfileForAdapter("generic-log", "/tmp/special.log", profiles)?.id).toBe(
      "generic-text-log"
    );
    expect(importProfileForAdapter("sqlite-history", undefined, profiles)?.id).toBe(
      "sqlite-history"
    );
    expect(importProfileForAdapter("unknown-adapter", undefined, profiles)).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { toCsv } from "@/src/lib/csv";

describe("csv export", () => {
  it("returns an empty string for empty row arrays", () => {
    expect(toCsv([])).toBe("");
  });

  it("prefixes string cells that start with spreadsheet formula triggers", () => {
    const csv = toCsv([
      {
        eq: "=CMD|'/C calc'!A0",
        plus: "+1+1",
        minus: "-2-3",
        at: "@SUM(1,2)",
        tab: "\t=1+1",
        cr: "\r=1+1",
        paddedEq: "  =1+1",
        paddedPlus: " \t+1",
        paddedMinus: "\n-1",
        paddedAt: "  @SUM(A1)"
      }
    ]);

    const lines = csv.split("\n");
    expect(lines[0]).toBe("eq,plus,minus,at,tab,cr,paddedEq,paddedPlus,paddedMinus,paddedAt");
    const row = lines.slice(1).join("\n");
    expect(row).toBe(
      `'=CMD|'/C calc'!A0,'+1+1,'-2-3,"'@SUM(1,2)",'\t=1+1,"'\r=1+1",'  =1+1,' \t+1,"'\n-1",'  @SUM(A1)`
    );
  });

  it("preserves numeric values including negatives and emits null/undefined as empty strings", () => {
    const csv = toCsv([
      {
        positive: 42,
        negative: -12.5,
        zero: 0,
        missing: null,
        unset: undefined,
        plain: "safe value"
      }
    ]);

    expect(csv).toBe(
      ["positive,negative,zero,missing,unset,plain", "42,-12.5,0,,,safe value"].join("\n")
    );
  });

  it("quotes fields containing commas, quotes, or newlines after neutralization", () => {
    const csv = toCsv([
      {
        note: '=cmd|"a,b"',
        multiline: "line1\nline2"
      }
    ]);

    expect(csv).toBe(
      ["note,multiline", `"'=cmd|""a,b""","line1\nline2"`].join("\n")
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  fillMissingTrendDays,
  timestampJoinCondition,
  timestampWhere
} from "@/src/lib/analytics-query-helpers";

function dayLocal(year: number, month: number, day: number) {
  return new Date(year, month - 1, day).getTime();
}

describe("analytics query helpers", () => {
  it("returns [] immediately for non-finite, out-of-bounds, empty, or inverted trend ranges", () => {
    const start = dayLocal(2026, 5, 1);

    expect(fillMissingTrendDays([], { from: start, to: Number.NaN })).toEqual([]);
    expect(fillMissingTrendDays([], { from: start, to: Number.POSITIVE_INFINITY })).toEqual([]);
    expect(fillMissingTrendDays([], { from: Number.NaN, to: dayLocal(2026, 5, 4) })).toEqual([]);
    expect(fillMissingTrendDays([], { from: start, to: 1e17 })).toEqual([]);
    expect(fillMissingTrendDays([], { from: start, to: 8_640_000_000_000_001 })).toEqual([]);
    expect(fillMissingTrendDays([], { to: -8_640_000_000_000_000 })).toEqual([]);
    expect(fillMissingTrendDays([], { from: start + 3_600_000, to: start + 3_600_000 })).toEqual([]);
    expect(fillMissingTrendDays([], { from: start + 7_200_000, to: start + 3_600_000 })).toEqual([]);
  });

  it("keeps valid sub-day trend ranges as a single calendar day", () => {
    const start = dayLocal(2026, 5, 1);

    expect(fillMissingTrendDays([], { from: start, to: start + 1_000 }).map((point) => point.date)).toEqual([
      "2026-05-01"
    ]);
  });

  it("omits non-finite timestamp bounds in WHERE and JOIN clauses", () => {
    expect(timestampWhere({ from: Number.NaN })).toEqual({ sql: "", params: [] });
    expect(timestampWhere({ from: Number.POSITIVE_INFINITY, to: Number.NEGATIVE_INFINITY })).toEqual({
      sql: "",
      params: []
    });
    expect(timestampWhere({ from: Number.NaN, to: 1_000 })).toEqual({
      sql: "WHERE i.timestamp < ?",
      params: [1_000]
    });

    expect(timestampJoinCondition({ from: Number.NaN })).toEqual({ sql: "", params: [] });
    expect(timestampJoinCondition({ from: 1_000, to: Number.NaN })).toEqual({
      sql: " AND i.timestamp >= ?",
      params: [1_000]
    });
  });
});

import { describe, expect, it } from "vitest";
import { renderMarkdownReport } from "@/src/lib/markdown-report";

describe("markdown report", () => {
  it("renders a deterministic local report with digest, review, and accounting sections", () => {
    const markdown = renderMarkdownReport({
      title: "TokenTrace Local Report",
      generatedAt: "2026-05-13T12:00:00.000Z",
      scopeLabel: "Since yesterday",
      digest: {
        totalTokens: 1_000,
        totalCost: 12.5,
        unknownCostInteractions: 3,
        topReviewTitle: "Repair pricing",
        topProjectName: "TokenTrace"
      },
      postSessionReview: {
        headline: "5 new records imported",
        parserWarnings: 1,
        unknownCostInteractions: 3,
        expensiveSessionTitles: ["Large run"]
      },
      accounting: {
        status: "ready",
        processedTokens: 1_000,
        nonCacheTokens: 800,
        cachedTokens: 200,
        balanceDeltaTokens: 0
      }
    });

    expect(markdown).toContain("# TokenTrace Local Report");
    expect(markdown).toContain("Scope: Since yesterday");
    expect(markdown).toContain("- Tokens: 1.0K");
    expect(markdown).toContain("## Post-Session Review");
    expect(markdown).toContain("- Parser warnings: 1");
    expect(markdown).toContain("## Accounting");
    expect(markdown).not.toContain("[object Object]");
  });

  it("escapes inline Markdown/HTML syntax and collapses newlines in dynamic fields", () => {
    const markdown = renderMarkdownReport({
      title: "Title\n# Injected",
      generatedAt: "2026-05-13T12:00:00.000Z",
      scopeLabel: "Since <script>alert(1)</script>",
      digest: {
        totalTokens: 1_000,
        totalCost: 12.5,
        unknownCostInteractions: 3,
        topReviewTitle: "Check `code` | pipe",
        topProjectName: "proj\r\n- ![x](https://evil.example/a.png) **bold** _em_ <img src=x>"
      },
      postSessionReview: {
        headline: "Imported\n## Heading",
        parserWarnings: 1,
        unknownCostInteractions: 3,
        expensiveSessionTitles: [
          "[click](https://evil.example)\nNext line",
          "path\\to\\file *star* | col"
        ]
      },
      accounting: {
        status: "ok\n<b>bad</b>",
        processedTokens: 1_000,
        nonCacheTokens: 800,
        cachedTokens: 200,
        balanceDeltaTokens: 0
      }
    });

    expect(markdown).toContain("# Title \\# Injected");
    expect(markdown).toContain("Scope: Since \\<script\\>alert\\(1\\)\\</script\\>");
    expect(markdown).toContain("- Top review: Check \\`code\\` \\| pipe");
    expect(markdown).toContain(
      "- Top project: proj - !\\[x\\]\\(https://evil.example/a.png\\) \\*\\*bold\\*\\* \\_em\\_ \\<img src=x\\>"
    );
    expect(markdown).toContain("- Imported \\#\\# Heading");
    expect(markdown).toContain(
      "- Expensive sessions: \\[click\\]\\(https://evil.example\\) Next line, path\\\\to\\\\file \\*star\\* \\| col"
    );
    expect(markdown).toContain("- Status: ok \\<b\\>bad\\</b\\>");
    expect(markdown).not.toContain("![x](");
    expect(markdown).not.toContain("<script>");
    expect(markdown).not.toContain("<img src=x>");
    expect(markdown).not.toContain("\n- ![");
    expect(markdown).not.toContain("\n# Injected");
    expect(markdown).not.toContain("\n## Heading");
  });
});

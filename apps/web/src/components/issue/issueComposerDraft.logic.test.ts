import { describe, expect, it } from "vite-plus/test";
import { planeIssueContextRecord } from "@t3tools/client-runtime/issue-composer";
import { ReviewCommentContextRecord } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isReviewCommentRecord = Schema.is(ReviewCommentContextRecord);

const issue = {
  displayKey: "RPT-12",
  title: "Support [Excel]",
  url: "https://plane.example.com/team/projects/p/issues/i",
  state: { category: "open", name: "In review" },
  priority: "high",
  body: "## Acceptance criteria\n\n- Export workbook",
} as const;

describe("issue draft", () => {
  it("keeps a short label and sends issue details and only the comments already loaded", () => {
    const record = planeIssueContextRecord(
      issue,
      [
        {
          id: "comment",
          author: null,
          createdAt: "2026-12-04T10:12:00Z",
          url: null,
          body: "Keep formatting.",
        },
      ],
      true,
    );
    expect(record.label).toBe("?RPT-12");
    expect(isReviewCommentRecord(record)).toBe(true);
    const draft = record.text;
    expect(draft).toContain("RPT-12 Support \\[Excel\\]");
    expect(draft).toContain("Status: In review · Priority: high");
    expect(draft).toContain("- Export workbook");
    expect(draft).toContain("Keep formatting.");
    expect(draft).toContain("More comments are available in Plane.");
  });
});

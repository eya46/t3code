import { describe, expect, it } from "vite-plus/test";
import { appendIssueComposerDraft } from "./issueComposerDraft";

const issue = {
  displayKey: "RPT-12",
  title: "Support [Excel]",
  url: "https://plane.example.com/team/projects/p/issues/i",
  state: { category: "open", name: "In review" },
  priority: "high",
  body: "## Acceptance criteria\n\n- Export workbook",
} as const;

describe("issue draft", () => {
  it("keeps existing input and appends the issue and only the comments already loaded", () => {
    const draft = appendIssueComposerDraft(
      "My existing prompt  ",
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
    expect(draft).toMatch(/^My existing prompt {2}\n\n/u);
    expect(draft).toContain("RPT-12 Support \\[Excel\\]");
    expect(draft).toContain("Status: In review · Priority: high");
    expect(draft).toContain("- Export workbook");
    expect(draft).toContain("Keep formatting.");
    expect(draft).toContain("More comments are available in Plane.");
  });
});

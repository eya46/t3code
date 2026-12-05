import type {
  IssueDetail,
  IssueListResult,
  IssueState,
  IssueTrackerSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { issueMentionsFilterAvailable, issueWriteAccess } from "./issuePresentation.ts";

const workflow: ReadonlyArray<IssueState> = [
  { category: "open", name: "Backlog" },
  { category: "open", name: "Todo" },
  { category: "open", name: "In Progress" },
  { category: "closed", name: "Done", closeReason: "completed" },
  { category: "closed", name: "Canceled", closeReason: "canceled" },
  { category: "closed", name: "Duplicate", closeReason: "duplicate" },
];

function issue(overrides: { writable?: boolean; setState?: boolean; states?: typeof workflow }) {
  return {
    writable: overrides.writable ?? true,
    state: { category: "open", name: "Todo" },
    states: overrides.states ?? workflow,
    capabilities: {},
    viewerPermissions: { setState: overrides.setState ?? true },
  } as unknown as IssueDetail;
}

describe("issueMentionsFilterAvailable", () => {
  it("hides mentions for Plane alone and keeps them available with an older compatible tracker", () => {
    const listing = (
      ...trackers: ReadonlyArray<Partial<IssueTrackerSummary>>
    ): IssueListResult => ({
      trackers: trackers as ReadonlyArray<IssueTrackerSummary>,
      viewers: {},
      entries: [],
      errors: [],
      nextCursors: {},
    });
    const plane = listing({
      configured: true,
      capabilities: { mentionsFilter: false } as IssueTrackerSummary["capabilities"],
    });
    expect(issueMentionsFilterAvailable([plane])).toBe(false);
    expect(issueMentionsFilterAvailable([plane, listing({ configured: true })])).toBe(true);
  });
});

describe("issueWriteAccess", () => {
  it("offers every other state of the issue's workflow, in the tracker's order", () => {
    expect(issueWriteAccess(issue({}), true).states.map((state) => state.name)).toEqual([
      "Backlog",
      "In Progress",
      "Done",
      "Canceled",
      "Duplicate",
    ]);
  });

  it("offers no state when the issue cannot be moved", () => {
    expect(issueWriteAccess(issue({ setState: false }), true).states).toEqual([]);
    expect(issueWriteAccess(issue({ writable: false }), true).states).toEqual([]);
    expect(issueWriteAccess(issue({}), false).states).toEqual([]);
    expect(issueWriteAccess(issue({ states: [] }), true).states).toEqual([]);
  });
});

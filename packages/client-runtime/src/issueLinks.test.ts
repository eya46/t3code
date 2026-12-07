import {
  EnvironmentId,
  IssueTrackerAccountId,
  IssueTrackerKind,
  ProjectId,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  issueTrackerAssetUrl,
  mayContainIssueTrackerAsset,
  mayContainStandaloneIssueLink,
  resolveIssueLinkTarget,
} from "./issueLinks.ts";

const connections = (hosts: ReadonlyArray<string>) =>
  ({
    trackers: hosts.map((host) => ({
      tracker: "plane",
      displayName: "Plane",
      host,
      connected: true,
      workspace: "team",
    })),
  }) as never;

const project = (id: string, repository: string, origin?: string) =>
  ({
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("env"),
    repositoryIdentity: {
      canonicalKey: `github.com/${repository}`,
      provider: SourceControlProviderKind.make("github"),
      displayName: repository,
      owner: repository.split("/")[0],
      name: repository.split("/")[1],
      ...(origin ? { origin: { canonicalKey: `github.com/${origin}`, displayName: origin } } : {}),
    },
  }) as never;

describe("resolveIssueLinkTarget", () => {
  const projects = [project("p1", "acme/api"), project("p2", "acme/web")];

  it.each([
    {
      name: "reads an issue through the project bound to its repository",
      url: "https://github.com/acme/web/issues/7",
      expected: { projectId: "p2", scope: "acme/web", key: "7" },
    },
    {
      name: "lends a project on the same host to a repository no project is bound to",
      url: "https://github.com/other/repo/issues/9",
      expected: { projectId: "p1", scope: "other/repo", key: "9" },
    },
  ])("$name", ({ url, expected }) => {
    const target = resolveIssueLinkTarget({ url, projects });
    expect(target?.ref).toMatchObject({ tracker: "github", host: "github.com", ...expected });
  });

  it("reads a Linear link through the project bound to its team, else any bound to Linear", () => {
    const trackers = {
      trackers: [
        {
          tracker: IssueTrackerKind.make("linear"),
          displayName: "Linear",
          host: "linear.app",
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
          connected: true,
          account: "julius",
          detail: null,
          workspace: "acme",
          scopes: [],
        },
      ],
      bindings: {
        [ProjectId.make("p1")]: { tracker: IssueTrackerKind.make("linear"), scope: "API" },
        [ProjectId.make("p2")]: {
          tracker: IssueTrackerKind.make("linear"),
          scope: "WEB",
          additionalScopes: ["DOCS"],
        },
      },
    };
    const resolve = (url: string) => resolveIssueLinkTarget({ url, projects, trackers });
    expect(resolve("https://linear.app/acme/issue/WEB-17/fix-it")?.ref).toEqual({
      projectId: "p2",
      tracker: "linear",
      host: "linear.app",
      scope: "WEB",
      key: "WEB-17",
    });
    expect(resolve("https://linear.app/acme/issue/DOCS-4")?.ref).toMatchObject({
      projectId: "p2",
      scope: "DOCS",
    });
    expect(resolve("https://linear.app/acme/issue/OPS-3")?.ref).toMatchObject({
      projectId: "p1",
      scope: "OPS",
      key: "OPS-3",
    });
    expect(resolve("https://linear.app.evil.example/acme/issue/WEB-17")).toBeNull();
    // Team keys repeat across workspaces; only the connected one's links are its issues.
    expect(resolve("https://linear.app/othercorp/issue/WEB-17")).toBeNull();
    expect(
      resolveIssueLinkTarget({ url: "https://linear.app/acme/issue/WEB-17", projects }),
    ).toBeNull();

    // A second account reaches its own workspace, through only the projects bound with it.
    const accountId = IssueTrackerAccountId.make("second");
    const [p1, p2] = [ProjectId.make("p1"), ProjectId.make("p2")];
    const both = (url: string) =>
      resolveIssueLinkTarget({
        url,
        projects,
        trackers: {
          ...trackers,
          accounts: [{ ...trackers.trackers[0]!, accountId, workspace: "othercorp" }],
          bindings: { [p1]: trackers.bindings[p1]! },
          accountBindings: { [p2]: { ...trackers.bindings[p2]!, accountId } },
        },
      })?.ref.projectId;
    expect([
      both("https://linear.app/othercorp/issue/WEB-17"),
      both("https://linear.app/acme/issue/WEB-17"),
    ]).toEqual(["p2", "p1"]);
  });

  it("resolves a Plane issue only through the connected origin and workspace", () => {
    const plane = IssueTrackerKind.make("plane");
    const scope = "aaaaaaaa-0000-0000-0000-000000000001";
    const key = "bbbbbbbb-0000-0000-0000-000000000001";
    const host = "plane.example.com";
    const trackers = {
      trackers: [
        {
          tracker: plane,
          displayName: "Plane",
          host,
          scopeNoun: "project",
          credential: { label: "API key", helpUrl: null },
          connected: true,
          account: "viewer",
          detail: null,
          workspace: "team",
          scopes: [{ key: scope, name: "Reports" }],
        },
      ],
      bindings: { [ProjectId.make("p2")]: { tracker: plane, scope } },
    };
    const path = `/projects/${scope}/issues/${key}`;
    const resolve = (url: string) => resolveIssueLinkTarget({ url, projects, trackers });
    expect(resolve(`https://${host}/team${path}`)?.ref).toEqual({
      projectId: "p2",
      tracker: plane,
      host,
      scope,
      key,
    });
    expect(resolve(`https://${host}.elsewhere.test/team${path}`)).toBeNull();
    expect(resolve(`https://${host}/other${path}`)).toBeNull();
  });

  it.each([
    "https://github.com.evil.example/acme/web/issues/7",
    "https://github.com/acme/web/pull/7",
  ])("leaves %s an ordinary link", (url) => {
    expect(resolveIssueLinkTarget({ url, projects })).toBeNull();
  });
});

describe("issueTrackerAssetUrl", () => {
  const trackers = connections(["plane.example.com"]);
  const path = "/api/assets/v2/workspaces/team/dddddddd-0000-0000-0000-000000000001/";

  it("claims a connected Plane workspace's HTTPS asset URL", () => {
    expect(issueTrackerAssetUrl(trackers, new URL(`https://plane.example.com${path}`))).toBe(
      "plane",
    );
  });
  it.each([
    ["another host", `https://media.invalid${path}`],
    ["another workspace", `https://plane.example.com${path.replace("/team/", "/other/")}`],
    ["a non-asset path", "https://plane.example.com/api/v1/workspaces/"],
    ["plain http", `http://plane.example.com${path}`],
    ["no connections read", undefined],
  ] as const)("leaves %s alone", (_label, url) => {
    expect(
      issueTrackerAssetUrl(
        url === undefined ? undefined : trackers,
        url === undefined ? null : new URL(url),
      ),
    ).toBeNull();
  });
});

describe("mayContainIssueTrackerAsset", () => {
  it.each([
    ["![shot](https://plane.example.com/api/assets/v2/workspaces/team/x/)", true],
    ["![shot](/api/assets/x/)", false],
    ["plain text", false],
  ])("classifies %s as %s", (text, expected) => {
    expect(mayContainIssueTrackerAsset(text)).toBe(expected);
  });
});

describe("mayContainStandaloneIssueLink", () => {
  it.each([
    ["[issue](https://linear.app/acme/issue/WEB-17)", true],
    ["[issue](https://github.com/acme/web/issues/7)", false],
  ])("classifies %s as %s", (text, expected) => {
    expect(mayContainStandaloneIssueLink(text)).toBe(expected);
  });
});

import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { FetchHttpClient, Headers, HttpClient, HttpClientResponse } from "effect/http";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import { make } from "./driver.ts";

const ORIGIN = "https://plane.example.com";
const PROJECT = "aaaaaaaa-0000-0000-0000-000000000001";
const OTHER_PROJECT = "aaaaaaaa-0000-0000-0000-000000000002";
const ISSUE = "bbbbbbbb-0000-0000-0000-000000000001";
const STATE = "cccccccc-0000-0000-0000-000000000001";
const CANCELLED = "cccccccc-0000-0000-0000-000000000002";
const ATTACHMENT = "dddddddd-0000-0000-0000-000000000001";
const RELATED = "bbbbbbbb-0000-0000-0000-000000000002";
const KEY = "test-fixture";
const credential = { token: KEY, fields: { site: `${ORIGIN}/`, workspace: "team" } };
const scope = `/api/v1/workspaces/team/projects/${PROJECT}/`;
const item = `${scope}work-items/${ISSUE}/`;
const target = { cwd: "/work", host: "plane.example.com", scope: PROJECT, key: ISSUE };
const issue = {
  id: ISSUE,
  sequence_id: 17,
  name: "Export workbook",
  priority: "high",
  created_at: "2026-12-01T14:20:00Z",
  updated_at: "2026-12-04T10:12:00Z",
  state: { name: "Review", group: "started" },
  description_html: `<p>Export &amp; verify.</p><h2>Acceptance criteria</h2><ul><li>Readable <strong>XLSX</strong></li></ul><a href='javascript:alert(1)'>No script link</a><img src='/api/assets/v2/workspaces/team/${ATTACHMENT}/' alt='Chart'><img src='https://media.invalid/a.png' alt='External image'>`,
};
const project = { id: PROJECT, name: "Reports", identifier: "RPT" };
const page = (results: unknown[], next: string | null = null) => ({
  results,
  next_page_results: next !== null,
  next_cursor: next,
});

function setup(respond: (url: URL, headers: Headers.Headers) => Response, imageBase = "") {
  const calls: URL[] = [];
  const http = HttpClient.make((req) =>
    Effect.withFiber((fiber) =>
      Effect.sync(() => {
        const url = new URL(req.url);
        for (const [name, value] of req.urlParams.params) {
          if (typeof value === "string") url.searchParams.append(name, value);
        }
        calls.push(url);
        expect(req.method).toBe("GET");
        expect(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect).toBe(
          "error",
        );
        if (url.origin === ORIGIN) {
          expect(req.headers["x-api-key"]).toBe(KEY);
          expect(Context.getOrUndefined(fiber.context, Headers.CurrentRedactedNames)).toContain(
            "x-api-key",
          );
        } else {
          expect(req.headers["x-api-key"]).toBeUndefined();
        }
        return HttpClientResponse.fromWeb(req, respond(url, req.headers));
      }),
    ),
  );
  return {
    tracker: make.pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(
        IssueTrackerHost.IssueTrackerHost,
        IssueTrackerHost.IssueTrackerHost.of({
          credentials: { get: () => Effect.succeedSome(credential) },
        }),
      ),
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            T3CODE_PLANE_ORIGIN: ORIGIN,
            T3CODE_PLANE_IMAGE_BASE_URL: imageBase,
          }),
        ),
      ),
    ),
    calls,
  };
}

const json = (value: unknown) => Response.json(value);
const missing = () => new Response(null, { status: 404 });

describe("Plane tracker", () => {
  it.effect("keeps imported screenshots inline and fetches them without Plane credentials", () =>
    Effect.gen(function* () {
      const base = "http://storage.invalid:9000/public/screenshots/";
      const image = `${base}chart.png`;
      const imageLink = (src: string) =>
        `${ORIGIN}/api/assets/v2/workspaces/team/external-image/${encodeURIComponent(src)}`;
      const { tracker, calls } = setup((url) => {
        if (url.pathname === scope) return json(project);
        if (url.pathname === item)
          return json({
            ...issue,
            description_html: `<p>Screenshot</p><img src="${image}"><img src="http://other.invalid/chart.png">`,
          });
        if (url.href === image)
          return new Response("png", { headers: { "content-type": "image/png" } });
        return missing();
      }, base);
      const api = yield* tracker;
      const detail = yield* api.getIssue(target);
      expect(detail.body).toContain(`![Image](<${imageLink(image)}>)`);
      expect(detail.body).not.toContain(imageLink("http://other.invalid/chart.png"));
      expect(api.mediaUrl?.(new URL(imageLink(image)))?.fileName).toBe("chart.png");
      const beforeFetch = calls.length;
      for (const source of [
        "http://other.invalid/chart.png",
        `${base}../private.png`,
        `${base}sub%2f..%2fprivate.png`,
      ]) {
        expect(yield* api.fetchMedia!({ url: imageLink(source), headers: {} })).toBeNull();
      }
      expect(calls).toHaveLength(beforeFetch);
      const response = yield* api.fetchMedia!({ url: imageLink(image), headers: {} });
      expect(yield* response!.text).toBe("png");
    }),
  );
  it.effect("reads a dashboard image through Plane's public API and does not forward its key", () =>
    Effect.gen(function* () {
      const metadata = `${ORIGIN}/api/v1/workspaces/team/assets/${ATTACHMENT}/`;
      const storage = "https://storage.invalid/asset?signature=test";
      const { tracker, calls } = setup((url, headers) => {
        if (url.href === metadata) {
          expect(headers.range).toBeUndefined();
          return json({ asset_url: storage });
        }
        if (url.href !== storage) return missing();
        expect(headers.range).toBe("bytes=0-2");
        return new Response("png", { status: 206, headers: { "content-type": "image/png" } });
      });
      const api = yield* tracker;
      const path = `/api/assets/v2/workspaces/team/projects/${PROJECT}/${ATTACHMENT}/`;
      expect(api.mediaUrl?.(new URL(`${ORIGIN}${path}`))?.fileName).toContain(ATTACHMENT);
      for (const url of [
        `https://other.invalid${path}`,
        `http://plane.example.com${path}`,
        `${ORIGIN}${path.replace("/team/", "/other/")}`,
        `${ORIGIN}${path}?ignored=1`,
      ]) {
        expect(yield* api.fetchMedia!({ url, headers: {} })).toBeNull();
      }
      expect(calls).toEqual([]);
      const response = yield* api.fetchMedia!({
        url: `${ORIGIN}${path}`,
        headers: { range: "bytes=0-2" },
      });
      expect(response?.status).toBe(206);
      expect(yield* response!.text).toBe("png");
      expect(calls.map((url) => url.href)).toEqual([metadata, storage]);
    }),
  );

  it.effect(
    "probes the configured site and returns project UUIDs across pages, not their names",
    () =>
      Effect.gen(function* () {
        const { tracker } = setup((url) => {
          if (url.pathname === "/api/v1/users/me/")
            return json({ id: "viewer", display_name: "Reviewer" });
          if (url.pathname !== "/api/v1/workspaces/team/projects/") return missing();
          return url.searchParams.get("cursor") === "second"
            ? json(page([{ id: OTHER_PROJECT, name: "Other", identifier: "OTHER" }, project]))
            : json(page([project], "second"));
        });
        const api = yield* tracker;
        expect(yield* api.probeCredential(credential)).toEqual({
          account: "Reviewer",
          workspace: "team",
          scopes: [
            { key: PROJECT, name: "Reports (RPT)" },
            { key: OTHER_PROJECT, name: "Other (OTHER)" },
          ],
        });
      }),
  );

  it.effect("keeps the key off unconfigured sites and rejects foreign links", () =>
    Effect.gen(function* () {
      const { tracker, calls } = setup(() => missing());
      const api = yield* tracker;
      const foreign = "https://other.example.com";
      const rejected = yield* api
        .probeCredential({ ...credential, fields: { ...credential.fields, site: foreign } })
        .pipe(Effect.flip);
      expect(rejected.reason).toBe("unauthenticated");
      expect(calls).toHaveLength(0);
      const path = `/team/projects/${PROJECT}/issues/${ISSUE}`;
      expect(api.parseIssueUrl(new URL(path, foreign))).toBeNull();
      expect(api.parseIssueUrl(new URL(path, ORIGIN))).toEqual({
        host: target.host,
        workspace: "team",
        scope: PROJECT,
        key: ISSUE,
      });
    }),
  );

  it.effect("lists project members for the assignee filter and matches the Plane user's ID", () =>
    Effect.gen(function* () {
      const reviewer = { id: "eeeeeeee-0000-0000-0000-000000000001", display_name: "Reviewer" };
      const owner = { id: "eeeeeeee-0000-0000-0000-000000000002", display_name: "Owner" };
      const { tracker } = setup((url) => {
        switch (url.pathname) {
          case "/api/v1/users/me/":
            return json(reviewer);
          case `${scope}project-members/`:
            return json([owner, reviewer]);
          case scope:
            return json(project);
          case `${scope}states/`:
            return json([]);
          case `${scope}work-items/`:
            return json([{ ...issue, created_by: owner.id, assignees: [reviewer] }]);
          default:
            return missing();
        }
      });
      const api = yield* tracker;
      const candidates = yield* api.listCandidates!(target);
      expect(candidates.assignees).toMatchObject([
        { id: owner.id, login: owner.id, name: "Owner" },
        { id: reviewer.id, login: reviewer.id, name: "Reviewer" },
      ]);
      const input = { ...target, state: "all", sort: "updated", limit: 10 } as const;
      expect(
        (yield* api.listIssues({ ...input, involvement: "all", assignee: owner.id })).items,
      ).toEqual([]);
      const viewer = yield* api.getViewer(target);
      expect(
        (yield* api.listIssues({
          ...input,
          involvement: "assigned",
          viewer,
          assignee: viewer,
        })).items.map((item) => item.key),
      ).toEqual([ISSUE]);
      expect((yield* api.listIssues({ ...input, involvement: "authored", viewer })).items).toEqual(
        [],
      );
    }),
  );

  it.effect(
    "skips nonmatching cursor pages and exposes priority, detail, relations, and older comments",
    () =>
      Effect.gen(function* () {
        const { tracker, calls } = setup((url) => {
          switch (url.pathname) {
            case scope:
              return json(project);
            case `${scope}states/`:
              return json(
                page([
                  { id: STATE, name: "Review", group: "started" },
                  { id: CANCELLED, name: "Archived by QA", group: "cancelled" },
                ]),
              );
            case `${scope}work-items/`:
              expect(url.searchParams.get("order_by")).toBe("-updated_at");
              return url.searchParams.get("cursor") === "second"
                ? json(page([{ ...issue, state: STATE }]))
                : json(
                    page(
                      [
                        {
                          ...issue,
                          name: "Closed",
                          state: { id: CANCELLED, name: "Archived by QA", group: "cancelled" },
                        },
                      ],
                      "second",
                    ),
                  );
            case "/api/v1/workspaces/team/work-items/RPT-17/":
              return json({ ...issue, state: STATE });
            case "/api/v1/workspaces/team/work-items/search/":
              expect(url.searchParams.get("search")).toBe("workbook");
              expect(url.searchParams.get("project_id")).toBe(PROJECT);
              return json({
                issues: [
                  { id: RELATED, project_id: OTHER_PROJECT },
                  { id: ISSUE, project_id: PROJECT },
                ],
              });
            case item:
              return json(issue);
            case `${item}attachments/`:
              return json([
                {
                  id: ATTACHMENT,
                  attributes: { name: "Export.xlsx" },
                  asset_url: "https://storage.invalid/signed",
                },
              ]);
            case `${item}comments/`:
              return url.searchParams.get("cursor") === "older"
                ? json(
                    page([
                      {
                        id: "comment-2",
                        created_at: issue.created_at,
                        comment_html: "<p>Older context</p>",
                      },
                    ]),
                  )
                : json(
                    page(
                      [
                        {
                          id: "comment-1",
                          created_at: issue.updated_at,
                          comment_html: "<p>Use <em>XLSX</em>.</p>",
                        },
                      ],
                      "older",
                    ),
                  );
            case `${item}relations/`:
              return json({ relates_to: [{ project_id: OTHER_PROJECT, issue_id: RELATED }] });
            default:
              return missing();
          }
        });
        const api = yield* tracker;
        const listed = yield* api.listIssues({
          ...target,
          state: "all",
          workflowStateId: STATE,
          involvement: "all",
          sort: "updated",
          limit: 10,
        });
        expect(listed.workflowStates).toEqual([
          { id: STATE, name: "Review", scopeLabel: "RPT" },
          { id: CANCELLED, name: "Archived by QA", scopeLabel: "RPT" },
        ]);
        expect(listed.items).toMatchObject([
          {
            key: ISSUE,
            displayKey: "RPT-17",
            priority: "high",
            state: { name: "Review", category: "open" },
          },
        ]);
        expect(calls.some((url) => url.pathname === item)).toBe(false);
        const searchInput = {
          ...target,
          state: "all",
          involvement: "all",
          sort: "updated",
          limit: 10,
        } as const;
        expect(
          (yield* api.listIssues({ ...searchInput, query: "rpt-17" })).items.map(
            (item) => item.key,
          ),
        ).toEqual([ISSUE]);
        expect(
          (yield* api.listIssues({ ...searchInput, query: "RPT-workbook" })).items.map(
            (item) => item.key,
          ),
        ).toEqual([ISSUE]);
        expect(calls.some((url) => url.pathname.includes(RELATED))).toBe(false);
        const detail = yield* api.getIssue(target);
        expect(detail.viewerPermissions.comment).toBe(false);
        expect(detail.body).toContain("## Acceptance criteria");
        expect(detail.body).toContain("- Readable **XLSX**");
        expect(detail.body).toContain(`/team/projects/${OTHER_PROJECT}/issues/${RELATED}`);
        expect(detail.body).toContain(
          `![Chart](<${ORIGIN}/api/assets/v2/workspaces/team/${ATTACHMENT}/>)`,
        );
        expect(detail.body).toContain("[External image](<https://media.invalid/a.png>)");
        expect(detail.body).toContain(
          `[Export.xlsx](<${ORIGIN}/api/assets/v2/workspaces/team/projects/${PROJECT}/issues/${ISSUE}/attachments/${ATTACHMENT}/>)`,
        );
        expect(detail.body).not.toMatch(/javascript:|!\[External image\]|storage\.invalid/u);
        expect(detail.comments[0]?.body).toBe("Use *XLSX*.");
        expect(detail.commentsCursor).toBe("older");
        const older = yield* api.getComments({ ...target, cursor: "older" });
        expect(older.comments[0]?.body).toBe("Older context");
        expect(older.nextCursor).toBeNull();
      }),
  );
});

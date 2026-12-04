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
  description_html:
    "<p>Export &amp; verify.</p><h2>Acceptance criteria</h2><ul><li>Readable <strong>XLSX</strong></li></ul><a href='javascript:alert(1)'>No script link</a><img src='https://media.invalid/a.png' alt='Chart'>",
};
const project = { id: PROJECT, name: "Reports", identifier: "RPT" };
const page = (results: unknown[], next: string | null = null) => ({
  results,
  next_page_results: next !== null,
  next_cursor: next,
});

function setup(respond: (url: URL) => Response) {
  const calls: URL[] = [];
  const http = HttpClient.make((req) =>
    Effect.withFiber((fiber) =>
      Effect.sync(() => {
        const url = new URL(req.url);
        for (const [name, value] of req.urlParams.params) {
          if (typeof value === "string") url.searchParams.append(name, value);
        }
        calls.push(url);
        expect(url.origin).toBe(ORIGIN);
        expect(req.method).toBe("GET");
        expect(req.headers["x-api-key"]).toBe(KEY);
        expect(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect).toBe(
          "error",
        );
        expect(Context.getOrUndefined(fiber.context, Headers.CurrentRedactedNames)).toContain(
          "x-api-key",
        );
        return HttpClientResponse.fromWeb(req, respond(url));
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
        ConfigProvider.layer(ConfigProvider.fromUnknown({ T3CODE_PLANE_ORIGIN: ORIGIN })),
      ),
    ),
    calls,
  };
}

const json = (value: unknown) => Response.json(value);
const missing = () => new Response(null, { status: 404 });

describe("Plane tracker", () => {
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

  it.effect(
    "skips nonmatching cursor pages and exposes priority, detail, relations, and older comments",
    () =>
      Effect.gen(function* () {
        const { tracker, calls } = setup((url) => {
          switch (url.pathname) {
            case scope:
              return json(project);
            case `${scope}states/`:
              return json(page([{ id: STATE, name: "Review", group: "started" }]));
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
                          state: { name: "Cancelled", group: "cancelled" },
                        },
                      ],
                      "second",
                    ),
                  );
            case item:
              return json(issue);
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
          state: "open",
          involvement: "all",
          sort: "updated",
          limit: 10,
          query: "rpt-17",
        });
        expect(listed.items).toMatchObject([
          {
            key: ISSUE,
            displayKey: "RPT-17",
            priority: "high",
            state: { name: "Review", category: "open" },
          },
        ]);
        expect(calls.some((url) => url.pathname === item)).toBe(false);
        const detail = yield* api.getIssue(target);
        expect(detail.viewerPermissions.comment).toBe(false);
        expect(detail.body).toContain("## Acceptance criteria");
        expect(detail.body).toContain("- Readable **XLSX**");
        expect(detail.body).toContain(`/team/projects/${OTHER_PROJECT}/issues/${RELATED}`);
        expect(detail.body).not.toMatch(/javascript:|media\.invalid/u);
        expect(detail.comments[0]?.body).toBe("Use *XLSX*.");
        expect(detail.commentsCursor).toBe("older");
        const older = yield* api.getComments({ ...target, cursor: "older" });
        expect(older.comments[0]?.body).toBe("Older context");
        expect(older.nextCursor).toBeNull();
      }),
  );
});

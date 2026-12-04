import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type {
  IssueActor,
  IssueCapabilities,
  IssueDetail,
  IssueLabel,
  IssueState,
  StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts";
import type {
  StandaloneIssueTrackerApi,
  TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";
import {
  DEFAULT_PLANE_ORIGIN,
  PLANE_KIND,
  parsePlaneIssueUrl,
  planeId,
  planeOrigin,
} from "../shared/issueUrl.ts";
import * as PlaneApi from "./PlaneApi.ts";
import { error, row, rows, string, type Row } from "./PlaneApi.ts";
import { planeMarkdown } from "./planeMarkdown.ts";

const CAPABILITIES: IssueCapabilities = {
  create: false,
  edit: false,
  comment: false,
  labels: false,
  assignees: false,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: false,
  search: true,
};
const EXPAND = "state,assignees,labels,created_by";
const priority = (value: unknown): IssueDetail["priority"] => {
  switch (value) {
    case "urgent":
    case "high":
    case "medium":
    case "low":
    case "none":
      return value;
    default:
      return undefined;
  }
};
const iso = (value: unknown) =>
  DateTime.make(string(value)).pipe(Option.map(DateTime.formatIso), Option.getOrNull);
const issueUrl = (origin: string, slug: string, scope: string, key: string) =>
  `${origin}/${slug}/projects/${scope}/issues/${key}`;

function actor(value: unknown): IssueActor | null {
  const user = row(value);
  const login = string(user["id"]) || (typeof value === "string" ? value : "");
  return login
    ? {
        login,
        name: string(user["display_name"]) || string(user["first_name"]) || null,
        avatarUrl: null,
      }
    : null;
}

function issueSummary(
  item: Row,
  identifier: string,
  url: string,
  states?: ReadonlyMap<string, Row>,
): TrackerIssueSummary | null {
  const key = string(item["id"]).toLowerCase();
  const sequence = String(item["sequence_id"] ?? "");
  const title = string(item["name"]);
  const createdAt = iso(item["created_at"]);
  const updatedAt = iso(item["updated_at"]) ?? createdAt;
  if (
    !planeId(key) ||
    !/^\d+$/u.test(sequence) ||
    !title ||
    createdAt === null ||
    updatedAt === null
  )
    return null;
  const workflow = states?.get(string(item["state"])) ?? row(item["state"]);
  const group = string(workflow["group"]);
  const closedAt = iso(item["completed_at"]);
  const state: IssueState =
    group === "cancelled"
      ? {
          category: "closed",
          name: string(workflow["name"]) || "Cancelled",
          closeReason: "cancelled",
        }
      : group === "completed" || closedAt !== null
        ? {
            category: "closed",
            name: string(workflow["name"]) || "Completed",
            closeReason: "completed",
          }
        : { category: "open", name: string(workflow["name"]) || "Open" };
  const count = item["comment_count"] ?? item["total_comments"];
  const assignees = (Array.isArray(item["assignees"]) ? item["assignees"] : []).flatMap(
    (user) => actor(user) ?? [],
  );
  const labels = rows(item["labels"]).flatMap((label): IssueLabel[] => {
    const name = string(label["name"]);
    const color = string(label["color"]).replace(/^#/u, "") || null;
    return name ? [{ name, color }] : [];
  });
  const itemPriority = priority(item["priority"]);
  return {
    key,
    displayKey: `${identifier}-${sequence}`,
    title,
    url,
    createdAt,
    updatedAt,
    closedAt,
    state,
    author: actor(item["created_by"]),
    labels,
    assignees,
    commentCount:
      typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : 0,
    ...(itemPriority === undefined ? {} : { priority: itemPriority }),
  };
}

export const make = Effect.gen(function* () {
  const site = yield* Config.String("T3CODE_PLANE_ORIGIN").pipe(
    Config.withDefault(DEFAULT_PLANE_ORIGIN),
    Effect.orElseSucceed(() => ""),
  );
  const origin = planeOrigin(site);
  const displayOrigin = origin ?? DEFAULT_PLANE_ORIGIN;
  const api = yield* PlaneApi.make(origin);
  const standalone: StandaloneIssueTrackerDescriptor = {
    tracker: PLANE_KIND,
    displayName: "Plane",
    host: new URL(displayOrigin).host,
    scopeNoun: "project",
    credential: {
      label: "API key",
      helpUrl: null,
      fields: [
        { key: "site", label: "Plane site URL", placeholder: displayOrigin },
        { key: "workspace", label: "Plane workspace slug", placeholder: "my-team" },
      ],
    },
  };
  type Connection = Effect.Success<ReturnType<typeof api.connection>>;
  const viewer = Effect.fn("PlaneIssueTracker.viewer")(function* (conn: Connection) {
    const account = actor(yield* api.get(conn, "getViewer", ["users", "me"], {}, true));
    return (
      account ?? (yield* error("getViewer", "failed", "Plane did not return the connected user."))
    );
  });
  const projectPath = (scope: string) => ["projects", scope];
  const issuePath = (scope: string, key: string) => [...projectPath(scope), "work-items", key];
  const identifier = Effect.fn("PlaneIssueTracker.identifier")(function* (
    conn: Connection,
    scope: string,
  ) {
    if (!planeId(scope))
      return yield* error("readProject", "not-found", "Invalid Plane project ID.");
    const project = row(yield* api.get(conn, "readProject", projectPath(scope)));
    const code = string(project["identifier"]);
    if (!code)
      return yield* error("readProject", "failed", "Plane did not return the project identifier.");
    return code;
  });
  const readStates = Effect.fn("PlaneIssueTracker.readStates")(function* (
    conn: Connection,
    scope: string,
  ) {
    const states = new Map<string, Row>();
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const result = yield* api.page(conn, "getStates", [...projectPath(scope), "states"], {
        cursor,
        per_page: "100",
      });
      for (const state of result.rows) states.set(string(state["id"]), state);
      if (result.next === null) break;
      cursor = result.next;
    }
    return states;
  });
  const comments = Effect.fn("PlaneIssueTracker.comments")(function* (
    conn: Connection,
    scope: string,
    key: string,
    cursor?: string,
  ) {
    if (!planeId(scope) || !planeId(key))
      return yield* error("getComments", "not-found", "Invalid Plane issue reference.");
    const page = yield* api.page(conn, "getComments", [...issuePath(scope, key), "comments"], {
      cursor,
      expand: "actor",
      per_page: "30",
    });
    return {
      nextCursor: page.next,
      comments: page.rows.flatMap((comment) => {
        const id = string(comment["id"]);
        const createdAt = iso(comment["created_at"]);
        return !id || createdAt === null
          ? []
          : [
              {
                id,
                createdAt,
                author: actor(comment["actor"] ?? comment["created_by"]),
                body: planeMarkdown(
                  string(comment["comment_html"] ?? comment["comment"]),
                  conn.origin,
                ),
                url: null,
              },
            ];
      }),
    };
  });
  const relations = Effect.fn("PlaneIssueTracker.relations")(function* (
    conn: Connection,
    scope: string,
    key: string,
  ) {
    const base = issuePath(scope, key);
    const related = row(
      yield* api.get(conn, "getRelations", [...base, "work-item-relations"]).pipe(
        Effect.catchIf(
          (failure) => failure.reason === "not-found",
          () => api.get(conn, "getRelations", [...base, "relations"]),
        ),
      ),
    );
    return Object.entries(related)
      .flatMap(([kind, values]) => {
        if (!/^[\p{L} _-]{1,48}$/u.test(kind)) return [];
        return rows(values).flatMap((value) => {
          const project = string(value["project_id"]);
          const id = string(value["issue_id"]);
          return planeId(project) && planeId(id)
            ? [
                `- ${kind.replace(/_/gu, " ")}: [${id}](<${issueUrl(conn.origin, conn.slug, project, id)}>)`,
              ]
            : [];
        });
      })
      .slice(0, 100);
  });

  const tracker: StandaloneIssueTrackerApi = {
    kind: PLANE_KIND,
    standalone,
    capabilities: CAPABILITIES,
    parseIssueUrl: (url) => (origin === null ? null : parsePlaneIssueUrl(url, origin)),
    probeCredential: Effect.fn("PlaneIssueTracker.probeCredential")(function* (credential) {
      const conn = yield* api.connection(credential);
      const account = yield* viewer(conn);
      const scopes: Array<{ key: string; name: string }> = [];
      const seenProjects = new Set<string>();
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = yield* api.page(conn, "listProjects", ["projects"], {
          cursor,
          per_page: "100",
        });
        for (const item of page.rows) {
          const key = string(item["id"]).toLowerCase();
          const name = string(item["name"]);
          const code = string(item["identifier"]);
          if (planeId(key) && name && !seenProjects.has(key)) {
            scopes.push({ key, name: code ? `${name} (${code})` : name });
            seenProjects.add(key);
          }
        }
        if (page.next && seenCursors.has(page.next))
          return yield* error("listProjects", "failed", "Plane repeated a pagination cursor.");
        if (page.next) seenCursors.add(page.next);
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      return { account: account.name ?? account.login, workspace: conn.slug, scopes };
    }),
    getViewer: Effect.fn("PlaneIssueTracker.getViewer")(function* () {
      const conn = yield* api.connection();
      return (yield* viewer(conn)).login;
    }),
    listIssues: Effect.fn("PlaneIssueTracker.listIssues")(function* (input) {
      const conn = yield* api.connection();
      const code = yield* identifier(conn, input.scope);
      const search = input.query?.trim().toLowerCase();
      const limit = Math.max(1, Math.min(input.limit, 100));
      let cursor = input.cursor;
      let states: ReadonlyMap<string, Row> | undefined;
      for (let i = 0; i < 4; i++) {
        const page = yield* api.page(
          conn,
          "listIssues",
          [...projectPath(input.scope), "work-items"],
          {
            cursor,
            per_page: String(limit),
            expand: EXPAND,
            order_by: input.sort === "updated" ? "-updated_at" : "-created_at",
            fields:
              "id,sequence_id,name,state,priority,created_at,updated_at,completed_at,created_by,assignees,labels",
          },
        );
        if (states === undefined && page.rows.some((item) => planeId(string(item["state"])))) {
          states = yield* readStates(conn, input.scope);
        }
        const items = page.rows.flatMap((item) => {
          const summary = issueSummary(
            item,
            code,
            issueUrl(conn.origin, conn.slug, input.scope, string(item["id"])),
            states,
          );
          if (summary === null || (input.state !== "all" && summary.state.category !== input.state))
            return [];
          if (
            input.involvement === "assigned" &&
            !summary.assignees.some((user) => user.login === input.viewer)
          )
            return [];
          if (input.involvement === "authored" && summary.author?.login !== input.viewer) return [];
          if (input.involvement === "mentioned") return [];
          if (input.assignee && !summary.assignees.some((user) => user.login === input.assignee))
            return [];
          if (input.labels?.some((name) => !summary.labels.some((label) => label.name === name)))
            return [];
          if (search && !`${summary.displayKey} ${summary.title}`.toLowerCase().includes(search))
            return [];
          return [summary];
        });
        if (items.length > 0 || page.next === null || i === 3)
          return { items, nextCursor: page.next };
        cursor = page.next;
      }
      return { items: [], nextCursor: null };
    }),
    getIssue: Effect.fn("PlaneIssueTracker.getIssue")(function* ({ scope, key }) {
      if (!planeId(scope) || !planeId(key))
        return yield* error("getIssue", "not-found", "Invalid Plane issue reference.");
      const conn = yield* api.connection();
      const [code, data, discussion, related] = yield* Effect.all(
        [
          identifier(conn, scope),
          api.get(conn, "getIssue", issuePath(scope, key), { expand: EXPAND }),
          comments(conn, scope, key).pipe(Effect.option),
          relations(conn, scope, key).pipe(Effect.option),
        ],
        { concurrency: "unbounded" },
      );
      const item = row(data);
      const states = planeId(string(item["state"])) ? yield* readStates(conn, scope) : undefined;
      const summary = issueSummary(
        item,
        code,
        issueUrl(conn.origin, conn.slug, scope, key),
        states,
      );
      if (summary === null || summary.key !== key.toLowerCase())
        return yield* error("getIssue", "failed", "Plane did not return the requested work item.");
      const body = planeMarkdown(
        string(item["description_html"] ?? item["description"]),
        conn.origin,
      );
      const criteria = planeMarkdown(
        string(item["acceptance_criteria_html"] ?? item["acceptance_criteria"]),
        conn.origin,
      );
      const links = Option.getOrElse(related, () => []);
      const conversation = Option.getOrUndefined(discussion);
      return {
        ...summary,
        commentCount: Math.max(summary.commentCount, conversation?.comments.length ?? 0),
        body: [
          body,
          criteria ? `## Acceptance criteria\n\n${criteria}` : "",
          links.length ? `## Related work items\n\n${links.join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        viewer: null,
        viewerPermissions: {
          setState: false,
          comment: false,
          edit: false,
          labels: false,
          assignees: false,
        },
        states: [],
        events: [],
        linkedPullRequests: [],
        comments: conversation?.comments ?? [],
        commentsCursor: conversation?.nextCursor ?? null,
        ...(conversation === undefined ? { commentsUnavailable: true } : {}),
      };
    }),
    getComments: Effect.fn("PlaneIssueTracker.getComments")(function* ({ scope, key, cursor }) {
      return yield* comments(yield* api.connection(), scope, key, cursor);
    }),
  };
  return tracker;
});

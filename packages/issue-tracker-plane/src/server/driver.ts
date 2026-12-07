import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type {
  IssueActor,
  IssueAssigneeCandidate,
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
  assigneeCandidates: true,
  mentionsFilter: false,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: false,
  search: true,
  workflowStates: true,
};
const MEMBER_PAGE_SIZE = 100;
const MAX_MEMBER_PAGES = 5;
const EXPAND = "state,assignees,labels,created_by";
const SUMMARY_FIELDS =
  "id,sequence_id,name,state,priority,created_at,updated_at,completed_at,created_by,assignees,labels";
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
  const id = string(user["id"]) || string(value);
  const login = planeId(id) ? id.toLowerCase() : id;
  const fullName = [string(user["first_name"]), string(user["last_name"])]
    .filter(Boolean)
    .join(" ");
  return login
    ? {
        login,
        name: string(user["display_name"]) || fullName || null,
        avatarUrl: null,
      }
    : null;
}

function stateId(item: Row) {
  return string(item["state"]) || string(row(item["state"])["id"]);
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
  const workflow = states?.get(stateId(item)) ?? row(item["state"]);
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
  const imageBase = URL.parse(
    yield* Config.String("T3CODE_PLANE_IMAGE_BASE_URL").pipe(
      Config.withDefault(""),
      Effect.orElseSucceed(() => ""),
    ),
  );
  const api = yield* PlaneApi.make(
    origin,
    imageBase &&
      ["http:", "https:"].includes(imageBase.protocol) &&
      imageBase.pathname.endsWith("/") &&
      imageBase.pathname !== "/" &&
      !imageBase.username &&
      !imageBase.password &&
      !imageBase.search &&
      !imageBase.hash
      ? imageBase
      : null,
  );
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
  const renderMarkdown = (html: string, conn: Connection) =>
    planeMarkdown(html, {
      origin: conn.origin,
      importedImage: (source) => api.importedImage(conn, source),
    });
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
      for (const state of result.rows) {
        const id = string(state["id"]);
        if (planeId(id)) states.set(id, state);
      }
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
                body: renderMarkdown(string(comment["comment_html"] ?? comment["comment"]), conn),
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

  const getByDisplayKey = Effect.fn("PlaneIssueTracker.getByDisplayKey")(function* (
    conn: Connection,
    operation: string,
    key: string,
    query: Readonly<Record<string, string>>,
  ) {
    return yield* api.get(conn, operation, ["work-items", key], query).pipe(
      Effect.catchIf(
        (failure) => failure.reason === "not-found",
        () => api.get(conn, operation, ["issues", key], query),
      ),
      Effect.map(row),
    );
  });

  const searchItems = Effect.fn("PlaneIssueTracker.searchItems")(function* (
    conn: Connection,
    scope: string,
    code: string,
    search: string,
    limit: number,
  ) {
    const prefix = `${code}-`;
    const prefixed = search.toLowerCase().startsWith(prefix.toLowerCase());
    if (!prefixed && /^[a-z][a-z0-9]*-\d+$/iu.test(search)) return [];
    const term = prefixed ? search.slice(prefix.length).trim() || code : search;
    if (prefixed && /^\d+$/u.test(term)) {
      const item = yield* getByDisplayKey(conn, "searchIssues", `${code}-${term}`, {
        expand: EXPAND,
        fields: SUMMARY_FIELDS,
      }).pipe(
        Effect.catchIf(
          (failure) => failure.reason === "not-found",
          () => Effect.succeed(null),
        ),
      );
      return item === null ? [] : [item];
    }
    const params = { search: term, project_id: scope, limit: String(Math.min(limit, 30)) };
    const response = yield* api.get(conn, "searchIssues", ["work-items", "search"], params).pipe(
      Effect.catchIf(
        (failure) => failure.reason === "not-found",
        () => api.get(conn, "searchIssues", ["issues", "search"], params),
      ),
    );
    const ids = new Set(
      rows(row(response)["issues"]).flatMap((item) => {
        const id = string(item["id"]);
        return planeId(id) && string(item["project_id"]) === scope ? [id] : [];
      }),
    );
    return yield* Effect.forEach(
      [...ids].slice(0, Math.min(limit, 30)),
      (id) =>
        api
          .get(conn, "searchIssues", issuePath(scope, id), {
            expand: EXPAND,
            fields: SUMMARY_FIELDS,
          })
          .pipe(
            Effect.map(row),
            Effect.catchIf(
              (failure) => failure.reason === "not-found",
              () => Effect.succeed(row(null)),
            ),
          ),
      { concurrency: 4 },
    );
  });
  const attachments = Effect.fn("PlaneIssueTracker.attachments")(function* (
    conn: Connection,
    scope: string,
    key: string,
  ) {
    const response = yield* api
      .get(conn, "getAttachments", [...issuePath(scope, key), "attachments"])
      .pipe(
        Effect.catchIf(
          (failure) => failure.reason === "not-found",
          () =>
            api.get(conn, "getAttachments", [
              ...projectPath(scope),
              "issues",
              key,
              "issue-attachments",
            ]),
        ),
      );
    return rows(Array.isArray(response) ? response : row(response)["results"])
      .slice(0, 100)
      .flatMap((asset) => {
        const id = string(asset["id"]);
        if (!planeId(id)) return [];
        const name = string(row(asset["attributes"])["name"]) || string(asset["name"]) || id;
        const label = name.replace(/\s+/gu, " ").replace(/[\\`*_[\]<>]/gu, "\\$&");
        // Use Plane’s session-checked route, not a presigned storage URL in a saved draft.
        const url = `${conn.origin}/api/assets/v2/workspaces/${conn.slug}/projects/${scope}/issues/${key}/attachments/${id}/`;
        return [`- [${label}](<${url}>)`];
      });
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
    listCandidates: Effect.fn("PlaneIssueTracker.listCandidates")(function* ({ scope }) {
      if (!planeId(scope))
        return yield* error("listCandidates", "not-found", "Invalid Plane project ID.");
      const conn = yield* api.connection();
      const members = new Map<string, IssueAssigneeCandidate>();
      const maxMembers = MEMBER_PAGE_SIZE * MAX_MEMBER_PAGES;
      let cursor: string | undefined;
      for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
        const result = yield* api.page(
          conn,
          "listCandidates",
          [...projectPath(scope), "project-members"],
          {
            cursor,
            per_page: String(MEMBER_PAGE_SIZE),
            fields: "id,display_name,first_name,last_name",
          },
        );
        for (const member of result.rows) {
          const person = actor(member);
          if (person === null || !planeId(person.login)) continue;
          if (members.size === maxMembers && !members.has(person.login))
            return { labels: [], assignees: [...members.values()], truncated: true };
          members.set(person.login, { ...person, id: person.login });
        }
        if (result.next === null)
          return { labels: [], assignees: [...members.values()], truncated: false };
        cursor = result.next;
      }
      return { labels: [], assignees: [...members.values()], truncated: true };
    }),
    listIssues: Effect.fn("PlaneIssueTracker.listIssues")(function* (input) {
      const conn = yield* api.connection();
      if (!planeId(input.scope))
        return yield* error("listIssues", "not-found", "Invalid Plane project ID.");
      const [code, states] = yield* Effect.all(
        [identifier(conn, input.scope), readStates(conn, input.scope)],
        { concurrency: 2 },
      );
      const workflowStates = [...states].flatMap(([id, state]) => {
        const name = string(state["name"]);
        return name ? [{ id, name, scopeLabel: code }] : [];
      });
      if (input.workflowStateId !== undefined && !states.has(input.workflowStateId))
        return { items: [], nextCursor: null, workflowStates };
      const search = input.query?.trim();
      const limit = Math.max(1, Math.min(input.limit, 100));
      let cursor = input.cursor;
      for (let i = 0; i < 4; i++) {
        const page = search
          ? { rows: yield* searchItems(conn, input.scope, code, search, limit), next: null }
          : yield* api.page(conn, "listIssues", [...projectPath(input.scope), "work-items"], {
              cursor,
              per_page: String(limit),
              expand: EXPAND,
              order_by: input.sort === "updated" ? "-updated_at" : "-created_at",
              fields: SUMMARY_FIELDS,
            });
        const items = page.rows.flatMap((item) => {
          if (input.workflowStateId !== undefined && stateId(item) !== input.workflowStateId)
            return [];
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
          return [summary];
        });
        if (items.length > 0 || page.next === null || i === 3)
          return { items, nextCursor: page.next, workflowStates };
        cursor = page.next;
      }
      return { items: [], nextCursor: null, workflowStates };
    }),
    resolveDisplayKey: Effect.fn("PlaneIssueTracker.resolveDisplayKey")(function* ({ key }) {
      const displayKey = key.trim().replace(/^\?/u, "").toUpperCase();
      const sequence = /^[^/\\\r\n-]{1,12}-(\d+)$/u.exec(displayKey)?.[1];
      if (sequence === undefined) return null;
      const conn = yield* api.connection();
      const item = yield* getByDisplayKey(conn, "resolveDisplayKey", displayKey, {
        fields: "id,project,sequence_id",
      });
      const id = string(item["id"]).toLowerCase();
      const scope = string(item["project"]).toLowerCase();
      if (!planeId(id) || !planeId(scope) || String(item["sequence_id"]) !== sequence) {
        return yield* error(
          "resolveDisplayKey",
          "not-found",
          "Plane did not return an exact match for this issue key. Use the full issue URL.",
        );
      }
      return { scope, key: id };
    }),
    getIssue: Effect.fn("PlaneIssueTracker.getIssue")(function* ({ scope, key }) {
      if (!planeId(scope) || !planeId(key))
        return yield* error("getIssue", "not-found", "Invalid Plane issue reference.");
      const conn = yield* api.connection();
      const [code, data, discussion, related, files] = yield* Effect.all(
        [
          identifier(conn, scope),
          api.get(conn, "getIssue", issuePath(scope, key), { expand: EXPAND }),
          comments(conn, scope, key).pipe(Effect.option),
          relations(conn, scope, key).pipe(Effect.option),
          attachments(conn, scope, key).pipe(Effect.option),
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
      const body = renderMarkdown(string(item["description_html"] ?? item["description"]), conn);
      const criteria = renderMarkdown(
        string(item["acceptance_criteria_html"] ?? item["acceptance_criteria"]),
        conn,
      );
      const links = Option.getOrElse(related, () => []);
      const conversation = Option.getOrUndefined(discussion);
      const attachmentSection = Option.match(files, {
        onNone: () => "Attachments could not be loaded; see Plane.",
        onSome: (links) => (links.length ? `## Attachments\n\n${links.join("\n")}` : ""),
      });
      return {
        ...summary,
        commentCount: Math.max(summary.commentCount, conversation?.comments.length ?? 0),
        body: [
          body,
          criteria ? `## Acceptance criteria\n\n${criteria}` : "",
          attachmentSection,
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
    mediaUrl: (url) => {
      const asset = api.resolveMedia(url);
      return asset === null ? null : { fileName: asset.fileName };
    },
    fetchMedia: api.fetchMedia,
  };
  return tracker;
});

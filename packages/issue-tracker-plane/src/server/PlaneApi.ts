import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest } from "effect/http";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import { PLANE_KIND, planeOrigin, planeSlug } from "../shared/issueUrl.ts";

export const row = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const string = (value: unknown) => (typeof value === "string" ? value.trim() : "");
export const rows = (value: unknown) => (Array.isArray(value) ? value.map(row) : []);
export type Row = ReturnType<typeof row>;

export function error(operation: string, reason: IssueTrackerError["reason"], detail: string) {
  return new IssueTrackerError({ tracker: PLANE_KIND, operation, reason, detail });
}

type Connection = { readonly origin: string; readonly slug: string; readonly token: string };

export const make = Effect.fn("PlaneApi.make")(function* (allowedOrigin: string | null) {
  const host = yield* IssueTrackerHost.IssueTrackerHost;
  const http = yield* HttpClient.HttpClient;
  const connection = Effect.fn("PlaneApi.connection")(function* (
    override?: IssueTrackerCredential,
  ) {
    const credential = override ?? Option.getOrUndefined(yield* host.credentials.get(PLANE_KIND));
    if (credential === undefined)
      return yield* error("connect", "unauthenticated", "Connect Plane in Issue trackers first.");
    const origin = planeOrigin(credential.fields["site"] ?? "");
    if (!origin || origin !== allowedOrigin) {
      return yield* error(
        "connect",
        "unauthenticated",
        "Use the HTTPS origin allowed by this T3 server (T3CODE_PLANE_ORIGIN). Do not include a workspace or API path.",
      );
    }
    const slug = credential.fields["workspace"] ?? "";
    if (!planeSlug(slug))
      return yield* error(
        "connect",
        "unauthenticated",
        "Enter the workspace slug from the first segment of the Plane URL.",
      );
    return { origin, slug, token: credential.token } satisfies Connection;
  });

  const get = Effect.fn("PlaneApi.get")(function* (
    conn: Connection,
    operation: string,
    path: ReadonlyArray<string>,
    query: Readonly<Record<string, string | undefined>> = {},
    global = false,
  ) {
    const prefix = global ? [] : ["workspaces", conn.slug];
    const url = new URL(
      `/api/v1/${[...prefix, ...path].map(encodeURIComponent).join("/")}/`,
      conn.origin,
    );
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) url.searchParams.set(key, value);
    const req = HttpClientRequest.get(url, {
      headers: { "X-API-Key": conn.token, Accept: "application/json" },
    });
    const redactedHeaders = yield* Headers.CurrentRedactedNames;
    const response = yield* http.execute(req).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(Headers.CurrentRedactedNames, [...redactedHeaders, "x-api-key"]),
      Effect.timeout("12 seconds"),
      Effect.mapError(() => error(operation, "failed", "Plane could not be reached.")),
    );
    if (response.status < 200 || response.status >= 300) {
      const status = response.status;
      return yield* error(
        operation,
        status === 401 || status === 403
          ? "unauthenticated"
          : status === 404
            ? "not-found"
            : status === 429
              ? "rate-limited"
              : "failed",
        status === 401 || status === 403
          ? "Plane refused this API key or its permissions."
          : status === 404
            ? "Plane could not find this resource. Check the workspace, project, and API version."
            : status === 429
              ? "Plane rate limited the request. Try again later."
              : `Plane returned HTTP ${status}.`,
      );
    }
    return yield* response.json.pipe(
      Effect.timeout("12 seconds"),
      Effect.mapError(() => error(operation, "failed", "Plane did not return valid JSON.")),
    );
  });

  const page = Effect.fn("PlaneApi.page")(function* (
    conn: Connection,
    operation: string,
    path: ReadonlyArray<string>,
    query: Readonly<Record<string, string | undefined>> = {},
  ) {
    const data = yield* get(conn, operation, path, query);
    const envelope = row(data);
    const results = Array.isArray(data) ? data : envelope["results"];
    if (!Array.isArray(results))
      return yield* error(operation, "failed", "Plane did not return a list.");
    const next =
      envelope["next_page_results"] === true ? string(envelope["next_cursor"]) || null : null;
    if (next !== null && next === query["cursor"])
      return yield* error(operation, "failed", "Plane repeated a pagination cursor.");
    return { rows: rows(results), next };
  });

  return { connection, get, page };
});

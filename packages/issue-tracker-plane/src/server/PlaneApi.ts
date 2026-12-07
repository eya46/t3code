import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Scope } from "effect/Scope";
import type { HttpClientError } from "effect/http/HttpClientError";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest } from "effect/http";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import {
  PLANE_KIND,
  parsePlaneImportedImageUrl,
  parsePlaneWorkspaceAssetUrl,
  planeImportedImageReference,
  planeOrigin,
  planeSlug,
} from "../shared/issueUrl.ts";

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

export const make = Effect.fn("PlaneApi.make")(function* (
  allowedOrigin: string | null,
  imageBase: URL | null,
) {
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

  const importedImageAllowed = (source: URL) =>
    imageBase !== null &&
    source.origin === imageBase.origin &&
    source.pathname.startsWith(imageBase.pathname) &&
    !source.username &&
    !source.password &&
    !source.search &&
    !source.hash &&
    !/%(?:2e|2f|5c|25)/iu.test(source.pathname);
  const importedImage = (conn: Connection, source: URL) =>
    importedImageAllowed(source)
      ? planeImportedImageReference(conn.origin, conn.slug, source)
      : null;
  const resolveMedia = (url: URL) => {
    if (url.origin !== allowedOrigin) return null;
    const imported = parsePlaneImportedImageUrl(url);
    if (imported !== null && importedImageAllowed(imported.source)) {
      return {
        ...imported,
        kind: "imported" as const,
        fileName: imported.source.pathname.split("/").at(-1) || "image",
      };
    }
    const asset = parsePlaneWorkspaceAssetUrl(url);
    return asset === null
      ? null
      : { ...asset, kind: "asset" as const, fileName: `plane-asset-${asset.id}` };
  };
  const mediaHttp = HttpClient.withScope(http);
  const fetchMedia: (request: {
    readonly url: string;
    readonly headers: Readonly<Record<string, string | undefined>>;
  }) => Effect.Effect<HttpClientResponse | null, HttpClientError, Scope> = Effect.fn(
    "PlaneApi.fetchMedia",
  )(function* (request) {
    const target = URL.parse(request.url);
    const asset = target === null ? null : resolveMedia(target);
    if (asset === null) return null;
    const conn = yield* connection().pipe(Effect.orElseSucceed(() => null));
    if (conn === null || asset.workspace !== conn.slug) return null;

    // The Markdown URL is a dashboard route that needs a session cookie. The public API returns
    // a presigned URL for the same upload using the workspace's API key.
    let storageUrl: URL;
    if (asset.kind === "imported") {
      storageUrl = asset.source;
    } else {
      const metadata = yield* get(conn, "getAsset", ["assets", asset.id]).pipe(
        Effect.orElseSucceed(() => null),
      );
      const signed = URL.parse(string(row(metadata)["asset_url"]));
      if (signed?.protocol !== "https:" || signed.username || signed.password) return null;
      storageUrl = signed;
    }

    return yield* mediaHttp
      .execute(
        HttpClientRequest.get(storageUrl, {
          headers: { ...request.headers, "accept-encoding": "identity" },
        }),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        // A presigned URL's query string is a bearer capability.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeoutOption("12 seconds"),
        Effect.map(Option.getOrNull),
      );
  });

  return { connection, get, page, importedImage, resolveMedia, fetchMedia };
});

import { IssueTrackerKind } from "@t3tools/contracts";

export const PLANE_KIND = IssueTrackerKind.make("plane");
export const DEFAULT_PLANE_ORIGIN = "https://plane.example.com";

export const planeId = (value: string) =>
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(value);
export const planeSlug = (value: string) => /^[a-z\d][a-z\d_-]{0,127}$/iu.test(value);

export function planeOrigin(value: string): string | null {
  const url = URL.parse(value);
  return url?.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname === "/"
    ? url.origin
    : null;
}

const PLANE_ASSET_PATH = "/api/assets/v2/workspaces/";

export function planeImportedImageReference(origin: string, workspace: string, source: URL) {
  return `${origin}${PLANE_ASSET_PATH}${workspace}/external-image/${encodeURIComponent(source.href)}`;
}

export function parsePlaneImportedImageUrl(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    return null;
  const match = /^\/api\/assets\/v2\/workspaces\/([^/]+)\/external-image\/([^/]+)$/u.exec(
    url.pathname,
  );
  if (!match || !planeSlug(match[1]!)) return null;
  try {
    const source = URL.parse(decodeURIComponent(match[2]!));
    return source &&
      ["http:", "https:"].includes(source.protocol) &&
      !source.username &&
      !source.password &&
      !source.search &&
      !source.hash
      ? { workspace: match[1]!, source }
      : null;
  } catch {
    return null;
  }
}

export function parsePlaneAttachmentUrl(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    return null;
  const match =
    /^\/api\/assets\/v2\/workspaces\/([^/]+)\/projects\/([^/]+)\/issues\/([^/]+)\/attachments\/([^/]+)\/?$/u.exec(
      url.pathname,
    );
  const [, workspace, project, issue, id] = match ?? [];
  return workspace &&
    planeSlug(workspace) &&
    project &&
    planeId(project) &&
    issue &&
    planeId(issue) &&
    id &&
    planeId(id)
    ? { workspace }
    : null;
}

export function parsePlaneWorkspaceAssetUrl(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password || url.search) return null;
  const match =
    /^\/api\/assets\/v2\/workspaces\/([^/]+)\/(?:projects\/([^/]+)\/)?([^/]+)\/?$/u.exec(
      url.pathname,
    );
  const [, workspace, project, id] = match ?? [];
  if (
    !workspace ||
    !planeSlug(workspace) ||
    (project && !planeId(project)) ||
    !id ||
    !planeId(id)
  ) {
    return null;
  }
  return { workspace, id };
}

export function parsePlaneIssueUrl(url: URL, origin: string) {
  if (url.origin !== origin || url.username || url.password) return null;
  const [, workspace, resource, project, issueResource, key, ...rest] = url.pathname.split("/");
  if (
    !workspace ||
    !project ||
    !key ||
    resource !== "projects" ||
    issueResource !== "issues" ||
    !planeSlug(workspace) ||
    !planeId(project) ||
    !planeId(key) ||
    rest.some(Boolean)
  )
    return null;
  return { host: url.host, workspace, scope: project.toLowerCase(), key: key.toLowerCase() };
}

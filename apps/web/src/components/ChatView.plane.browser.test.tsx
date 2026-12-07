import { createMemoryHistory } from "@tanstack/react-router";
import {
  ISSUE_TRACKER_MEDIA_ASSET,
  IssueTrackerKind,
  WS_METHODS,
  type AssetCreateUrlInput,
  type IssueDetail,
  type IssueListInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

const insertText = (text: string) => cdp().send("Input.insertText", { text });

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("searches the bound Plane project and expands a picked reference into the draft", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  await page.viewport(1400, 900);
  const thread = threadWithHistory("plane-reference", 1);
  const projectId = PROJECT_ID;
  const tracker = IssueTrackerKind.make("plane");
  const scope = "aaaaaaaa-0000-0000-0000-000000000001";
  const key = "bbbbbbbb-0000-0000-0000-000000000001";
  const host = "plane.example.com";
  const source = "http://storage.invalid:9000/public/screenshots/chart.png";
  const image = `https://${host}/api/assets/v2/workspaces/team/external-image/${encodeURIComponent(source)}`;
  const signedImage =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jAxoAAAAASUVORK5CYII=";
  const attachment = `https://${host}/api/assets/v2/workspaces/team/projects/${scope}/issues/${key}/attachments/dddddddd-0000-0000-0000-000000000002/`;
  const createAssetUrl = vi.fn((_input: AssetCreateUrlInput) =>
    Effect.succeed({
      relativeUrl: signedImage,
      expiresAt: "2099-01-01T00:00:00.000Z",
      fileName: "plane-screenshot.png",
    }),
  );
  const issue = {
    projectId,
    tracker,
    scope,
    key,
    host,
    displayKey: "NP-42",
    title: "Export a workbook",
    projectTitle: "render",
    url: `https://${host}/team/projects/${scope}/issues/${key}`,
    author: null,
    state: { category: "open", name: "In review" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
    assignees: [],
    labels: [],
    commentCount: 0,
  } as const;
  const capabilities = {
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
    workflowStates: true,
  };
  using _environment = installFakeEnvironment([thread], { supportsIssues: true });
  using _bindings = answerRpc(WS_METHODS.issueTrackersList, () =>
    Effect.succeed({
      trackers: [
        {
          tracker,
          displayName: "Plane",
          host,
          scopeNoun: "project",
          credential: { label: "API key", helpUrl: null },
          connected: true,
          account: "Plane user",
          detail: null,
          workspace: "team",
          scopes: [{ key: scope, name: "Reports" }],
        },
      ],
      bindings: { [projectId]: { tracker, scope } },
    }),
  );
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, createAssetUrl);
  using _list = answerRpc(WS_METHODS.issuesList, (input: IssueListInput) =>
    Effect.succeed({
      viewers: {},
      trackers: [],
      errors: [],
      nextCursors: {},
      entries:
        input.projectId === projectId && input.tracker === tracker
          ? input.query === "NP-42"
            ? [issue]
            : ["NP-159", "NP-20", "NP-158"].map((displayKey) => ({
                ...issue,
                key: displayKey,
                displayKey,
              }))
          : [],
    }),
  );
  using _detail = answerRpc(WS_METHODS.issuesDetail, () =>
    Effect.succeed({
      ...issue,
      capabilities,
      writable: false,
      viewer: null,
      viewerPermissions: {
        setState: false,
        comment: false,
        edit: false,
        labels: false,
        assignees: false,
      },
      states: [],
      body: `Add XLSX support.\n\n![Work item screenshot](<${image}>)\n\n## Attachments\n\n- [Export.xlsx](<${attachment}>)`,
      comments: [],
      commentsCursor: null,
      events: [],
      linkedPullRequests: [],
    } satisfies IssueDetail),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("Check this");
  await userEvent.click(page.getByRole("button", { name: "Find Plane work items" }));
  await expect.element(page.getByRole("option", { name: /\?NP-158/u })).toBeVisible();
  expect(
    page
      .getByRole("option")
      .all()
      .map((option) => option.element().textContent),
  ).toEqual([
    expect.stringContaining("?NP-159"),
    expect.stringContaining("?NP-158"),
    expect.stringContaining("?NP-20"),
  ]);
  await insertText("NP-42");
  await userEvent.click(page.getByRole("option", { name: /\?NP-42.*Export a workbook/u }));
  const chip = editor.getByRole("button", { name: /Plane work item, \?NP-42/u });
  await expect.element(chip).toBeVisible();
  await expect.element(editor).not.toHaveTextContent("Add XLSX support.");
  await userEvent.click(chip);
  await expect.element(page.getByText("Add XLSX support.", { exact: true })).toBeVisible();
  await vi.waitFor(() =>
    expect(createAssetUrl).toHaveBeenCalledWith({
      resource: { _tag: ISSUE_TRACKER_MEDIA_ASSET, url: image },
    }),
  );
  await expect
    .element(page.getByRole("link", { name: "Export.xlsx" }))
    .toHaveAttribute("href", attachment);
  await vi.waitFor(() => {
    const img = page.getByAltText("Work item screenshot").element();
    expect((img as HTMLImageElement).naturalWidth).toBeGreaterThan(0);
  });
  await userEvent.click(page.getByRole("button", { name: "Expand into draft" }));
  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check this"));
  await expect
    .element(editor.getByRole("heading", { name: "NP-42 Export a workbook" }))
    .toBeVisible();
  await expect.element(editor.getByText("Add XLSX support.", { exact: true })).toBeVisible();
  await expect.element(chip).not.toBeInTheDocument();
  await expect
    .element(editor.getByRole("link", { name: "Export.xlsx" }))
    .toHaveAttribute("href", attachment);
  await vi.waitFor(() => {
    const img = editor.getByAltText("Work item screenshot").element();
    expect((img as HTMLImageElement).naturalWidth).toBeGreaterThan(0);
  });
});

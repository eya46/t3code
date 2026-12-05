import type {
  IssueActor,
  IssueDetail,
  IssueEvent,
  IssueListResult,
  IssueWorkflowState,
} from "@t3tools/contracts";
import { planeId } from "@t3tools/issue-tracker-plane/shared/issueUrl";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

// Plane’s official mark: github.com/makeplane/plane/blob/preview/packages/blocks/src/icons/brand/plane-logo.tsx
export const PLANE_LOGO_VIEW_BOX = "0 0 85 52";
export const PLANE_LOGO_PATH =
  "M44.3223 2.9264C44.3223 0.754665 46.6083 -0.65811 48.5508 0.313121L80.4551 16.2653C82.9294 17.5024 84.4922 20.0321 84.4922 22.7985V48.2487C84.4922 50.4204 82.2071 51.833 80.2646 50.8619L62.3281 41.8932V22.7975C62.3281 20.0311 60.7653 17.5015 58.291 16.2643L44.3223 9.27992V2.9264ZM0 2.92543C8.01645e-05 0.753753 2.28609 -0.659069 4.22852 0.312144L22.1582 9.27699V28.3766C22.1582 31.1428 23.7213 33.6716 26.1953 34.9088L40.1699 41.8952V48.2487C40.1697 50.4202 37.8847 51.832 35.9424 50.861L4.03711 34.9088C1.56305 33.6716 0 31.1428 0 28.3766V2.92543ZM22.1582 2.92543C22.1583 0.753753 24.4443 -0.659069 26.3867 0.312144L44.3223 9.27992V28.3776C44.3223 31.1439 45.8861 33.6727 48.3604 34.9098L62.3281 41.8932V48.2487C62.3279 50.4202 60.0429 51.832 58.1006 50.861L40.1699 41.8952V22.7975C40.1699 20.0311 38.6071 17.5015 36.1328 16.2643L22.1582 9.27699V2.92543Z";

export function issueWorkflowOptions(answers: Iterable<IssueListResult>) {
  const states = new Map<string, IssueWorkflowState>();
  let hasGeneric = false;
  for (const answer of answers) {
    for (const tracker of answer.trackers) {
      if (!tracker.capabilities?.workflowStates) hasGeneric = true;
    }
    for (const option of answer.workflowStates ?? []) states.set(option.id, option);
  }
  const qualify = new Set([...states.values()].map((state) => state.scopeLabel)).size > 1;
  return {
    nativeOnly: states.size > 0 && !hasGeneric,
    states: [...states.values()].map((state) => ({
      value: state.id,
      label: qualify ? `${state.name} · ${state.scopeLabel}` : state.name,
    })),
  };
}

export function issueMentionsFilterAvailable(answers: Iterable<IssueListResult>) {
  return [...answers].some((answer) =>
    answer.trackers.some(
      (tracker) => tracker.configured && tracker.capabilities?.mentionsFilter !== false,
    ),
  );
}

export function issueAssigneeFilterLabel({ login, name }: Pick<IssueActor, "login" | "name">) {
  return name && planeId(login)
    ? { title: name, subtitle: null }
    : { title: login, subtitle: name };
}

/** "completed" → "Completed"; a reason the tracker spells with a dash reads as words. */
function issueCloseReasonLabel(reason: string): string {
  const words = reason.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function issueEventSentence(event: IssueEvent, resolve: M = mFallback): string {
  switch (event.kind) {
    case "closed":
      return event.detail
        ? resolve(
            msg`closed this as ${{ reason: issueCloseReasonLabel(event.detail).toLowerCase() }}`,
          )
        : resolve(msg("closed this"));
    case "reopened":
      return resolve(msg("reopened this"));
    case "labeled":
      return event.detail
        ? resolve(msg`added the ${{ label: event.detail }} label`)
        : resolve(msg("added a label"));
    case "unlabeled":
      return event.detail
        ? resolve(msg`removed the ${{ label: event.detail }} label`)
        : resolve(msg("removed a label"));
    case "assigned":
      return event.detail
        ? resolve(msg`assigned ${{ person: event.detail }}`)
        : resolve(msg("assigned someone"));
    case "unassigned":
      return event.detail
        ? resolve(msg`unassigned ${{ person: event.detail }}`)
        : resolve(msg("unassigned someone"));
    case "renamed":
      return event.detail
        ? resolve(msg`renamed this to “${{ title: event.detail }}”`)
        : resolve(msg("renamed this"));
    case "referenced":
      return event.detail
        ? resolve(msg`referenced this from ${{ source: event.detail }}`)
        : resolve(msg("referenced this"));
    case "state-changed":
      return event.detail
        ? resolve(msg`moved this to ${{ state: event.detail }}`)
        : resolve(msg("changed the state"));
  }
}

/**
 * What the viewer may do to an issue here: the client's write scope, the issue being inside a
 * project's scope, what the tracker can do at all, and what it grants this account.
 */
export function issueWriteAccess(detail: IssueDetail, canWrite: boolean, resolve: M = mFallback) {
  const blocked = !canWrite
    ? resolve(msg("Writing to this tracker needs the source-control write scope."))
    : !detail.writable
      ? resolve(msg("This issue is outside every project's own scope, so it is read-only here."))
      : null;
  const may = (capability: boolean, permission: boolean) =>
    blocked === null && capability && permission;
  return {
    blocked,
    comment: may(detail.capabilities.comment, detail.viewerPermissions.comment),
    edit: may(detail.capabilities.edit, detail.viewerPermissions.edit),
    labels: may(detail.capabilities.labels, detail.viewerPermissions.labels),
    assignees: may(detail.capabilities.assignees, detail.viewerPermissions.assignees),
    react: blocked === null && detail.capabilities.reactions,
    /** The states the issue can move to; empty when the viewer may not move it. */
    states: may(true, detail.viewerPermissions.setState)
      ? detail.states.filter((state) => state.name !== detail.state.name)
      : [],
  };
}

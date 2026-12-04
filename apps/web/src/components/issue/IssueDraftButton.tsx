import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { planeIssueContextRecord } from "@t3tools/client-runtime/issue-composer";
import type {
  EnvironmentId,
  IssueComment,
  IssueDetail,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { useRef, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ThreadLinkPicker } from "../ThreadLinkPicker";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { reviewCommentFromRecord } from "~/lib/composerContextRecords";
import { PlaneIcon } from "./PlaneIcon";

export function IssueDraftButton({
  detail,
  comments,
  hasOlderComments,
  environmentId,
  threadRef,
}: {
  readonly detail: IssueDetail;
  readonly comments: ReadonlyArray<IssueComment>;
  readonly hasOlderComments: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const currentThread = threadRef?.environmentId === environmentId ? threadRef : null;

  function insert(ref: ScopedThreadRef) {
    const record = planeIssueContextRecord(detail, comments, hasOlderComments);
    useComposerDraftStore
      .getState()
      .addReviewComment(ref, reviewCommentFromRecord(record), { insertAtCaret: false });
    toastManager.add({ type: "success", title: <T>Issue added to chat draft</T> });
  }

  function choose(threadId: ThreadId) {
    const ref = scopeThreadRef(environmentId, threadId);
    insert(ref);
    setOpen(false);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  }

  return (
    <>
      <Button
        ref={trigger}
        size="xs"
        variant="outline"
        onClick={() => (currentThread ? insert(currentThread) : setOpen(true))}
      >
        <PlaneIcon className="size-4" />
        <T>Add to chat draft</T>
      </Button>
      {open ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup className="max-w-md" finalFocus={trigger} showCloseButton={false}>
            <DialogTitle className="sr-only">
              <T>Choose a thread for the issue draft</T>
            </DialogTitle>
            <ThreadLinkPicker
              environmentId={environmentId}
              pending={false}
              isLinked={() => false}
              onSelect={choose}
            />
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

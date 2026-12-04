import { PLANE_LOGO_PATH, PLANE_LOGO_VIEW_BOX } from "@t3tools/client-runtime/issue-presentation";

import type { SVGProps } from "react";

export function PlaneIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg aria-hidden viewBox={PLANE_LOGO_VIEW_BOX} fill="currentColor" {...props}>
      <path d={PLANE_LOGO_PATH} />
    </svg>
  );
}

import { PLANE_LOGO_PATH, PLANE_LOGO_VIEW_BOX } from "@t3tools/client-runtime/issue-presentation";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedSvg = withUniwind(Svg);

export function PlaneIcon({ size = 18 }: { readonly size?: number }) {
  return (
    <ThemedSvg
      width={size}
      height={size}
      viewBox={PLANE_LOGO_VIEW_BOX}
      colorClassName="accent-icon"
    >
      <Path fill="currentColor" d={PLANE_LOGO_PATH} />
    </ThemedSvg>
  );
}

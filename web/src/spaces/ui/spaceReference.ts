import { parseSpaceReference } from "@/lib/linkRules";
import { spaceBoardPath } from "@/spaces/host/spacePages";

import { spaceLink } from "./spaceNavigation";

/** Where a chat's `space:<id>` or `space:<id>/<item>` reference leads, or null for another href. */
export function spaceReferenceTarget(
  href: string,
  rebasePath: (path: string) => string,
): { path: string; href: string; title: string } | null {
  const reference = parseSpaceReference(href);
  if (reference === null) return null;
  const { spaceId, item } = reference;
  return {
    path: spaceBoardPath(spaceId, item),
    href: spaceLink(spaceId, rebasePath, item),
    title: item ? "Open the item in its space" : "Open the space",
  };
}

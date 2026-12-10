import type { TechnitiumNode } from "../context/TechnitiumContext";

export function sortOverviewNodes(nodes: TechnitiumNode[]): TechnitiumNode[] {
  return [...nodes].sort((left, right) => {
    // Group nodes by their configured cluster group so each cluster's nodes
    // stay adjacent, even when role detection fails (e.g. nodes reached via a
    // proxy hostname that differs from the cluster's advertised identity).
    const leftGroup = left.groupId ?? "";
    const rightGroup = right.groupId ?? "";
    if (leftGroup !== rightGroup) {
      return leftGroup.localeCompare(rightGroup, undefined, {
        sensitivity: "base",
        numeric: true,
      });
    }

    // Within a group, keep the primary node at the top.
    if (left.isPrimary === right.isPrimary) {
      return left.name.localeCompare(right.name, undefined, {
        sensitivity: "base",
        numeric: true,
      });
    }

    return left.isPrimary === true ? -1 : 1;
  });
}

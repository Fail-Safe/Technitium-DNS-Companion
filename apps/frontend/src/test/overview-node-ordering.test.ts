import { describe, expect, it } from "vitest";
import type { TechnitiumNode } from "../context/TechnitiumContext";
import { sortOverviewNodes } from "../utils/overviewNodeOrdering";

function node(overrides: Partial<TechnitiumNode>): TechnitiumNode {
  return {
    id: overrides.id ?? "node",
    name: overrides.name ?? overrides.id ?? "Node",
    baseUrl: "https://node.example.com",
    groupId: overrides.groupId ?? "__default__",
    status: "online",
    lastSync: "2026-06-29T00:00:00.000Z",
    ...overrides,
  };
}

describe("sortOverviewNodes", () => {
  it("keeps the primary node at the top of the overview list", () => {
    const ordered = sortOverviewNodes([
      node({ id: "secondary-b", name: "Secondary B", isPrimary: false }),
      node({ id: "secondary-a", name: "Secondary A", isPrimary: false }),
      node({ id: "primary", name: "Primary", isPrimary: true }),
    ]);

    expect(ordered.map((item) => item.id)).toEqual([
      "primary",
      "secondary-a",
      "secondary-b",
    ]);
  });

  it("groups nodes by cluster group and keeps each group's primary first", () => {
    const ordered = sortOverviewNodes([
      node({ id: "core-secondary", name: "Core Secondary", groupId: "core", isPrimary: false }),
      node({ id: "edge-primary", name: "Edge Primary", groupId: "edge", isPrimary: true }),
      node({ id: "core-primary", name: "Core Primary", groupId: "core", isPrimary: true }),
      node({ id: "edge-secondary", name: "Edge Secondary", groupId: "edge", isPrimary: false }),
    ]);

    expect(ordered.map((item) => item.id)).toEqual([
      "core-primary",
      "core-secondary",
      "edge-primary",
      "edge-secondary",
    ]);
  });

  it("keeps a cluster's nodes together even when role detection fails", () => {
    // Both nodes fall back to Secondary when the advertised cluster identity
    // cannot be matched (e.g. proxy hostnames); grouping by groupId must still
    // keep the pair adjacent.
    const ordered = sortOverviewNodes([
      node({ id: "remote-b", name: "Remote B", groupId: "remote", isPrimary: false }),
      node({ id: "core-primary", name: "Core Primary", groupId: "core", isPrimary: true }),
      node({ id: "remote-a", name: "Remote A", groupId: "remote", isPrimary: false }),
    ]);

    expect(ordered.map((item) => item.id)).toEqual([
      "core-primary",
      "remote-a",
      "remote-b",
    ]);
  });
});

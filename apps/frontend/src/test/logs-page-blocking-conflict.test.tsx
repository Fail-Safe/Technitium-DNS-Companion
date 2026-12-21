import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import LogsPage from "../pages/LogsPage";

const { apiFetchMock, pushToastMock, technitiumStateMock } = vi.hoisted(() => {
  const now = new Date().toISOString();

  const advancedBlockingOverview = {
    fetchedAt: now,
    aggregate: {
      groupCount: 1,
      blockedDomainCount: 0,
      allowedDomainCount: 0,
      blockListUrlCount: 0,
      allowListUrlCount: 0,
      adblockListUrlCount: 0,
      allowedRegexCount: 0,
      blockedRegexCount: 0,
      regexAllowListUrlCount: 0,
      regexBlockListUrlCount: 0,
      localEndpointMappingCount: 0,
      networkMappingCount: 0,
      scheduledNodeCount: 0,
    },
    nodes: [
      {
        nodeId: "eq10",
        baseUrl: "http://eq10.test",
        fetchedAt: now,
        metrics: {
          groupCount: 1,
          blockedDomainCount: 0,
          allowedDomainCount: 0,
          blockListUrlCount: 0,
          allowListUrlCount: 0,
          adblockListUrlCount: 0,
          allowedRegexCount: 0,
          blockedRegexCount: 0,
          regexAllowListUrlCount: 0,
          regexBlockListUrlCount: 0,
          localEndpointMappingCount: 0,
          networkMappingCount: 0,
          scheduledNodeCount: 0,
        },
        config: {
          localEndPointGroupMap: {},
          networkGroupMap: {},
          groups: [
            {
              name: "Default",
              blockingAddresses: [],
              allowed: [],
              blocked: [],
              allowListUrls: [],
              blockListUrls: [],
              allowedRegex: [],
              blockedRegex: [],
              regexAllowListUrls: [],
              regexBlockListUrls: [],
              adblockListUrls: [],
            },
          ],
        },
      },
    ],
  };

  const blockingStatusOverview = {
    fetchedAt: now,
    hasConflict: true,
    nodesWithAdvancedBlocking: ["eq10", "eq14"],
    nodesWithBuiltInBlocking: ["eq10", "eq14"],
    nodes: [
      {
        nodeId: "eq10",
        nodeName: "EQ10",
        builtInEnabled: true,
        advancedBlockingInstalled: true,
        advancedBlockingEnabled: true,
        hasConflict: true,
      },
      {
        nodeId: "eq14",
        nodeName: "EQ14",
        builtInEnabled: true,
        advancedBlockingInstalled: true,
        advancedBlockingEnabled: true,
        hasConflict: true,
      },
    ],
  };

  const logEntry = {
    rowNumber: 1,
    timestamp: now,
    clientIpAddress: "192.168.66.245",
    protocol: "UDP",
    responseType: "Blocked",
    rcode: "NXDOMAIN",
    qname: "extsentry.tesla.com",
    qtype: "A",
    qclass: "IN",
    nodeId: "eq14",
    baseUrl: "http://eq14.test",
    groupId: "eq14",
  };

  return {
    apiFetchMock: vi.fn(),
    pushToastMock: vi.fn(),
    technitiumStateMock: {
      nodes: [
        {
          id: "eq10",
          name: "EQ10",
          baseUrl: "http://eq10.test",
          isPrimary: true,
          hasAdvancedBlocking: true,
          clusterState: { type: "Primary", initialized: true, health: "healthy" },
        },
        {
          id: "eq14",
          name: "EQ14",
          baseUrl: "http://eq14.test",
          isPrimary: false,
          hasAdvancedBlocking: true,
          clusterState: { type: "Secondary", initialized: true, health: "healthy" },
        },
      ],
      loadCombinedLogs: vi.fn().mockResolvedValue({
        fetchedAt: now,
        pageNumber: 1,
        entriesPerPage: 25,
        totalPages: 1,
        totalEntries: 1,
        totalMatchingEntries: 1,
        descendingOrder: true,
        entries: [logEntry],
        nodes: [],
      }),
      loadNodeLogs: vi.fn().mockResolvedValue({
        nodeId: "eq14",
        fetchedAt: now,
        data: {
          pageNumber: 1,
          totalPages: 1,
          totalEntries: 1,
          totalMatchingEntries: 1,
          entries: [logEntry],
        },
      }),
      loadStoredCombinedLogs: vi.fn().mockResolvedValue({
        fetchedAt: now,
        pageNumber: 1,
        entriesPerPage: 25,
        totalPages: 1,
        totalEntries: 1,
        totalMatchingEntries: 1,
        descendingOrder: true,
        entries: [logEntry],
        nodes: [],
      }),
      loadStoredNodeLogs: vi.fn().mockResolvedValue({
        nodeId: "eq14",
        fetchedAt: now,
        data: {
          pageNumber: 1,
          totalPages: 1,
          totalEntries: 1,
          totalMatchingEntries: 1,
          entries: [logEntry],
        },
      }),
      loadQueryLogStorageStatus: vi.fn().mockResolvedValue({
        enabled: true,
        ready: false,
        retentionHours: 24,
        pollIntervalMs: 10000,
      }),
      advancedBlocking: undefined,
      loadingAdvancedBlocking: false,
      advancedBlockingError: undefined,
      reloadAdvancedBlocking: vi.fn(async () => {
        technitiumStateMock.advancedBlocking = advancedBlockingOverview;
      }),
      getAdvancedBlockingSnapshot: vi.fn().mockResolvedValue(undefined),
      saveAdvancedBlockingConfig: vi.fn().mockResolvedValue(undefined),
      blockingStatus: undefined,
      loadingBlockingStatus: false,
      reloadBlockingStatus: vi.fn(async () => {
        technitiumStateMock.blockingStatus = blockingStatusOverview;
      }),
      addAllowedDomain: vi.fn().mockResolvedValue({ success: true, message: "ok" }),
      addBlockedDomain: vi.fn().mockResolvedValue({ success: true, message: "ok" }),
      deleteAllowedDomain: vi.fn().mockResolvedValue({ success: true, message: "ok" }),
      deleteBlockedDomain: vi.fn().mockResolvedValue({ success: true, message: "ok" }),
    },
  };
});

vi.mock("../config", () => ({
  apiFetch: apiFetchMock,
  apiFetchStatus: apiFetchMock,
  getAuthRedirectReason: () => null,
}));

vi.mock("../context/useToast", () => ({
  useToast: () => ({ pushToast: pushToastMock }),
}));

vi.mock("../context/useTechnitiumState", () => ({
  useTechnitiumState: () => technitiumStateMock,
}));

describe("LogsPage blocking conflict dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    technitiumStateMock.advancedBlocking = undefined;
    technitiumStateMock.blockingStatus = undefined;

    apiFetchMock.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/built-in-blocking/status") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              fetchedAt: new Date().toISOString(),
              hasConflict: true,
              nodesWithAdvancedBlocking: ["eq10", "eq14"],
              nodesWithBuiltInBlocking: ["eq10", "eq14"],
              nodes: [
                {
                  nodeId: "eq10",
                  nodeName: "EQ10",
                  builtInEnabled: true,
                  advancedBlockingInstalled: true,
                  advancedBlockingEnabled: true,
                  hasConflict: true,
                },
                {
                  nodeId: "eq14",
                  nodeName: "EQ14",
                  builtInEnabled: true,
                  advancedBlockingInstalled: true,
                  advancedBlockingEnabled: true,
                  hasConflict: true,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (path === "/nodes/advanced-blocking") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              fetchedAt: new Date().toISOString(),
              aggregate: {
                groupCount: 1,
                blockedDomainCount: 0,
                allowedDomainCount: 0,
                blockListUrlCount: 0,
                allowListUrlCount: 0,
                adblockListUrlCount: 0,
                allowedRegexCount: 0,
                blockedRegexCount: 0,
                regexAllowListUrlCount: 0,
                regexBlockListUrlCount: 0,
                localEndpointMappingCount: 0,
                networkMappingCount: 0,
                scheduledNodeCount: 0,
              },
              nodes: [
                {
                  nodeId: "eq10",
                  baseUrl: "http://eq10.test",
                  fetchedAt: new Date().toISOString(),
                  metrics: {
                    groupCount: 1,
                    blockedDomainCount: 0,
                    allowedDomainCount: 0,
                    blockListUrlCount: 0,
                    allowListUrlCount: 0,
                    adblockListUrlCount: 0,
                    allowedRegexCount: 0,
                    blockedRegexCount: 0,
                    regexAllowListUrlCount: 0,
                    regexBlockListUrlCount: 0,
                    localEndpointMappingCount: 0,
                    networkMappingCount: 0,
                    scheduledNodeCount: 0,
                  },
                  config: {
                    localEndPointGroupMap: {},
                    networkGroupMap: {},
                    groups: [
                      {
                        name: "Default",
                        blockingAddresses: [],
                        allowed: [],
                        blocked: [],
                        allowListUrls: [],
                        blockListUrls: [],
                        allowedRegex: [],
                        blockedRegex: [],
                        regexAllowListUrls: [],
                        regexBlockListUrls: [],
                        adblockListUrls: [],
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (path === "/nodes/known-clients") {
        return Promise.resolve(
          new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
  });

  it("names the cluster write node in the both-systems-enabled conflict text", async () => {
    // LogsPage renders its mobile card view (icon-only status button) when the
    // viewport is narrow; the table view (with the "Blocked"/"Allowed" text
    // button this test clicks) only renders at >= 768px. Force a desktop
    // viewport so the table view is used.
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1280,
    });

    const user = userEvent.setup();
    render(<LogsPage />);

    // The status button renders two stacked labels ("Blocked" and the hover
    // "Allow?"); the hover label is hidden via CSS opacity, which jsdom does
    // not apply, so the accessible name is "Blocked Allow?". Match loosely.
    const statusButton = await screen.findByRole("button", { name: /Blocked/ });
    await user.click(statusButton);

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(within(dialog).getByText("Both blocking systems are enabled")).toBeInTheDocument();
    });

    // The conflict text must name the Advanced Blocking write node (the cluster
    // primary), not the node the query was observed on.
    expect(
      within(dialog).getByText(/Choose which blocking system to update for/),
    ).toHaveTextContent("extsentry.tesla.com");
    expect(
      within(dialog).getByText(/Choose which blocking system to update for/),
    ).toHaveTextContent("on node EQ10");
    expect(
      within(dialog).getByText(/Choose which blocking system to update for/),
    ).toHaveTextContent("(query observed on EQ14)");
  });
});
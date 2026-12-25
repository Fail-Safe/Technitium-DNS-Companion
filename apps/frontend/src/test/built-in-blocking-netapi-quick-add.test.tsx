import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BuiltInBlockingEditor } from "../components/configuration/BuiltInBlockingEditor";

const { state, pushToast } = vi.hoisted(() => ({
  pushToast: vi.fn(),
  state: {
    listAllowedDomains: vi.fn().mockResolvedValue({ domains: [] }),
    listBlockedDomains: vi.fn().mockResolvedValue({ domains: [] }),
    addAllowedDomain: vi.fn(),
    addBlockedDomain: vi.fn(),
    deleteAllowedDomain: vi.fn(),
    deleteBlockedDomain: vi.fn(),
    getBlockingSettings: vi.fn().mockResolvedValue({
      enableBlocking: true,
      blockingType: "NxDomain",
      blockListUrls: [],
      customBlockingAddresses: [],
    }),
    updateBlockingSettings: vi.fn(),
    temporaryDisableBlocking: vi.fn(),
    reEnableBlocking: vi.fn(),
    forceBlockListUpdate: vi.fn(),
    createConfigSnapshot: vi.fn(),
  },
}));

vi.mock("../context/useTechnitiumState", () => ({
  useTechnitiumState: () => state,
}));
vi.mock("../context/useToast", () => ({
  useToast: () => ({ pushToast }),
}));
vi.mock("../hooks/useBlockListCatalog", () => ({
  useBlockListCatalog: () => ({
    fetchHageziCatalog: vi.fn(),
    isLoading: false,
    catalog: null,
  }),
}));

describe("Built-in blocking NetAPI quick add", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("links to NetAPI attribution and adds the strict list", async () => {
    render(
      <BuiltInBlockingEditor selectedNodeId="node-1" onRefresh={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Settings/ }));
    await screen.findByText("Block List URLs (0)");
    fireEvent.click(screen.getByRole("button", { name: "More options" }));

    const attributionLink = await screen.findByRole("link", {
      name: "NetAPI Adult Websites",
    });
    expect(attributionLink).toHaveAttribute(
      "href",
      "https://netapi.com/list-of-adult-websites/",
    );
    expect(attributionLink).toHaveAttribute("target", "_blank");

    const row = attributionLink.closest("li");
    expect(row).not.toBeNull();
    fireEvent.click(within(row!).getByRole("button", { name: "Add" }));

    await screen.findByText("Block List URLs (1)");
    expect(
      screen.getByText("https://netapi.com/api2/netapi-adult-strict.txt"),
    ).toBeInTheDocument();
    expect(screen.getByText(/You have unsaved changes/)).toBeInTheDocument();
  });
});

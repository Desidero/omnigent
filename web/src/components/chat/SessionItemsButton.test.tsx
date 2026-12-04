import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/useIsMobileViewport", () => ({ useIsMobileViewport: () => viewport.mobile }));

import type { Session } from "@/lib/types";
import {
  DISMISSED_ITEMS_LABEL_KEY,
  ItemLabelIndexContext,
  ItemLabelSessionContext,
  buildItemLabelIndex,
  itemLabelsIn,
  struckItemLabelsIn,
  type ItemLabelSource,
} from "@/lib/itemLabels";
import { requestItemComment } from "@/lib/itemCommentDrafts";
import {
  LinkTargetResolverContext,
  createLinkTargetResolver,
  type LinkTargetResolver,
} from "@/lib/linkTargets";
import { collectSessionLinks } from "@/lib/sessionLinks";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SessionItemsHeaderSlot, useSessionItemsHeaderHost } from "@/shell/SessionItemsHeaderSlot";
import { SessionItemsButton } from "./SessionItemsButton";

beforeEach(() => {
  viewport.mobile = false;
});

afterEach(() => {
  cleanup();
});

/** The button as the transcript mounts it: in the header slot, or nothing without one. */
function TranscriptItems({ sources }: { sources: ItemLabelSource[] }) {
  const host = useSessionItemsHeaderHost("conv_1");
  const index = buildItemLabelIndex(
    sources.map((source) => ({
      source,
      labels: itemLabelsIn(source.text),
      struck: struckItemLabelsIn(source.text),
    })),
  );
  return (
    <ItemLabelIndexContext.Provider value={index}>
      <ItemLabelSessionContext.Provider value="conv_1">
        {host ? (
          <SessionItemsButton host={host} links={collectSessionLinks(sources, index)} />
        ) : (
          <span data-testid="no-header-slot" />
        )}
      </ItemLabelSessionContext.Provider>
    </ItemLabelIndexContext.Provider>
  );
}

function renderButton(
  texts: string[],
  labels: Session["labels"] = {},
  header = true,
  resolveLinkTarget: LinkTargetResolver = createLinkTargetResolver([], null),
) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["session", "conv_1"], { id: "conv_1", labels });
  const sources = texts.map((text, position): ItemLabelSource => ({
    messageId: `m${position}`,
    role: "assistant",
    text,
  }));
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TooltipProvider>
          <header data-testid="header">
            {header && <SessionItemsHeaderSlot sessionId="conv_1" />}
          </header>
          <main data-testid="transcript">
            <LinkTargetResolverContext.Provider value={resolveLinkTarget}>
              <TranscriptItems sources={sources} />
            </LinkTargetResolverContext.Provider>
          </main>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ITEMS = "- [Q1] **Backfill window.** Batch it?\n- [Q2] **Soft-deleted rows.** Copy or drop?";
const PIN = "[L1] **Release checklist** https://example.com/checklist";
const PUBLISHED = "Published the [Patch catalog](https://claude.ai/artifact/aaa).";

const trigger = () => screen.getByTestId("session-items-trigger");
const openPanel = () => {
  fireEvent.click(trigger());
  return screen.getByTestId("session-items-panel");
};

describe("SessionItemsButton", () => {
  it("renders in the header slot with the open count as its badge", () => {
    renderButton([ITEMS, "~~[Q1]~~ batching it.", PIN]);

    expect(within(screen.getByTestId("header")).getByTestId("session-items-trigger")).toBe(
      trigger(),
    );
    expect(screen.getByTestId("transcript").contains(trigger())).toBe(false);
    // Q2 is open; Q1 is closed and L1 is a link, not an item.
    expect(screen.getByTestId("session-items-count").textContent).toBe("1");
    expect(trigger().getAttribute("aria-label")).toBe("Open items and links (1 open)");
    expect(screen.queryByTestId("session-items-panel")).toBeNull();
  });

  it("leaves dismissed items out of the badge", () => {
    renderButton([ITEMS, "Looking."], { [DISMISSED_ITEMS_LABEL_KEY]: "Q2" });
    expect(screen.getByTestId("session-items-count").textContent).toBe("1");
  });

  it("shows no badge when only links are listed, and no button with neither", () => {
    renderButton([PUBLISHED]);
    expect(trigger().getAttribute("aria-label")).toBe("Open items and links");
    expect(screen.queryByTestId("session-items-count")).toBeNull();
    cleanup();

    renderButton(["Use [A4] paper.", "See https://example.com/unrelated."]);
    expect(screen.queryByTestId("session-items-trigger")).toBeNull();
  });

  it("is not rendered without a header slot", () => {
    renderButton([ITEMS, PIN], {}, false);
    expect(screen.getByTestId("no-header-slot")).toBeTruthy();
    expect(screen.queryByTestId("session-items-trigger")).toBeNull();
  });

  it("opens a panel with the open items tracker, expanded, and the links", () => {
    renderButton([ITEMS, "~~[Q1]~~ batching it.", PUBLISHED, PIN]);
    const panel = openPanel();

    const items = within(panel).getByTestId("open-items") as HTMLDetailsElement;
    expect(items.open).toBe(true);
    expect(items.textContent).toContain("Open items(1)");
    expect(items.textContent).toContain("Closed (1)");
    expect(within(items).getAllByRole("button", { name: "Show item Q2" })).toHaveLength(2);
    expect(within(items).getByRole("button", { name: "Dismiss item Q2" })).toBeTruthy();
    expect(items.textContent).not.toContain("L1");
    // Unlike the pinned bar, a press elsewhere in the panel leaves the list expanded.
    fireEvent.pointerDown(document.body);
    expect(items.open).toBe(true);

    const links = within(panel).getByTestId("session-links");
    expect(links.textContent).toContain("Links(2)");
    const [pinned, published] = within(links).getAllByRole("link") as HTMLAnchorElement[];
    expect(pinned.textContent).toContain("Release checklist");
    expect(pinned.textContent).toContain("example.com");
    expect(pinned.href).toBe("https://example.com/checklist");
    expect(published.textContent).toContain("Patch catalog");
    expect(published.href).toBe("https://claude.ai/artifact/aaa");
    for (const link of [pinned, published]) {
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener noreferrer");
    }
    expect(within(links).getByRole("button", { name: "Show link L1" })).toBeTruthy();
  });

  it("shows each link's target the way chips do: icon, title, then the reference or host", () => {
    const resolver = createLinkTargetResolver(
      [
        {
          name: "GitHub",
          kind: "git",
          provider: "github",
          host: "github.com",
          pattern: "",
          url: null,
          enabled: true,
        },
      ],
      {
        provider: "github",
        origin: "https://github.com",
        repository: "acme/app",
        pullNumbers: new Set(),
      },
    );
    const pull = "[L2] **Login fix** https://github.com/acme/app/pull/84";
    const bare = "[L3] https://github.com/other/lib/issues/5";
    renderButton([PIN, pull, bare, PUBLISHED], {}, true, resolver);
    const links = within(openPanel()).getByTestId("session-links");
    const rows = within(links).getAllByTestId("titled-link-target");
    const kinds = rows.map((row) =>
      row.querySelector("[data-link-kind]")?.getAttribute("data-link-kind"),
    );
    expect(kinds).toEqual(["web", "request", "issue", "artifact"]);
    expect(rows.map((row) => row.textContent)).toEqual([
      "Release checklist example.com",
      "Login fix PR #84",
      // Untitled: named by its reference, with no tag.
      "other/lib#5",
      "Patch catalog Artifact",
    ]);
    expect(within(links).getAllByRole("link")[1].getAttribute("title")).toBe(
      "GitHub · https://github.com/acme/app/pull/84",
    );
  });

  it("says what Links collects while there are none, and omits the tracker without items", () => {
    renderButton([ITEMS, "Looking."]);
    expect(within(openPanel()).getByTestId("session-links").textContent).toContain("[L1]");
    cleanup();

    renderButton([PUBLISHED]);
    const panel = openPanel();
    expect(within(panel).queryByTestId("open-items")).toBeNull();
    expect(within(panel).getAllByRole("link")).toHaveLength(1);
  });

  it("closes when an item's preview jumps to its message", () => {
    renderButton([ITEMS, "Still need [Q2]."]);
    const panel = openPanel();
    fireEvent.click(within(panel).getAllByRole("button", { name: /^Show item Q2/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Show in conversation" }));
    expect(screen.queryByTestId("session-items-panel")).toBeNull();
  });

  it("closes when a comment on an item is started, on desktop and on a phone", () => {
    for (const mobile of [false, true]) {
      viewport.mobile = mobile;
      renderButton([ITEMS, "Still need [Q2]."]);
      openPanel();
      act(() => requestItemComment("conv_1", { label: "Q2", title: "Soft-deleted rows." }));
      expect(screen.queryByTestId("session-items-panel")).toBeNull();
      cleanup();
    }
  });

  it("opens as a dialog on a phone, with the same sections", () => {
    viewport.mobile = true;
    renderButton([ITEMS, "Looking.", PUBLISHED]);
    expect(screen.getByTestId("session-items-count").textContent).toBe("2");

    const panel = openPanel();
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(within(panel).getByText("Open items and links")).toBeTruthy();
    expect((within(panel).getByTestId("open-items") as HTMLDetailsElement).open).toBe(true);
    expect(within(panel).getByRole("link").textContent).toContain("Patch catalog");
  });

  describe("on the iOS shell, with its keyboard", () => {
    // The shell reports the keyboard natively; WebKit's own viewport stays full height.
    let nativeViewport: { width: number; height: number };
    let keyboardListeners: Set<() => void>;
    let sheetResized: Set<ResizeObserverCallback>;
    const raiseKeyboard = (visibleHeight: number) =>
      act(() => {
        nativeViewport.height = visibleHeight;
        for (const listener of [...keyboardListeners]) listener();
      });
    const resizeSheet = () =>
      act(() => {
        for (const callback of [...sheetResized]) callback([], {} as ResizeObserver);
      });

    beforeEach(() => {
      viewport.mobile = true;
      vi.stubGlobal("innerHeight", 844);
      vi.stubGlobal(
        "visualViewport",
        Object.assign(new EventTarget(), { offsetTop: 0, height: 844 }),
      );
      nativeViewport = { width: window.innerWidth, height: 844 };
      keyboardListeners = new Set();
      vi.stubGlobal("omnigentNative", {
        kind: "ios",
        getKeyboardViewport: () => nativeViewport,
        onKeyboardViewportChanged: (listener: () => void) => {
          keyboardListeners.add(listener);
          return () => keyboardListeners.delete(listener);
        },
      });
      sheetResized = new Set();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          private readonly callback: ResizeObserverCallback;
          constructor(callback: ResizeObserverCallback) {
            this.callback = callback;
          }
          observe() {
            sheetResized.add(this.callback);
          }
          disconnect() {
            sheetResized.delete(this.callback);
          }
        },
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("stands the sheet on the keyboard and keeps the focused control in view", () => {
      renderButton([ITEMS, "Looking."]);
      const panel = openPanel();
      expect(panel.style.bottom).toBe("");
      const field = within(panel).getAllByRole("button", { name: /^Show item Q2/ })[0];
      act(() => field.focus());
      const reveal = vi.fn();
      field.scrollIntoView = reveal;

      // 336px of the full-height page are under the keyboard.
      raiseKeyboard(508);
      expect(panel.style.bottom).toBe("336px");
      expect(panel.style.paddingBottom).toBe("1rem");
      expect(reveal).toHaveBeenCalledWith({ block: "nearest" });

      // The height cap shrinks a frame later: the field is brought back again.
      reveal.mockClear();
      resizeSheet();
      expect(reveal).toHaveBeenCalledWith({ block: "nearest" });

      raiseKeyboard(844);
      expect(panel.style.bottom).toBe("");
      expect(panel.style.paddingBottom).toBe("");
      reveal.mockClear();
      resizeSheet();
      expect(reveal).not.toHaveBeenCalled();
    });

    it("leaves focus in an item's card, opened from the sheet, to the card", () => {
      renderButton([ITEMS, "Still need [Q2]."]);
      const panel = openPanel();
      fireEvent.click(within(panel).getAllByRole("button", { name: /^Show item Q2/ })[0]);
      const inCard = screen.getByRole("button", { name: "Show in conversation" });
      expect(panel.contains(inCard)).toBe(false);
      act(() => inCard.focus());
      const reveal = vi.fn();
      inCard.scrollIntoView = reveal;

      raiseKeyboard(508);
      expect(panel.style.bottom).toBe("336px");
      resizeSheet();
      expect(reveal).not.toHaveBeenCalled();
    });

    it("closes when a field behind it takes focus, so it never stands over the composer", () => {
      renderButton([ITEMS, "Looking."]);
      openPanel();
      const composer = document.createElement("textarea");
      document.body.appendChild(composer);

      act(() => composer.focus());
      raiseKeyboard(508);
      expect(screen.queryByTestId("session-items-panel")).toBeNull();
      composer.remove();
    });
  });
});

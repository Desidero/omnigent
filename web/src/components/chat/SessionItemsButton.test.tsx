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
        {host ? <SessionItemsButton host={host} /> : <span data-testid="no-header-slot" />}
      </ItemLabelSessionContext.Provider>
    </ItemLabelIndexContext.Provider>
  );
}

function renderButton(texts: string[], labels: Session["labels"] = {}, header = true) {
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
            <TranscriptItems sources={sources} />
          </main>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ITEMS = "- [Q1] **Backfill window.** Batch it?\n- [Q2] **Soft-deleted rows.** Copy or drop?";

const trigger = () => screen.getByTestId("session-items-trigger");
const openPanel = () => {
  fireEvent.click(trigger());
  return screen.getByTestId("session-items-panel");
};

describe("SessionItemsButton", () => {
  it("renders in the header slot with the open count as its badge", () => {
    renderButton([ITEMS, "~~[Q1]~~ batching it."]);

    expect(within(screen.getByTestId("header")).getByTestId("session-items-trigger")).toBe(
      trigger(),
    );
    expect(screen.getByTestId("transcript").contains(trigger())).toBe(false);
    expect(screen.getByTestId("session-items-count").textContent).toBe("1");
    expect(trigger().getAttribute("aria-label")).toBe("Open items (1 open)");
    expect(screen.queryByTestId("session-items-panel")).toBeNull();
  });

  it("leaves dismissed items out of the badge", () => {
    renderButton([ITEMS, "Looking."], { [DISMISSED_ITEMS_LABEL_KEY]: "Q2" });
    expect(screen.getByTestId("session-items-count").textContent).toBe("1");
  });

  it("shows no badge once every item is closed, and no button until labels are in use", () => {
    renderButton([ITEMS, "~~[Q1]~~ and ~~[Q2]~~ are settled."]);
    expect(trigger().getAttribute("aria-label")).toBe("Open items");
    expect(screen.queryByTestId("session-items-count")).toBeNull();
    cleanup();

    renderButton(["Use [A4] paper."]);
    expect(screen.queryByTestId("session-items-trigger")).toBeNull();
  });

  it("is not rendered without a header slot", () => {
    renderButton([ITEMS], {}, false);
    expect(screen.getByTestId("no-header-slot")).toBeTruthy();
    expect(screen.queryByTestId("session-items-trigger")).toBeNull();
  });

  it("opens a panel with the open items tracker, expanded", () => {
    renderButton([ITEMS, "~~[Q1]~~ batching it.", "Tests pass."]);
    const items = within(openPanel()).getByTestId("open-items") as HTMLDetailsElement;

    expect(items.open).toBe(true);
    expect(items.textContent).toContain("Open items(1)");
    expect(items.textContent).toContain("Closed (1)");
    expect(within(items).getAllByRole("button", { name: "Show item Q2" })).toHaveLength(2);
    expect(within(items).getByRole("button", { name: "Dismiss item Q2" })).toBeTruthy();
    // Unlike the pinned bar, a press elsewhere in the panel leaves the list expanded.
    fireEvent.pointerDown(document.body);
    expect(items.open).toBe(true);
  });

  it("closes when an item's preview jumps to its message", () => {
    renderButton([ITEMS, "Still need [Q2]."]);
    const panel = openPanel();
    fireEvent.click(within(panel).getAllByRole("button", { name: /^Show item Q2/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Show in conversation" }));
    expect(screen.queryByTestId("session-items-panel")).toBeNull();
  });

  it("opens as a dialog on a phone, with the same tracker", () => {
    viewport.mobile = true;
    renderButton([ITEMS, "Looking."]);
    expect(screen.getByTestId("session-items-count").textContent).toBe("2");

    const panel = openPanel();
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(within(panel).getByRole("heading", { name: "Open items" })).toBeTruthy();
    expect((within(panel).getByTestId("open-items") as HTMLDetailsElement).open).toBe(true);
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

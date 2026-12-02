// The item card's reply box: what is typed is the item's comment draft, a
// finished reply waits in the list as pending (or closes the card through
// onDone), and the box stays in view above a phone keyboard without taking
// focus by itself.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getItemCommentState,
  markItemCommentsSubmitted,
  resetItemCommentDraftsForTests,
  saveItemCommentDraft,
} from "@/lib/itemCommentDrafts";
import { ItemReplyBox } from "./ItemReplyBox";

const SESSION_ID = "conv_reply";

function renderBox(canReply = true) {
  return render(
    <ItemReplyBox sessionId={SESSION_ID} label="Q2" title="Cache scope" canReply={canReply} />,
  );
}

const box = () => screen.getByRole("textbox", { name: "Reply to Q2" });
const drafts = () => getItemCommentState(SESSION_ID).drafts;

let scrollIntoView: ReturnType<typeof vi.fn>;

beforeEach(() => {
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element["scrollIntoView"];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetItemCommentDraftsForTests();
  localStorage.clear();
});

describe("ItemReplyBox", () => {
  it("saves what is typed as the item's draft and drops it when emptied", () => {
    renderBox();
    expect(document.activeElement).not.toBe(box());

    fireEvent.change(box(), { target: { value: "Per-user." } });
    expect(drafts()).toMatchObject([{ label: "Q2", title: "Cache scope", text: "Per-user." }]);
    const id = drafts()[0].id;
    fireEvent.change(box(), { target: { value: "Per-user, 1 GB." } });
    expect(drafts()).toMatchObject([{ id, text: "Per-user, 1 GB." }]);
    expect(screen.getByText(/Saved as a draft/)).toBeTruthy();
    // Being written, it is not listed again as pending.
    expect(screen.queryByTestId("item-comment-draft")).toBeNull();

    fireEvent.change(box(), { target: { value: "  " } });
    expect(drafts()).toEqual([]);
  });

  it("finishes a reply with Reply or Mod+Enter, leaving it pending", () => {
    renderBox();
    expect(screen.getByRole("button", { name: "Reply" })).toBeDisabled();
    fireEvent.change(box(), { target: { value: "First." } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.change(box(), { target: { value: "Second." } });
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });

    expect(box()).toHaveValue("");
    expect(drafts().map((draft) => draft.text)).toEqual(["First.", "Second."]);
    const pending = screen.getAllByTestId("item-comment-draft");
    expect(pending.map((row) => row.textContent)).toEqual([
      expect.stringContaining("First."),
      expect.stringContaining("Second."),
    ]);
    expect(pending[0].textContent).toContain("You · pending, sent with your next message");
  });

  it("calls onDone once Reply or Mod+Enter keeps the reply, and says so", () => {
    const onDone = vi.fn();
    render(
      <ItemReplyBox
        sessionId={SESSION_ID}
        label="Q2"
        title="Cache scope"
        canReply
        onDone={onDone}
      />,
    );
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.change(box(), { target: { value: "First." } });
    expect(screen.getByText("Saved as a draft · Reply saves and closes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.change(box(), { target: { value: "Second." } });
    fireEvent.keyDown(box(), { key: "Enter", metaKey: true });

    expect(onDone).toHaveBeenCalledTimes(2);
    expect(drafts().map((draft) => draft.text)).toEqual(["First.", "Second."]);
  });

  it("keeps a plain Enter as a new line", () => {
    renderBox();
    fireEvent.change(box(), { target: { value: "One" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box()).toHaveValue("One");
    expect(screen.queryByTestId("item-comment-draft")).toBeNull();
  });

  it("starts a new reply once the one being written goes out with a message", () => {
    renderBox();
    fireEvent.change(box(), { target: { value: "Ship it." } });
    const id = drafts()[0].id;

    act(() => markItemCommentsSubmitted(SESSION_ID, [id], { id: "sub_1", text: "…" }));

    expect(box()).toHaveValue("");
    expect(screen.getByTestId("item-comment-draft").textContent).toContain("You · sending");
    fireEvent.change(box(), { target: { value: "One more." } });
    expect(drafts().filter((draft) => !draft.submissionId)).toMatchObject([{ text: "One more." }]);
    expect(drafts().find((draft) => draft.id === id)?.text).toBe("Ship it.");
  });

  it("keeps a draft's files when its text is edited or cleared", () => {
    saveItemCommentDraft(SESSION_ID, {
      id: "d1",
      label: "Q2",
      title: "Cache scope",
      text: "See the chart.",
      files: [{ id: "f1", name: "chart.png", type: "image/png", size: 1 }],
      createdAt: 1,
    });
    renderBox();
    expect(screen.getByTestId("item-comment-draft").textContent).toContain("chart.png");

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(document.activeElement).toBe(box());
    fireEvent.change(box(), { target: { value: "" } });

    expect(drafts()).toMatchObject([{ id: "d1", text: "", files: [{ name: "chart.png" }] }]);
  });

  it("shows pending drafts read only, with Delete, where no composer takes comments", () => {
    saveItemCommentDraft(SESSION_ID, {
      id: "d1",
      label: "Q2",
      title: "Cache scope",
      text: "Old draft.",
      files: [],
      createdAt: 1,
    });
    renderBox(false);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(drafts()).toEqual([]);
  });

  it("scrolls into view when focused and again as a phone keyboard resizes the viewport", () => {
    const viewport = new EventTarget();
    vi.stubGlobal("visualViewport", viewport);
    renderBox();
    expect(scrollIntoView).not.toHaveBeenCalled();

    act(() => {
      box().focus();
    });
    return new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
        scrollIntoView.mockClear();
        viewport.dispatchEvent(new Event("resize"));
        expect(scrollIntoView).toHaveBeenCalledTimes(1);

        act(() => box().blur());
        scrollIntoView.mockClear();
        viewport.dispatchEvent(new Event("resize"));
        expect(scrollIntoView).not.toHaveBeenCalled();
        resolve();
      });
    });
  });

  it("uses a 16px font on phones so focusing it does not zoom the page", () => {
    renderBox();
    expect(box().className).toContain("text-base");
    expect(box().className).toContain("md:text-sm");
  });
});

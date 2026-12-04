// The header button's one badge: the open count, blue while replies are new,
// and an empty blue dot when only new replies are left.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OpenItemsBadge } from "./OpenItemsUnread";

afterEach(() => cleanup());

const badge = () => screen.queryByTestId("session-items-count");

describe("OpenItemsBadge", () => {
  it("shows the open count, and nothing when there is nothing to show", () => {
    const { rerender } = render(<OpenItemsBadge openCount={3} newReplyCount={0} />);
    expect(badge()?.textContent).toBe("3");
    expect(badge()?.dataset.unread).toBeUndefined();
    expect(badge()?.className).toContain("bg-primary");

    rerender(<OpenItemsBadge openCount={0} newReplyCount={0} />);
    expect(badge()).toBeNull();
  });

  it("turns the count blue while replies are new, with no second dot", () => {
    const { container } = render(<OpenItemsBadge openCount={120} newReplyCount={2} />);
    expect(badge()?.textContent).toBe("99+");
    expect(badge()?.dataset.unread).toBe("true");
    expect(badge()?.className).toContain("bg-session-active");
    expect(container.children).toHaveLength(1);
  });

  it("is an empty blue dot when nothing is open but a reply is new", () => {
    render(<OpenItemsBadge openCount={0} newReplyCount={1} />);
    expect(badge()?.textContent).toBe("");
    expect(badge()?.dataset.unread).toBe("true");
    expect(badge()?.className).toContain("bg-session-active");
  });
});

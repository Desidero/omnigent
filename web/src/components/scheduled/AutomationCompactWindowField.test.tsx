import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  AutomationCompactWindowField,
  COMPACT_WINDOW_HELP,
  parseCompactWindow,
} from "./AutomationCompactWindowField";

describe("parseCompactWindow", () => {
  it.each([
    ["", null],
    ["   ", null],
    ["200000", 200_000],
    ["200,000", 200_000],
    ["200k", 200_000],
    [" 1000K ", 1_000_000],
    ["100000", 100_000],
    ["10000000", 10_000_000],
  ])("reads %j", (text, expected) => {
    expect(parseCompactWindow(text)).toBe(expected);
  });

  it.each(["99999", "99k", "10000001", "1.5k", "abc", "-200000", "200m"])("rejects %j", (text) => {
    expect(parseCompactWindow(text)).toBeUndefined();
  });
});

describe("AutomationCompactWindowField", () => {
  it("shows the cost and compaction trade-off and reports edits", () => {
    const onChange = vi.fn();
    render(<AutomationCompactWindowField value="" onChange={onChange} invalid={false} />);

    const input = screen.getByLabelText("Compact context at (tokens)");
    expect(input).toHaveAccessibleDescription(COMPACT_WINDOW_HELP);
    expect(input).toHaveAttribute("placeholder", "Claude default");

    fireEvent.change(input, { target: { value: "200k" } });
    expect(onChange).toHaveBeenCalledWith("200k");
  });

  it("marks an invalid value", () => {
    render(<AutomationCompactWindowField value="5" onChange={() => {}} invalid />);
    expect(screen.getByLabelText("Compact context at (tokens)")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });
});

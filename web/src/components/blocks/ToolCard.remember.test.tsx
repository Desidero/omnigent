import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ExpansionMemoryProvider } from "@/hooks/expansionMemory";
import { ToolCard } from "./ToolCard";

afterEach(cleanup);

function card(mounted: boolean) {
  return (
    <StrictMode>
      <TooltipProvider>
        <ExpansionMemoryProvider scope="conv">
          {mounted && (
            <ToolCard
              name="Bash"
              arguments={{ command: "ls" }}
              output="file.txt"
              state="output-available"
              rememberKey="item_1"
            />
          )}
        </ExpansionMemoryProvider>
      </TooltipProvider>
    </StrictMode>
  );
}

it("brings a remembered open card back without its enter animation, in StrictMode too", () => {
  const view = render(card(true));
  const trigger = screen.getAllByRole("button")[0]!;
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  view.rerender(card(false));
  view.rerender(card(true));
  const body = document.querySelector<HTMLElement>("[data-slot='collapsible-content']");
  expect(screen.getAllByRole("button")[0]!.getAttribute("aria-expanded")).toBe("true");
  expect(body).not.toBe(null);
  expect(body?.style.animationName).toBe("none");
});

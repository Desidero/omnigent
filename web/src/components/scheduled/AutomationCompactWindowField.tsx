import { Input } from "@/components/ui/input";
import { MAX_COMPACT_WINDOW_TOKENS, MIN_COMPACT_WINDOW_TOKENS } from "@/lib/scheduledTasksApi";

export const COMPACT_WINDOW_HELP =
  "Claude sessions only. Claude Code compacts the context once it reaches this many tokens instead of near the model's full window, so long runs cost less per turn but compact, and lose detail, more often. Leave blank for Claude's default.";
export const COMPACT_WINDOW_INVALID = `Enter a whole number of tokens from ${MIN_COMPACT_WINDOW_TOKENS.toLocaleString("en-US")} to ${MAX_COMPACT_WINDOW_TOKENS.toLocaleString("en-US")}, such as 200000 or 200k, or leave it blank.`;

/**
 * The window the field's text names: `null` when blank, tokens for `200000`,
 * `200,000` or `200k`, and `undefined` for anything else or a size out of range.
 */
export function parseCompactWindow(text: string): number | null | undefined {
  const compact = text
    .trim()
    .replace(/[,_\s]/g, "")
    .toLowerCase();
  if (compact === "") return null;
  const match = /^(\d+)(k?)$/.exec(compact);
  if (match === null) return undefined;
  const tokens = Number(match[1]) * (match[2] === "k" ? 1000 : 1);
  if (tokens < MIN_COMPACT_WINDOW_TOKENS || tokens > MAX_COMPACT_WINDOW_TOKENS) return undefined;
  return tokens;
}

interface AutomationCompactWindowFieldProps {
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}

/** Advanced-settings row for the Claude Code auto-compact window of an automation's sessions. */
export function AutomationCompactWindowField({
  value,
  onChange,
  invalid,
}: AutomationCompactWindowFieldProps) {
  return (
    <div className="py-px" data-testid="task-compact-window-field">
      <div className="flex min-h-9 items-center justify-between gap-4">
        <label htmlFor="task-compact-window" className="text-ui text-muted-foreground">
          Compact context at (tokens)
        </label>
        <Input
          id="task-compact-window"
          inputMode="numeric"
          placeholder="Claude default"
          className="h-9! min-h-9! w-32 border-transparent py-2 pr-8 pl-2.5 text-right text-ui leading-5 font-normal shadow-none hover:bg-muted focus-visible:border-transparent focus-visible:bg-muted focus-visible:ring-0"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={invalid}
          aria-describedby="task-compact-window-help"
        />
      </div>
      <p id="task-compact-window-help" className="pb-1 text-xs text-muted-foreground">
        {COMPACT_WINDOW_HELP}
      </p>
    </div>
  );
}

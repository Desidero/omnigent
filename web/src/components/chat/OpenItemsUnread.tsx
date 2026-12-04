// How unread agent replies on open items look: the header button's dot, an
// item row's marker, the chat chip's dot, a new reply's highlight, the
// panel's "New" chip, and the sidebar's row pill and button dot. Kept in one place so the look can change without
// touching the read-state logic. Blue (`session-active`) is theirs: amber
// already marks the latest reply's items and drafts, pink the open count.

import { ReplyIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** "N new replies", as the header button's name and tooltip say it. */
export function newRepliesText(count: number): string {
  return `${count} new ${count === 1 ? "reply" : "replies"}`;
}

/**
 * The open-items button's badges: the open count on the icon's top right, as
 * always, and while any thread has agent replies the person has not read, a
 * blue dot on its top left, ringed in the background colour. The dot pulses
 * once each time the number of new replies grows.
 */
export function OpenItemsBadge({
  openCount,
  newReplyCount,
}: {
  openCount: number;
  newReplyCount: number;
}) {
  return (
    <>
      {newReplyCount > 0 && (
        <span
          // A new key replays the pulse.
          key={newReplyCount}
          data-testid="session-items-unread"
          aria-hidden="true"
          className="absolute -top-1.5 -left-1.5 flex size-2.5 rounded-full bg-session-active ring-2 ring-background max-md:size-3"
        >
          <span className="absolute inset-0 animate-ping rounded-full bg-session-active/70 [animation-iteration-count:1] motion-reduce:hidden" />
        </span>
      )}
      {openCount > 0 && (
        <span
          data-testid="session-items-count"
          aria-hidden="true"
          className="absolute -top-1.5 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-[10px] leading-none font-medium text-primary-foreground tabular-nums"
        >
          {openCount > 99 ? "99+" : openCount}
        </span>
      )}
    </>
  );
}

/** The button's accessible name, which says what the badges show. */
export function openItemsButtonName(
  name: string,
  openCount: number,
  newReplyCount: number,
): string {
  const parts = [
    ...(openCount > 0 ? [`${openCount} open`] : []),
    ...(newReplyCount > 0 ? [newRepliesText(newReplyCount)] : []),
  ];
  return parts.length > 0 ? `${name} (${parts.join(", ")})` : name;
}

/** The dot before an item row's title while it has new replies. */
export function UnreadRowDot() {
  return (
    <span data-testid="open-item-unread" className="flex shrink-0 items-center">
      <span className="size-2 rounded-full bg-session-active" aria-hidden="true" />
      <span className="sr-only">New reply</span>
    </span>
  );
}

/** Classes for an item row's title while it has new replies. */
export function unreadRowTitleClass(unread: boolean): string | undefined {
  return unread ? "font-semibold" : undefined;
}

/** Classes for a row that is new and expanded. */
export function unreadRowClass(unread: boolean, expanded: boolean): string | undefined {
  return unread && expanded ? "rounded-md bg-session-active/[0.06]" : undefined;
}

/** The corner dot on an item's chip in the chat while it has new replies. */
export function UnreadChipDot() {
  return (
    <span
      data-testid="item-chip-unread"
      aria-hidden="true"
      className="absolute -top-1 -right-1 size-[7px] rounded-full bg-session-active ring-2 ring-background"
    />
  );
}

/** The rule above the first reply that is new since the thread was last read. */
export function NewRepliesDivider() {
  return (
    <div
      data-testid="open-item-new-divider"
      className="flex items-center gap-2 text-[11px] font-semibold text-session-active before:h-px before:w-2 before:bg-session-active/55 after:h-px after:flex-1 after:bg-session-active/55"
    >
      New
    </div>
  );
}

/** Classes for a thread reply: a new one stands out. */
export function threadReplyClass(isNew: boolean): string {
  return cn(
    "border-l-2 pl-2",
    isNew ? "rounded-r-md border-session-active bg-session-active/[0.07] py-1" : "border-border",
  );
}

/** Classes for a new reply's author name. */
export function newReplyAuthorClass(isNew: boolean): string | undefined {
  return isNew ? "font-semibold text-session-active" : undefined;
}

/** The "New" filter chip's colours. */
export function newFilterChipClass(pressed: boolean): string {
  return pressed
    ? "border-session-active bg-session-active text-background"
    : "border-session-active/50 text-session-active hover:bg-session-active/10 hover:text-session-active";
}

/** The "New replies" group heading's colour. */
export function newRepliesHeadingClass(): string {
  return "font-semibold text-session-active hover:text-session-active";
}

/** The panel heading's note, e.g. "2 new replies". */
export function UnreadHeadingNote({ count }: { count: number }) {
  return <span className="text-xs font-semibold text-session-active">{newRepliesText(count)}</span>;
}

export const MARK_ALL_READ_LABEL = "Mark all read";

/** "N threads with new replies", as a sidebar row says it. */
export function threadsWithNewRepliesText(count: number): string {
  return `${count} ${count === 1 ? "thread" : "threads"} with new replies`;
}

/** A sidebar row's pill: how many of the session's items have new agent replies. */
export function SidebarUnreadPill({ count }: { count: number }) {
  if (count === 0) return null;
  const text = threadsWithNewRepliesText(count);
  return (
    <span
      role="img"
      aria-label={text}
      title={text}
      data-testid="session-row-unread"
      className="ml-1.5 inline-flex h-4 shrink-0 items-center gap-0.5 rounded-full bg-session-active px-1.5 text-[10px] leading-none font-semibold text-background tabular-nums"
    >
      <ReplyIcon aria-hidden="true" className="size-2.5" />
      {count > 9 ? "9+" : count}
    </span>
  );
}

/** The dot on the collapsed sidebar's button while another session has new replies. */
export function SidebarButtonDot() {
  return (
    <span
      aria-hidden="true"
      data-testid="sidebar-button-unread"
      className="absolute -top-1 -right-1 size-2.5 rounded-full bg-session-active ring-2 ring-background"
    />
  );
}

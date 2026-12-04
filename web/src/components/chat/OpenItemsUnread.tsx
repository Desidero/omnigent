// How unread agent replies on open items look: the header button's badge, an
// item row's marker, the chat chip's dot, a new reply's highlight, the
// panel's "New" chip, and the sidebar's row dot and button dot. Kept in one
// place so the look can change without touching the read-state logic. Blue (`session-active`) is theirs: amber
// already marks the latest reply's items and drafts, pink the open count.

import { cn } from "@/lib/utils";

/** "N new replies", as the header button's name and tooltip say it. */
export function newRepliesText(count: number): string {
  return `${count} new ${count === 1 ? "reply" : "replies"}`;
}

/**
 * The open-items button's badge: the open count on the icon's top right,
 * turned blue while any thread has agent replies the person has not read
 * (an empty blue dot there when nothing is open). It pulses once each time
 * the number of new replies grows; that number is in the button's name and
 * tooltip.
 */
export function OpenItemsBadge({
  openCount,
  newReplyCount,
}: {
  openCount: number;
  newReplyCount: number;
}) {
  const unread = newReplyCount > 0;
  if (openCount === 0 && !unread) return null;
  return (
    <span
      // A new key replays the pulse.
      key={newReplyCount}
      data-testid="session-items-count"
      data-unread={unread ? "true" : undefined}
      aria-hidden="true"
      className={cn(
        "absolute flex items-center justify-center rounded-full",
        openCount > 0
          ? "-top-1.5 -right-2 h-3.5 min-w-3.5 px-0.5 text-[10px] leading-none font-medium tabular-nums"
          : "-top-1 -right-1 size-2.5 ring-2 ring-background max-md:size-3",
        unread ? "bg-session-active text-background" : "bg-primary text-primary-foreground",
      )}
    >
      {unread && (
        <span className="absolute inset-0 animate-ping rounded-full bg-session-active/70 [animation-iteration-count:1] motion-reduce:hidden" />
      )}
      {openCount > 0 && <span className="relative">{openCount > 99 ? "99+" : openCount}</span>}
    </span>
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

/**
 * A sidebar row's dot after the title while some of the session's items have
 * new agent replies; how many is in its name and tooltip. The size of the
 * row's unseen-messages dot, in the replies' blue.
 */
export function SidebarUnreadDot({ count }: { count: number }) {
  if (count === 0) return null;
  const text = threadsWithNewRepliesText(count);
  return (
    <span
      role="img"
      aria-label={text}
      title={text}
      data-testid="session-row-unread"
      className="ml-1.5 size-1.5 shrink-0 rounded-full bg-session-active"
    />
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

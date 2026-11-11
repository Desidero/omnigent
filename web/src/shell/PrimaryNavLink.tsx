import { Children, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Link } from "@/lib/routing";
import { cn } from "@/lib/utils";
import { MOBILE_GLASS_SURFACE } from "./mobileGlass";
import { SIDEBAR_ROW } from "./sidebarStyles";
import { PromotedNavItemMenu } from "./SidebarPromotedNav";

const HOVER_HIGHLIGHT = "hover:bg-muted hover:text-foreground dark:hover:bg-muted/50";
const ACTIVE_HIGHLIGHT =
  "bg-[var(--sidebar-active)] text-[var(--sidebar-active-foreground)] hover:bg-[var(--sidebar-active)] hover:text-[var(--sidebar-active-foreground)] dark:hover:bg-[var(--sidebar-active)] dark:hover:text-[var(--sidebar-active-foreground)]";

/** A link whose rows under it fold away, as a project folder's sessions do. */
export interface PrimaryNavLinkDisclosure {
  expanded: boolean;
  onToggle: () => void;
  /** Names what the chevron folds, for its tooltip. */
  label: string;
}

/** Full-width sidebar rows, or the icon-over-label cells of the phone drawer's strip. */
export type PrimaryNavLayout = "row" | "cell";

// Equal-width cells at least 44px tall.
const CELL =
  "h-auto min-h-11 min-w-0 flex-1 basis-0 flex-col gap-1 rounded-xl border-0 px-0.5 py-2.5 font-normal mobile-touch-target";

/** On the phone drawer, wraps the always-on destinations in one strip; elsewhere they stay rows. */
export function PrimaryNavStrip({
  layout,
  children,
}: {
  layout: PrimaryNavLayout;
  children: ReactNode;
}) {
  if (layout === "row") return children;
  // Every core destination can be hidden into More.
  if (Children.toArray(children).length === 0) return null;
  return (
    <div
      data-testid="sidebar-primary-nav-strip"
      className={cn("mb-1 flex gap-1 rounded-2xl p-1", MOBILE_GLASS_SURFACE)}
    >
      {children}
    </div>
  );
}

export interface PrimaryNavLinkProps {
  /** The row's promoted-nav ID, which Edit sidebar stores to hide it. */
  navItemId: string;
  to: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  componentId: string;
  testId?: string;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  trailing?: ReactNode;
  /**
   * The chevron that folds the rows under the link. Like a project folder's header, the icon
   * turns into it on desktop hover, it trails the label on touch layouts, and Left and Right
   * arrows collapse and expand; a click elsewhere on the link still navigates. Rows only.
   */
  disclosure?: PrimaryNavLinkDisclosure;
  layout?: PrimaryNavLayout;
  /** Visible label in a cell; the accessible name stays `label`. */
  shortLabel?: string;
  className?: string;
  ariaKeyShortcuts?: string;
}

export function PrimaryNavLink({
  navItemId,
  to,
  label,
  icon: Icon,
  active,
  componentId,
  testId,
  onClick,
  trailing,
  disclosure: disclosureProp,
  layout = "row",
  shortLabel,
  className,
  ariaKeyShortcuts,
}: PrimaryNavLinkProps) {
  const cell = layout === "cell";
  const visibleLabel = cell ? (shortLabel ?? label) : label;
  const disclosure = cell ? undefined : disclosureProp;
  const iconNode = (
    <Icon
      className={cn(
        "ui-icon",
        active ? "text-[var(--sidebar-active-foreground)]" : "text-muted-foreground",
      )}
    />
  );
  const toggleTitle = disclosure
    ? `${disclosure.expanded ? "Collapse" : "Expand"} ${disclosure.label}`
    : undefined;
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (disclosure && (event.target as Element).closest("[data-section-toggle]")) {
      event.preventDefault();
      disclosure.onToggle();
      return;
    }
    onClick?.(event);
  };
  const handleKeyDown = disclosure
    ? (event: KeyboardEvent<HTMLAnchorElement>) => {
        const expands =
          event.key === "ArrowRight" ? true : event.key === "ArrowLeft" ? false : null;
        if (expands === null) return;
        event.preventDefault();
        if (disclosure.expanded !== expands) disclosure.onToggle();
      }
    : undefined;
  return (
    <PromotedNavItemMenu id={navItemId} to={to}>
      <Button
        asChild
        variant="ghost"
        className={cn(
          cell
            ? CELL
            : [SIDEBAR_ROW, "w-full justify-start border-0 font-normal mobile-touch-target"],
          disclosure && "group",
          HOVER_HIGHLIGHT,
          active && ACTIVE_HIGHLIGHT,
          className,
        )}
        data-testid={testId}
      >
        <Link
          to={to}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          componentId={componentId}
          aria-current={active ? "page" : undefined}
          aria-expanded={disclosure?.expanded}
          aria-label={visibleLabel === label ? undefined : label}
          aria-keyshortcuts={ariaKeyShortcuts}
        >
          {disclosure ? (
            <span className="relative flex size-4 shrink-0 items-center justify-center">
              <span className="flex md:transition-opacity md:group-hover:opacity-0 md:group-focus-visible:opacity-0">
                {iconNode}
              </span>
              {/* Only the chevron toggles: on touch layouts, where it is hidden, the icon opens
                Spaces like the rest of the row. */}
              <span
                data-section-toggle
                title={toggleTitle}
                className="absolute inset-0 hidden cursor-default items-center justify-center md:flex"
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "size-3.5 opacity-0 transition-[transform,opacity]",
                    disclosure.expanded && "rotate-90",
                    "md:group-hover:opacity-100 md:group-focus-visible:opacity-100",
                  )}
                />
              </span>
            </span>
          ) : (
            iconNode
          )}
          {cell ? (
            // 4px under the Appearance interface size (11px at the phone default).
            <span className="max-w-full truncate text-[calc(var(--text-ui)-4px)] leading-tight tracking-tight">
              {visibleLabel}
            </span>
          ) : (
            label
          )}
          {disclosure && (
            <span
              data-section-toggle
              title={toggleTitle}
              className="flex shrink-0 cursor-default items-center md:hidden"
            >
              <ChevronRightIcon
                aria-hidden
                className={cn("size-3.5 transition-transform", disclosure.expanded && "rotate-90")}
              />
            </span>
          )}
          {trailing}
        </Link>
      </Button>
    </PromotedNavItemMenu>
  );
}

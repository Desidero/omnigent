// The viewer's pinned spaces in the phone's top bar and in an open space's own bar, which covers
// it: the sidebar that lists them is folded away. With one pinned the button opens it; with several it lists them.
import { CheckIcon, Loader2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link } from "@/lib/routing";
import { cn } from "@/lib/utils";
import { MobileHeaderButton } from "@/shell/MobileHeaderButton";
import { MOBILE_GLASS_SURFACE } from "@/shell/mobileGlass";

import { SPACES_ICON, SPACES_PATH, useIsCurrentSpace } from "./SpaceSidebarNav";
import { useSpaceShelf, useSpacesEnabled } from "./spaceQueries";
import { useOpenSpaceInPlace } from "./useOpenSpaceInPlace";

const ITEM_CLASS = "mobile-touch-target";

/** `inSpaceBar` sizes it like the other buttons of an open space's bar. */
export function PinnedSpacesButton({ inSpaceBar = false }: { inSpaceBar?: boolean }) {
  // Keeps the queries below out of headers on servers without spaces.
  return useSpacesEnabled() ? <PinnedSpaces inSpaceBar={inSpaceBar} /> : null;
}

function PinnedSpaces({ inSpaceBar }: { inSpaceBar: boolean }) {
  const pinned = useSpaceShelf().data?.pinned ?? [];
  const isCurrent = useIsCurrentSpace();
  const { open, openingId } = useOpenSpaceInPlace();
  const [first] = pinned;
  // Already on the only one: the button would lead nowhere.
  if (!first || (pinned.length === 1 && isCurrent(first.id))) return null;
  const BarButton = inSpaceBar ? Button : MobileHeaderButton;
  const iconSize = inSpaceBar ? "size-4" : "size-5";
  const icon =
    openingId === null ? (
      <SPACES_ICON aria-hidden className={iconSize} />
    ) : (
      <Loader2Icon aria-hidden className={cn(iconSize, "animate-spin")} />
    );
  const look = {
    type: "button",
    variant: "ghost",
    size: "icon-sm",
    className: cn(
      "text-muted-foreground hover:text-foreground",
      inSpaceBar && "mobile-touch-target shrink-0",
    ),
  } as const;
  if (pinned.length === 1) {
    return (
      <BarButton
        {...look}
        aria-label={`Open ${first.name}`}
        aria-busy={openingId !== null || undefined}
        data-testid="pinned-spaces-button"
        onClick={() => open(first.id)}
      >
        {icon}
      </BarButton>
    );
  }
  return (
    // Non-modal, so a tap outside dismisses it on a phone (see HeaderConversationMenu).
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <BarButton
          {...look}
          aria-label="Pinned spaces"
          aria-busy={openingId !== null || undefined}
          data-testid="pinned-spaces-button"
        >
          {icon}
        </BarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={16}
        className={cn("w-64 max-w-[calc(100vw-2rem)]", MOBILE_GLASS_SURFACE)}
      >
        {pinned.map((pin) => {
          const current = isCurrent(pin.id);
          return (
            <DropdownMenuItem
              key={pin.id}
              className={ITEM_CLASS}
              aria-current={current ? "page" : undefined}
              onSelect={() => {
                if (!current) open(pin.id);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{pin.name}</span>
              {current && <CheckIcon aria-hidden className="size-4" />}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className={ITEM_CLASS}>
          <Link to={SPACES_PATH}>All spaces</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

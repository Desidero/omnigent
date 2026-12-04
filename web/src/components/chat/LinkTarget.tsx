import { useContext } from "react";
import {
  AppWindowIcon,
  CircleDotIcon,
  GitPullRequestIcon,
  GlobeIcon,
  HashIcon,
  MessageSquareIcon,
  type LucideIcon,
} from "lucide-react";
import {
  LinkTargetResolverContext,
  linkTargetTag,
  linkTargetText,
  type LinkTarget,
  type LinkTargetKind,
} from "@/lib/linkTargets";
import { parseHttpUrl } from "@/lib/openLinkInApp";
import { shortLinkName } from "@/lib/sessionLinks";
import { cn } from "@/lib/utils";

const ICONS: Record<LinkTargetKind, LucideIcon> = {
  request: GitPullRequestIcon,
  issue: CircleDotIcon,
  session: MessageSquareIcon,
  rule: HashIcon,
  artifact: AppWindowIcon,
  web: GlobeIcon,
};

/** The resolver of the transcript this renders in, or one that knows no rules. */
export function useLinkTarget(href: string | null | undefined): LinkTarget | null {
  const resolve = useContext(LinkTargetResolverContext);
  return href ? resolve(href) : null;
}

/** The icon of a link's kind, sized to the text around it. */
export function LinkTargetIcon({ target, className }: { target: LinkTarget; className?: string }) {
  const Icon = ICONS[target.kind];
  return (
    <Icon
      aria-hidden="true"
      data-link-kind={target.kind}
      className={cn("inline-block size-[1em] shrink-0 align-[-0.125em]", className)}
    />
  );
}

/** A link's hover text: who serves it and where it goes. */
export function linkTargetTitle(target: LinkTarget): string {
  return target.kind === "web" ? target.href : `${target.provider} · ${target.href}`;
}

/**
 * A link target as a small badge, the look a link has in chips and lists: its
 * icon and what it is (`PR #84`, `BST-2135`; an artifact or another page
 * shows `title` when there is one).
 */
export function LinkTargetBadge({
  target,
  title,
  className,
}: {
  target: LinkTarget;
  title?: string | null;
  className?: string;
}) {
  return (
    <span
      data-testid="link-target"
      className={cn("inline-flex min-w-0 items-center gap-1 align-baseline", className)}
    >
      <LinkTargetIcon target={target} />
      <span className="truncate">{linkTargetText(target, title)}</span>
    </span>
  );
}

/**
 * A titled link as a row or list entry shows it: the kind's icon, the title,
 * then the short tag (`PR #84`, `BST-2135`, `Artifact`, or another page's
 * host) unless the title already says it. Without a title, or with only the
 * short form of its URL as one, the link is named as a chip would name it.
 */
export function TitledLinkTarget({
  target,
  title,
  className,
}: {
  target: LinkTarget;
  title?: string | null;
  className?: string;
}) {
  const url = parseHttpUrl(target.href);
  const trimmed = title?.trim() ?? "";
  const named = trimmed && (!url || trimmed !== shortLinkName(url)) ? trimmed : null;
  const tag = linkTargetTag(target);
  const showTag = named !== null && !named.toLowerCase().includes(tag.toLowerCase());
  return (
    <span
      data-testid="titled-link-target"
      className={cn("flex min-w-0 items-center gap-2", className)}
    >
      <LinkTargetIcon target={target} className="text-muted-foreground" />
      <span className="truncate">{named ?? linkTargetText(target)}</span>
      {/* The space is for the accessible name; on screen the gap spaces them. */}
      {showTag && " "}
      {showTag && (
        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{tag}</span>
      )}
    </span>
  );
}

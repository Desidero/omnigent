import { CircleCheckIcon } from "lucide-react";
import { useItemCommentState } from "@/lib/itemCommentDrafts";
import { setItemCommentsClose, useClosableItemLabels } from "@/lib/openItemAnswers";
import { cn } from "@/lib/utils";

/**
 * "Comment and close" beside an item card's Reply: whether sending the item's
 * pending replies also closes it. Offered on a stored item that is not
 * closed, once it has a reply to send.
 */
export function ItemReplyCloseToggle({ sessionId, label }: { sessionId: string; label: string }) {
  const closable = useClosableItemLabels(sessionId).has(label);
  const { drafts } = useItemCommentState(sessionId);
  const unsent = drafts.filter((draft) => draft.label === label && !draft.submissionId);
  if (!closable || unsent.length === 0) return null;
  const closes = unsent.some((draft) => draft.closes);
  return (
    <button
      type="button"
      aria-pressed={closes}
      aria-label="Comment and close"
      data-testid="item-reply-close-toggle"
      title={
        closes
          ? `Sending closes ${label} with your reply; tap to only reply`
          : `Close ${label} with your reply when it is sent`
      }
      onClick={() => setItemCommentsClose(sessionId, label, !closes)}
      className={cn(
        "flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs max-md:min-h-9",
        closes
          ? "border-success/40 bg-success/15 font-medium text-success"
          : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      <CircleCheckIcon className="size-3.5" aria-hidden="true" />
      <span className="max-sm:hidden">Comment and close</span>
      <span className="sm:hidden">Close</span>
    </button>
  );
}

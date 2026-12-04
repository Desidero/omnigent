import { Fragment, type ReactNode } from "react";
import {
  NewRepliesDivider,
  newReplyAuthorClass,
  threadReplyClass,
} from "@/components/chat/OpenItemsUnread";
import { ItemLabelMessageContext } from "@/lib/itemLabels";
import { unreadAgentReplies } from "@/lib/openItemReads";
import type { OpenItemReply, StoredOpenItem } from "@/lib/openItems";
import { relativeTime } from "@/lib/relativeTime";

function ago(epochSeconds: number): string {
  const age = relativeTime(epochSeconds * 1000);
  return age === "now" ? "just now" : `${age} ago`;
}

function replyAuthor(reply: OpenItemReply): string {
  return reply.author === "agent" ? "Agent" : (reply.by ?? "You");
}

/**
 * A stored item's thread as the store holds it: each comment and reply once,
 * in order, then how it was closed. The resolution is left out when it only
 * repeats the last reply. `messageId` resolves labels inside the text, which
 * `markdown` renders (the chat's renderer, passed in by its callers). The
 * agent's replies after `newSince` (when the person last saw the thread) are
 * highlighted as new.
 */
export function StoredItemThread({
  item,
  messageId,
  markdown,
  newSince,
}: {
  item: StoredOpenItem;
  messageId: string | null;
  markdown: (text: string) => ReactNode;
  newSince?: number;
}) {
  const last = item.replies.at(-1)?.text.trim();
  const newReplies = unreadAgentReplies(item, newSince);
  const fresh = new Set(newReplies);
  const resolution = item.resolution?.trim();
  return (
    <ItemLabelMessageContext.Provider value={messageId}>
      {item.replies.length > 0 && (
        <section aria-label="Thread" className="flex flex-col gap-1.5">
          {item.replies.map((reply) => {
            const isNew = fresh.has(reply);
            return (
              <Fragment key={`${reply.at}:${reply.author}:${reply.text.slice(0, 40)}`}>
                {reply === newReplies[0] && <NewRepliesDivider />}
                <div
                  data-testid="open-item-reply"
                  data-author={reply.author}
                  data-new={isNew || undefined}
                  className={threadReplyClass(isNew)}
                >
                  <div className="text-xs text-muted-foreground">
                    <span className={newReplyAuthorClass(isNew)}>{replyAuthor(reply)}</span>
                    {` · ${ago(reply.at)}`}
                  </div>
                  {markdown(reply.text)}
                </div>
              </Fragment>
            );
          })}
        </section>
      )}
      {item.status === "closed" && (
        <div data-testid="open-item-resolution" className="border-l-2 border-border pl-2">
          <div className="text-xs text-muted-foreground">
            {`Closed by ${item.closed_by === "user" ? "a person" : "the agent"}`}
            {item.closed_at !== null && ` · ${ago(item.closed_at)}`}
          </div>
          {resolution && resolution !== last && <p className="whitespace-pre-wrap">{resolution}</p>}
        </div>
      )}
    </ItemLabelMessageContext.Provider>
  );
}

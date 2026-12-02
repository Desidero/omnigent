// Replying to a labelled item from its card, like a comment thread in a
// document: what is typed is saved as the item's comment draft as it is
// typed, shows in the thread as a pending reply, and goes with the next
// message the composer sends.

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { PaperclipIcon } from "lucide-react";
import { deleteItemCommentDraftWithUndo } from "@/components/chat/itemCommentActions";
import { Button } from "@/components/ui/button";
import {
  newItemCommentDraftId,
  removeItemCommentDraft,
  requestItemComment,
  saveItemCommentDraft,
  useItemCommentState,
  type ItemCommentDraft,
} from "@/lib/itemCommentDrafts";
import { cn } from "@/lib/utils";

const META_CLASS = "flex items-center justify-between gap-3 text-xs text-muted-foreground";
const ACTION_CLASS = "shrink-0 text-link hover:underline max-md:min-h-9";

/** Moves `field` into view now and whenever the visible viewport changes (a phone keyboard). */
function useKeepInViewWhileFocused(field: HTMLElement | null, focused: boolean): void {
  useEffect(() => {
    if (!focused || field === null) return;
    const reveal = () => field.scrollIntoView?.({ block: "nearest" });
    const frame = requestAnimationFrame(reveal);
    const viewport = typeof window === "undefined" ? null : window.visualViewport;
    viewport?.addEventListener("resize", reveal);
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", reveal);
    };
  }, [field, focused]);
}

function PendingReply({
  draft,
  editable,
  onEdit,
  onDelete,
}: {
  draft: ItemCommentDraft;
  editable: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const sending = draft.submissionId !== undefined;
  return (
    <div
      role="listitem"
      data-testid="item-comment-draft"
      className="flex flex-col gap-0.5 border-l-2 border-warning pl-2"
    >
      <div className={META_CLASS}>
        <span>{sending ? "You · sending" : "You · pending, sent with your next message"}</span>
        {!sending && (
          <span className="flex shrink-0 items-center gap-3">
            {editable && (
              <button type="button" className={ACTION_CLASS} onClick={onEdit}>
                Edit
              </button>
            )}
            <button type="button" className={ACTION_CLASS} onClick={onDelete}>
              Delete
            </button>
          </span>
        )}
      </div>
      {draft.text.trim() !== "" && (
        <p className="line-clamp-3 text-sm whitespace-pre-wrap">{draft.text}</p>
      )}
      {draft.files.length > 0 && (
        <span className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
          {draft.files.map((file) => (
            <span key={file.id} className="inline-flex max-w-full items-center gap-1">
              <PaperclipIcon className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{file.name}</span>
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

export interface ItemReplyBoxHandle {
  focus: (options?: FocusOptions) => void;
}

interface ItemReplyBoxProps {
  sessionId: string;
  label: string;
  /** The item's title, kept on the draft for when the item isn't loaded at send. */
  title: string;
  /** Whether a composer takes comments here; without one the drafts show read only. */
  canReply: boolean;
  /** Called as the composer takes over a comment (to attach files), e.g. to close the card. */
  onOpenInComposer?: () => void;
  /** Called after Reply (or Mod+Enter) keeps the reply, e.g. to close the card. */
  onDone?: () => void;
  /** Controls shown beside Reply, e.g. "Comment and close". */
  actions?: ReactNode;
  className?: string;
}

/**
 * An item's pending replies (this browser's comment drafts on it) and a box
 * to write one. Typing saves the draft as it goes, so closing the card keeps
 * it; Reply (or Mod+Enter) finishes it, leaving it pending in the list, then
 * calls `onDone`. The box takes focus only when asked, and stays in view
 * above a phone keyboard.
 */
export const ItemReplyBox = forwardRef<ItemReplyBoxHandle, ItemReplyBoxProps>(function ItemReplyBox(
  { sessionId, label, title, canReply, onOpenInComposer, onDone, actions, className },
  ref,
) {
  const { drafts } = useItemCommentState(sessionId);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [field, setField] = useState<HTMLTextAreaElement | null>(null);
  const [focused, setFocused] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  useImperativeHandle(
    ref,
    () => ({ focus: (options?: FocusOptions) => fieldRef.current?.focus(options) }),
    [],
  );
  useKeepInViewWhileFocused(field, focused);

  const itemDrafts = drafts.filter((draft) => draft.label === label);
  const editing = draftId === null ? undefined : itemDrafts.find((d) => d.id === draftId);
  // The draft went out, or was deleted elsewhere: the box starts a new one.
  const editingGone = draftId !== null && (editing === undefined || editing.submissionId);
  useEffect(() => {
    if (!editingGone) return;
    setDraftId(null);
    setText("");
  }, [editingGone]);

  const write = (next: string) => {
    setText(next);
    if (next.trim() === "" && (editing?.files.length ?? 0) === 0) {
      if (draftId !== null) removeItemCommentDraft(sessionId, draftId);
      setDraftId(null);
      return;
    }
    const id = editing?.id ?? newItemCommentDraftId();
    saveItemCommentDraft(sessionId, {
      // A new reply follows the item's "Comment and close" choice.
      ...(editing ?? {
        label,
        title,
        files: [],
        createdAt: Date.now(),
        ...(itemDrafts.some((d) => !d.submissionId && d.closes) ? { closes: true } : {}),
      }),
      id,
      text: next,
    });
    setDraftId(id);
  };
  const finish = () => {
    setDraftId(null);
    setText("");
    onDone?.();
  };
  const edit = (draft: ItemCommentDraft) => {
    setDraftId(draft.id);
    setText(draft.text);
    fieldRef.current?.focus();
  };

  const pending = itemDrafts.filter((draft) => draft.id !== draftId);
  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid="item-reply-box">
      {pending.length > 0 && (
        <div
          role="list"
          aria-label={`Pending replies on ${label}`}
          className="flex flex-col gap-1.5"
        >
          {pending.map((draft) => (
            <PendingReply
              key={draft.id}
              draft={draft}
              editable={canReply}
              onEdit={() => edit(draft)}
              onDelete={() => deleteItemCommentDraftWithUndo(sessionId, draft.id)}
            />
          ))}
        </div>
      )}
      {canReply && (
        <div className="flex flex-col gap-1.5">
          <textarea
            ref={(node) => {
              fieldRef.current = node;
              setField(node);
            }}
            value={text}
            rows={2}
            aria-label={`Reply to ${label}`}
            placeholder={`Reply to ${label}…`}
            enterKeyHint="enter"
            className="field-sizing-content max-h-40 min-h-14 w-full resize-none rounded-md border border-input bg-transparent px-2 py-1.5 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 md:text-sm"
            onChange={(event) => write(event.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
              event.preventDefault();
              if (text.trim() !== "") finish();
            }}
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted-foreground">
              {draftId === null
                ? ""
                : onDone
                  ? "Saved as a draft · Reply saves and closes"
                  : "Saved as a draft · sent with your next message"}
            </span>
            {actions}
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="max-md:size-9"
              aria-label="Write in the composer, to attach files"
              title="Write in the composer, to attach files"
              onClick={() => {
                onOpenInComposer?.();
                requestItemComment(sessionId, {
                  label,
                  title,
                  ...(draftId !== null ? { draftId } : {}),
                });
              }}
            >
              <PaperclipIcon className="size-4" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-9"
              disabled={text.trim() === ""}
              title={
                onDone
                  ? "Save it with your drafts and close; it goes with your next message"
                  : "Keep it with your drafts; it goes with your next message"
              }
              onClick={finish}
            >
              Reply
            </Button>
          </div>
        </div>
      )}
    </div>
  );
});

"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { UIMessage } from "ai";
import { ArrowDownIcon, DownloadIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from "react";
import {
  type ConversationScroller,
  TranscriptFollow,
  TranscriptScrollContext,
  setActiveTranscriptFollow,
  useFollowSnapshot,
  useTranscriptScroll,
} from "@/components/chat/transcriptFollow";

export type ConversationProps = ComponentProps<"div"> & {
  /** Receives the scroll element and its follow controller once the element exists. */
  onScroller?: (scroller: ConversationScroller | null) => void;
};

/** Where ConversationContent hands its scroll and content elements to Conversation. */
const ConversationElementsContext = createContext<{
  setScrollEl: (el: HTMLDivElement | null) => void;
  setContentEl: (el: HTMLDivElement | null) => void;
} | null>(null);

/**
 * The transcript's frame: a log region that provides the scroll element and
 * its follow controller (`TranscriptScrollContext`) to everything inside it.
 */
export const Conversation = ({ className, children, onScroller, ...props }: ConversationProps) => {
  const [follow] = useState(() => new TranscriptFollow());
  const [el, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [content, setContentEl] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!el || !content) return;
    return follow.attach(el, content);
  }, [follow, el, content]);
  // Layout, so helpers outside React can detach before a sibling's effect scrolls.
  useLayoutEffect(() => setActiveTranscriptFollow(follow), [follow]);
  // Before paint: the virtualized transcript renders no rows until it has the scroll element.
  useLayoutEffect(() => {
    if (!onScroller) return;
    onScroller(el ? { el, follow } : null);
    return () => onScroller(null);
  }, [el, follow, onScroller]);
  const scroll = useMemo(() => ({ el, follow }), [el, follow]);
  const elements = useMemo(() => ({ setScrollEl, setContentEl }), []);
  return (
    <TranscriptScrollContext.Provider value={scroll}>
      <ConversationElementsContext.Provider value={elements}>
        <div className={cn("relative flex-1 overflow-y-hidden", className)} role="log" {...props}>
          {children}
        </div>
      </ConversationElementsContext.Provider>
    </TranscriptScrollContext.Provider>
  );
};

export type ConversationContentProps = ComponentProps<"div"> & {
  /** Class of the scroll element that wraps the content. */
  scrollClassName?: string;
};

export const ConversationContent = ({
  className,
  scrollClassName,
  ...props
}: ConversationContentProps) => {
  const elements = useContext(ConversationElementsContext);
  const setScrollEl = elements?.setScrollEl;
  const scrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      // An element left at overflow: visible would not scroll.
      if (node && getComputedStyle(node).overflow === "visible") node.style.overflow = "auto";
      setScrollEl?.(node);
    },
    [setScrollEl],
  );
  return (
    <div
      ref={scrollRef}
      className={scrollClassName}
      style={{ height: "100%", width: "100%", scrollbarGutter: "stable both-edges" }}
    >
      <div
        ref={elements?.setContentEl}
        className={cn("flex flex-col gap-8 px-6 py-4", className)}
        {...props}
      />
    </div>
  );
};

export type ConversationEmptyStateProps = ComponentProps<"div"> & {
  title?: string;
  description?: string;
  icon?: React.ReactNode;
};

export const ConversationEmptyState = ({
  className,
  title = "No messages yet",
  description = "Start a conversation to see messages here",
  icon,
  children,
  ...props
}: ConversationEmptyStateProps) => (
  <div
    className={cn(
      "flex size-full flex-col items-center justify-center gap-3 p-8 text-center",
      className,
    )}
    {...props}
  >
    {children ?? (
      <>
        {icon && <div className="text-muted-foreground">{icon}</div>}
        <div className="space-y-1.5">
          <h3 className="text-2xl font-medium tracking-[-0.02em]">{title}</h3>
          {description && <p className="text-muted-foreground text-ui">{description}</p>}
        </div>
      </>
    )}
  </div>
);

export type ConversationScrollButtonProps = ComponentProps<typeof Button>;

export const ConversationScrollButton = ({
  className,
  ...props
}: ConversationScrollButtonProps) => {
  const follow = useTranscriptScroll()?.follow;
  const { showJumpToLatest } = useFollowSnapshot(follow);

  return (
    showJumpToLatest && (
      <Button
        className={cn(
          "absolute bottom-4 left-[50%] translate-x-[-50%] rounded-full",
          // Keep the fill OPAQUE on hover. The outline variant's hover (bg-muted)
          // is a translucent black wash (--muted is #0000000f), so over the chat
          // content behind it the button reads as transparent on hover. Hover
          // feedback comes from a brightness filter instead, which stays opaque.
          "bg-background hover:bg-background hover:brightness-95",
          "dark:bg-background dark:hover:bg-background dark:hover:brightness-125",
          className,
        )}
        onClick={follow?.jumpToLatest}
        size="icon-sm"
        type="button"
        variant="outline"
        {...props}
      >
        <ArrowDownIcon className="size-4" />
      </Button>
    )
  );
};

const getMessageText = (message: UIMessage): string =>
  message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");

export type ConversationDownloadProps = Omit<ComponentProps<typeof Button>, "onClick"> & {
  messages: UIMessage[];
  filename?: string;
  formatMessage?: (message: UIMessage, index: number) => string;
};

const defaultFormatMessage = (message: UIMessage): string => {
  const roleLabel = message.role.charAt(0).toUpperCase() + message.role.slice(1);
  return `**${roleLabel}:** ${getMessageText(message)}`;
};

export const messagesToMarkdown = (
  messages: UIMessage[],
  formatMessage: (message: UIMessage, index: number) => string = defaultFormatMessage,
): string => messages.map((msg, i) => formatMessage(msg, i)).join("\n\n");

export const ConversationDownload = ({
  messages,
  filename = "conversation.md",
  formatMessage = defaultFormatMessage,
  className,
  children,
  ...props
}: ConversationDownloadProps) => {
  const handleDownload = useCallback(() => {
    const markdown = messagesToMarkdown(messages, formatMessage);
    const blob = new Blob([markdown], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [messages, filename, formatMessage]);

  return (
    <Button
      className={cn(
        "absolute top-4 right-4 rounded-full dark:bg-background dark:hover:bg-muted",
        className,
      )}
      onClick={handleDownload}
      size="icon"
      type="button"
      variant="outline"
      {...props}
    >
      {children ?? <DownloadIcon className="size-4" />}
    </Button>
  );
};

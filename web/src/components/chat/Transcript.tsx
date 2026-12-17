import { FactoryTicketLinksProvider } from "@/components/blocks/FactoryTicketLink";
import {
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ComponentProps } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  type VirtualItem,
  type Virtualizer,
  elementScroll,
  measureElement,
  useVirtualizer,
} from "@tanstack/react-virtual";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { ElicitationCard } from "@/components/blocks/ApprovalCard";
import { useScrollDiagnostics } from "@/components/chat/scrollDiagnostics/useScrollDiagnostics";
import {
  type ScrollDiagnosticsRecorder,
  describeListForDiagnostics,
} from "@/components/chat/scrollDiagnostics/recorder";
import { TaskMarkersProvider } from "@/components/blocks/TaskActivityMessage";
import { readTaskActivity, taskMarkerId } from "@/lib/taskActivity";
import { cn } from "@/lib/utils";
import { getCurrentAuthorId } from "@/lib/identity";
import { noteReaderAwayFromEnd } from "@/lib/readerPlace";
import { hasCommandModifier } from "@/lib/hotkeys";
import { isSystemUserContent, parseSystemMessage } from "@/lib/systemMessage";
import { isTerminalCommandInput, isTextBlock, orderedTranscriptItemIds } from "@/lib/blocks";
import {
  type Bubble,
  type BubbleCache,
  buildBubbles,
  createBubbleCache,
  liveCandidateAssistantIndex,
} from "@/lib/renderItems";
import { launchNoteBubble, sendableQueuedHead, useChatStore } from "@/store/chatStore";
import { hasCommittedUserMessage, shownLaunchNote, useLaunchNoteFor } from "@/store/launchNotes";
import {
  type InnerAnchor,
  captureInnerAnchor,
  changedAboveReader,
} from "@/components/chat/transcriptInRowAnchor";
import { TRANSCRIPT_SCROLLBAR_DRAG_EVENT, TranscriptScrollbar } from "@/pages/TranscriptScrollbar";
import { TurnRail, type Turn } from "@/pages/TurnRail";
import { FloatingBannerStack, StreamBudgetBanner } from "@/components/StreamBudgetBanner";
import { useSessionTasks } from "@/hooks/useSessionTasks";
import { FactorySessionIdentity } from "@/projectHome/FactorySessionIdentity";
import {
  FactoryCardPinsProvider,
  PinnedFactoryCards,
  useFactoryCardPins,
} from "@/components/blocks/FactoryCardPins";
import { showsUncommittedBelowReply } from "@/lib/factoryCardPins";
import { useStoredOpenItems } from "@/hooks/useStoredOpenItems";
import { NO_ITEM_LABELS, useOpenItemsOff } from "@/hooks/useOpenItemsOff";
import { mergeStoredOpenItems, withStoredLinks } from "@/lib/openItems";
import { useSearchParams } from "@/lib/routing";
import { MESSAGE_QUERY_PARAM } from "@/lib/messageDeepLink";
import { onFindOpened } from "@/lib/nativeBridge";
import {
  ItemLabelIndexContext,
  ItemLabelSessionContext,
  type ItemLabelIndex,
} from "@/lib/itemLabels";
import { publishItemLabelIndex } from "@/lib/itemCommentDrafts";
import { useMessageDeepLink } from "@/hooks/useMessageDeepLink";
import { useMessageNavHotkeys } from "@/hooks/useMessageNavHotkeys";
import { useUserMessageNav } from "@/hooks/useUserMessageNav";
import { useQuickPickPaletteEnabled } from "@/shell/screenCommands/useQuickPickPaletteCommands";
import { SessionItemsButton } from "@/components/chat/SessionItemsButton";
import { useSessionItemsHeaderHost } from "@/shell/SessionItemsHeaderSlot";
import { ChatTasksPreview, hasTaskPreview } from "@/shell/ChatTasksPreview";
import { setChatPaneTasksShown, useChatPaneTasksHost } from "@/shell/chatPaneToolbarHost";
import { OpenItemsPanel } from "@/components/chat/OpenItemsPanel";
import { LinkRulesScope } from "@/components/chat/LinkRulesScope";
import {
  RunnerStartingIndicator,
  McpStartupIndicator,
  SandboxActionBanner,
} from "@/pages/ChatIndicators";
import { CHAT_COLUMN_WIDTH } from "@/pages/chatLayout";
import {
  BubbleView,
  buildBubbleItemLabelIndex,
  collectBubbleSessionLinks,
  HistoryAutoLoader,
  HistoryLoadingIndicator,
  JumpToTopButton,
  LatestTurnSpacer,
  WorkingIndicatorRow,
  bubbleKey,
  collectPendingElicitations,
  computeIsWorking,
  extractUserText,
  isSystemBubble,
  reorderCommittedRequestElicitations,
  shouldShowWorkingIndicator,
  stripGatedSubagentRoutingChips,
  stripPendingElicitations,
  userMessageOrigin,
  buildRateLimitedBubbles,
  withUncommittedUserBubbles,
} from "@/components/chat/chatBubbleParts";
import { TranscriptPaletteCommands } from "@/components/chat/TranscriptPaletteCommands";
import {
  type ConversationScroller,
  gateOpen,
  useTranscriptScroll,
} from "@/components/chat/transcriptFollow";
import { usePeerSessionMessageDisplay } from "@/lib/peerSessionMessagePreferences";
import { SCROLL_RESTORE_BUDGET_MS } from "@/shell/useScrollRestore";
import { ExpansionMemoryProvider } from "@/hooks/expansionMemory";

export interface TranscriptProps {
  /** Ref callback for the conversation wrapper element (SelectionPopup scope +
   *  JumpToTopButton hover ancestor). Owned by the parent, forwarded here. */
  setConversationEl: (el: HTMLDivElement | null) => void;
  /** Wrapper element the JumpToTopButton attaches its hover listeners to. */
  containerEl: HTMLElement | null;
  /** The scroll container and its follow controller, lifted by Conversation. */
  scroller: ConversationScroller | null;
  setScroller: (s: ConversationScroller | null) => void;
  hasMoreHistory: boolean;
  loadingMoreHistory: boolean;
  isMobileViewport: boolean;
  /** Display-only "Working…" gate (edge-driven, from the parent). */
  showsWorking: boolean;
  agentsError: unknown;
  canGreetOwner?: boolean;
  /** True while a managed-sandbox launch is in flight (cold-launch spinner). */
  sandboxLaunching: boolean;
  /** Pub/sub ref for the LatestTurnSpacer's synchronous re-measure handle. */
  spacerMeasureRef: React.RefObject<(() => void) | null>;
  /** Hides approval verdict actions on pending elicitations (read-only sessions). */
  readOnly?: boolean;
}

function isHiddenSubagentWakeBubble(bubble: Bubble): boolean {
  if (bubble.kind !== "user") return false;
  const first = bubble.content[0];
  if (!first || !isTextBlock(first) || !first.text.startsWith("[System: sub-agent ")) return false;
  if (!bubble.content.every(isTextBlock)) return false;
  const parsed = parseSystemMessage(extractUserText(bubble.content));
  return parsed?.kind === "subagent_wake" && parsed.body === "";
}

/** Whether *bubble* holds the task marker *markerId*, as a notice of its own or beside its work. */
function bubbleHasMarker(bubble: Bubble, markerId: string): boolean {
  const matches = (data: Record<string, unknown>) => {
    const activity = readTaskActivity(data);
    return activity !== null && taskMarkerId(activity) === markerId;
  };
  if (bubble.kind === "subagent_activity") return matches(bubble.data);
  if (bubble.kind !== "assistant") return false;
  return bubble.items.some((item) => item.kind === "subagent_activity" && matches(item.data));
}

function isSessionMessageBubble(bubble: Bubble): boolean {
  return bubble.kind === "user" && userMessageOrigin(bubble.content) !== null;
}

function isUserTurnBubble(
  bubble: Bubble,
  hideSessionMessages: boolean,
): bubble is Extract<Bubble, { kind: "user" }> {
  return (
    bubble.kind === "user" &&
    !isSystemBubble(bubble) &&
    !(hideSessionMessages && isSessionMessageBubble(bubble))
  );
}

function* transcriptTurnChunks(
  bubbles: readonly Bubble[],
  previous: readonly Turn[],
  hideSessionMessages: boolean,
  timeExpired: () => boolean,
): Generator<void, readonly Turn[]> {
  let out: Turn[] | null = null;
  let turnIndex = 0;
  let user: Extract<Bubble, { kind: "user" }> | null = null;
  let preview = "";
  const finishTurn = () => {
    if (!user) return;
    const userText = extractUserText(user.content);
    const responsePreview = preview.slice(0, 240);
    const previousTurn = previous[turnIndex];
    if (
      previousTurn?.itemId === user.itemId &&
      previousTurn.userText === userText &&
      previousTurn.responsePreview === responsePreview
    ) {
      out?.push(previousTurn);
    } else {
      out ??= previous.slice(0, turnIndex);
      out.push({ itemId: user.itemId, userText, responsePreview });
    }
    turnIndex++;
  };
  for (let index = 0; index < bubbles.length; index++) {
    // Yield even in a long run without user turns or assistant text.
    if (index > 0 && (index % 100 === 0 || (index % 16 === 0 && timeExpired()))) yield;
    const bubble = bubbles[index]!;
    if (isUserTurnBubble(bubble, hideSessionMessages)) {
      finishTurn();
      user = bubble;
      preview = "";
    } else if (user && !preview && bubble.kind === "assistant") {
      const textItem = bubble.items.find((item) => item.kind === "text" && item.text.trim());
      if (textItem && textItem.kind === "text") preview = textItem.text.trim();
    }
  }
  finishTurn();
  return out ?? (turnIndex === previous.length ? previous : previous.slice(0, turnIndex));
}

/** One rail tick per user turn, reusing records and the array when their previews match. */
export function buildTranscriptTurns(
  bubbles: readonly Bubble[],
  previous: readonly Turn[] = [],
  hideSessionMessages = false,
): readonly Turn[] {
  const chunks = transcriptTurnChunks(bubbles, previous, hideSessionMessages, () => false);
  for (;;) {
    const result = chunks.next();
    if (result.done) return result.value;
  }
}

/**
 * Keep model-facing sub-agent wake messages out of the visible row geometry.
 *
 * :param hideSessionMessages: Also drop messages other sessions sent, when the
 *     reader chose to hide them.
 */
export function visibleTranscriptBubbles(bubbles: Bubble[], hideSessionMessages = false): Bubble[] {
  let visible: Bubble[] | null = null;
  for (let index = 0; index < bubbles.length; index += 1) {
    const bubble = bubbles[index]!;
    if (
      isHiddenSubagentWakeBubble(bubble) ||
      (hideSessionMessages && isSessionMessageBubble(bubble))
    ) {
      visible ??= bubbles.slice(0, index);
    } else {
      visible?.push(bubble);
    }
  }
  return visible ?? bubbles;
}

export function isNativeFindShortcut(
  event: Pick<
    globalThis.KeyboardEvent,
    "altKey" | "ctrlKey" | "defaultPrevented" | "key" | "metaKey"
  >,
): boolean {
  return (
    !event.defaultPrevented &&
    !event.altKey &&
    event.key.toLowerCase() === "f" &&
    (event.metaKey || event.ctrlKey)
  );
}

/**
 * The scrolling transcript column: the ONLY subtree that subscribes to the
 * streaming-hot store fields (`blocks`, `activeResponse`, `pendingUserMessages`,
 * `interruptedResponseIds`, `sessionStatus`) and rebuilds the bubble list. It's
 * wrapped in `memo` and receives only edge-driven / stable props, so a streaming
 * frame re-renders this subtree alone — the composer, header, status bar, and
 * dialogs bail out via React's normal prop-equality check.
 */
function TranscriptImpl({
  setConversationEl,
  containerEl,
  scroller,
  setScroller,
  hasMoreHistory,
  loadingMoreHistory,
  isMobileViewport,
  showsWorking,
  agentsError,
  canGreetOwner,
  sandboxLaunching,
  spacerMeasureRef,
  readOnly = false,
}: TranscriptProps) {
  const blocks = useChatStore((s) => s.blocks);
  const loadedItemIds = useChatStore((s) => s.loadedItemIds);
  const pendingUserMessages = useChatStore((s) => s.pendingUserMessages);
  const failedUploads = useChatStore((s) => s.failedUploads);
  const failedInputs = useChatStore((s) => s.failedInputs);
  const queuedMessages = useChatStore((s) => s.queuedMessages);
  const steerMessage = useChatStore((s) => s.steerMessage);
  const dequeueMessage = useChatStore((s) => s.dequeueMessage);
  const activeResponse = useChatStore((s) => s.activeResponse);
  const interruptedResponseIds = useChatStore((s) => s.interruptedResponseIds);
  const sessionStatus = useChatStore((s) => s.sessionStatus);
  const sandboxFailed = useChatStore((s) => s.sandboxStatus?.stage === "failed");
  const subagentRoutingOverride = useChatStore((s) => s.subagentRoutingOverride);
  const mcpStartupActive = useChatStore((s) => s.mcpStartup !== null);
  const conversationId = useChatStore((s) => s.conversationId);
  const loadingConversation = useChatStore((s) => s.loadingConversation);
  // A floating launch's note shows in the transcript until its message is in it or on the server.
  const launchNote = useLaunchNoteFor(conversationId);
  const noteShown = shownLaunchNote(launchNote, {
    hasCommitted: launchNote !== undefined && hasCommittedUserMessage(blocks),
    pendingCount: pendingUserMessages.length,
  });
  const noteBubble = useMemo(() => (noteShown ? launchNoteBubble(noteShown) : null), [noteShown]);
  const tasks = useSessionTasks(conversationId ?? undefined, true);
  const tasksToolbarHost = useChatPaneTasksHost(conversationId);
  // A strip showing the preview keeps room for it as its pane narrows.
  const tasksInStrip = !!tasksToolbarHost && hasTaskPreview(tasks);
  useLayoutEffect(() => {
    if (!conversationId || !tasksInStrip) return;
    setChatPaneTasksShown(conversationId, true);
    return () => setChatPaneTasksShown(conversationId, false);
  }, [conversationId, tasksInStrip]);
  const hasTasks = hasTaskPreview(tasks);
  // Task markers link to the tasks in the Tasks tab now; keyed by their IDs so
  // the markers re-render only when that list changes.
  const taskIdsKey = tasks.progress.map((item) => item.step.id).join("\n");
  const taskMarkers = useMemo(
    () =>
      conversationId
        ? { conversationId, taskIds: new Set(taskIdsKey ? taskIdsKey.split("\n") : []) }
        : null,
    [conversationId, taskIdsKey],
  );

  // Build bubbles once per blocks/activeResponse change. Per-surface reuse
  // cache so a streaming append rebuilds only the active bubble, reusing the
  // finalized prefix by reference. Pending user messages (POSTed but not yet
  // acked) render as trailing user bubbles so the input is visible immediately.
  // Undelivered startup messages replace their pending bubbles, where they
  // were sent.
  const bubbleCacheRef = useRef<BubbleCache>(createBubbleCache());
  const bubbles = useMemo<Bubble[]>(() => {
    const committed = stripGatedSubagentRoutingChips(
      reorderCommittedRequestElicitations(
        buildBubbles(
          blocks,
          activeResponse,
          bubbleCacheRef.current,
          interruptedResponseIds,
          computeIsWorking(sessionStatus),
        ),
      ),
      subagentRoutingOverride,
    );
    const author = getCurrentAuthorId();
    return [
      ...withUncommittedUserBubbles(
        committed,
        noteBubble ? [noteBubble] : pendingUserMessages,
        failedInputs,
        author,
        failedUploads,
        failedInputs.length > 0 ? orderedTranscriptItemIds(loadedItemIds, blocks) : [],
      ),
      // Sends a rate limit refused wait to go again where they were sent, after the rest.
      ...buildRateLimitedBubbles(
        queuedMessages.filter((m) => m.conversationId === conversationId),
        author,
        { retry: steerMessage, remove: dequeueMessage },
      ),
    ];
  }, [
    blocks,
    loadedItemIds,
    activeResponse,
    interruptedResponseIds,
    pendingUserMessages,
    noteBubble,
    failedUploads,
    failedInputs,
    queuedMessages,
    conversationId,
    steerMessage,
    dequeueMessage,
    subagentRoutingOverride,
    sessionStatus,
  ]);

  const pendingElicitations = useMemo(() => collectPendingElicitations(bubbles), [bubbles]);
  // A message still sending, failed or queued shows below the newest reply, so nothing pins under it.
  const showsUncommitted = useMemo(() => showsUncommittedBelowReply(bubbles), [bubbles]);
  const factoryPins = useFactoryCardPins(blocks, showsUncommitted ? null : conversationId);
  const hideSessionMessages = usePeerSessionMessageDisplay() === "hide";
  const streamBubbles = useMemo(
    () =>
      visibleTranscriptBubbles(
        pendingElicitations.length === 0 ? bubbles : stripPendingElicitations(bubbles),
        hideSessionMessages,
      ),
    [bubbles, pendingElicitations.length, hideSessionMessages],
  );
  const committedUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const block of blocks) {
      if (
        ((block.type === "user_message" && !isSystemUserContent(block.content)) ||
          isTerminalCommandInput(block)) &&
        block.ctx.itemId !== null
      ) {
        ids.add(block.ctx.itemId);
      }
    }
    return ids;
  }, [blocks]);
  // Keep every bubble-derived surface on one coherent model so the
  // rail/spacer/indicators always describe the rows being rendered.
  const display = useMemo(
    () => ({
      conversationId,
      bubbles,
      streamBubbles,
      pendingElicitations,
      blockCount: blocks.length,
      committedUserIds,
      hasCommittedAnchor:
        committedUserIds.size > 0 || blocks.some((block) => block.type !== "user_message"),
      hasTasks,
      mcpStartupActive,
      hasMoreHistory,
      loadingMoreHistory,
      showsWorking,
    }),
    [
      conversationId,
      bubbles,
      streamBubbles,
      pendingElicitations,
      blocks,
      committedUserIds,
      hasTasks,
      mcpStartupActive,
      hasMoreHistory,
      loadingMoreHistory,
      showsWorking,
    ],
  );
  const [nativeFindConversationId, setNativeFindConversationId] = useState<string | null>(null);
  useEffect(() => setNativeFindConversationId(null), [conversationId]);
  useEffect(() => {
    const handleFind = (event: globalThis.KeyboardEvent) => {
      if (!display.conversationId || !isNativeFindShortcut(event)) return;
      // Native find runs after keydown dispatch. Commit every row before the
      // browser scans the DOM so off-screen messages participate.
      flushSync(() => setNativeFindConversationId(display.conversationId));
    };
    window.addEventListener("keydown", handleFind);
    // The desktop Edit > Find… menu opens its find bar without a keydown.
    const unsubscribeFindOpened = onFindOpened(() => {
      if (display.conversationId) setNativeFindConversationId(display.conversationId);
    });
    return () => {
      window.removeEventListener("keydown", handleFind);
      unsubscribeFindOpened();
    };
  }, [display.conversationId]);
  const disableVirtualization = nativeFindConversationId === display.conversationId;
  const [searchParams] = useSearchParams();
  const messageId = searchParams.get(MESSAGE_QUERY_PARAM);

  // Virtualizer-derived geometry (scroll handle, active turn, range nonce),
  // published by VirtualBubbleList. The rail reads the active turn and the
  // spacer the range nonce, all from the virtualizer's model rather than the
  // windowed DOM. `scrollToItem` is held in a ref so `ensureItemVisible` keeps a
  // stable identity; the reactive fields are lifted to state.
  const scrollToItemRef = useRef<((itemId: string) => boolean) | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [spacerMeasureNonce, setSpacerMeasureNonce] = useState(0);
  const onGeometryChange = useCallback((geometry: TranscriptGeometry) => {
    scrollToItemRef.current = geometry.scrollToItem;
    setActiveTurnId(geometry.activeTurnId);
    setSpacerMeasureNonce(geometry.rangeNonce);
  }, []);
  const ensureItemVisible = useCallback(
    (itemId: string) => scrollToItemRef.current?.(itemId) ?? false,
    [],
  );

  // Single nav instance shared by hotkey + buttons. System-message bubbles are
  // excluded — the hotkey is for navigating real user turns, not markers.
  // Hidden messages from other sessions aren't turns the reader can reach either.
  const userMessageIds = useMemo(
    () =>
      display.bubbles
        .filter((bubble) => isUserTurnBubble(bubble, hideSessionMessages))
        .map((bubble) => bubble.itemId),
    [display.bubbles, hideSessionMessages],
  );
  const nav = useUserMessageNav(userMessageIds, ensureItemVisible, scroller?.el);
  useMessageDeepLink(conversationId ?? null, {
    root: scroller?.el,
    ensureMessageVisible: ensureItemVisible,
    ready: display.conversationId === conversationId && !!scroller?.el && !!scrollToItemRef.current,
    rangeNonce: spacerMeasureNonce,
  });

  const lastAssistantIndex = useMemo(
    () => liveCandidateAssistantIndex(display.streamBubbles),
    [display.streamBubbles],
  );

  // Message steps: the registry's chords with quick_pick_palette, which leave Ctrl+Alt+Shift+↑/↓
  // to session steps off macOS; otherwise any Cmd+Alt+↑/↓ (Ctrl+Alt on Windows and Linux).
  const registryMessageSteps = useQuickPickPaletteEnabled();
  useMessageNavHotkeys(nav, registryMessageSteps);
  useEffect(() => {
    if (registryMessageSteps) return;
    const handler = (e: globalThis.KeyboardEvent) => {
      if (!hasCommandModifier(e) || !e.altKey) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (e.key === "ArrowUp") nav.goPrev();
      else nav.goNext();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [nav, registryMessageSteps]);

  // With a session header, open items live behind its button instead of a pinned bar.
  const itemsHeaderHost = useSessionItemsHeaderHost(display.conversationId);
  const showWorkingIndicator =
    !sandboxFailed && shouldShowWorkingIndicator(display.showsWorking, display.bubbles);
  // With open items off on the server, no label renders as a chip and no items UI shows.
  const openItemsOff = useOpenItemsOff();
  const itemLabelIndex = useMemo(
    () => (openItemsOff ? NO_ITEM_LABELS : buildBubbleItemLabelIndex(display.bubbles)),
    [openItemsOff, display.bubbles],
  );
  // The composer renders apart from the transcript; it orders and titles
  // comment drafts from the index published here.
  useEffect(() => {
    if (display.conversationId) publishItemLabelIndex(display.conversationId, itemLabelIndex);
  }, [display.conversationId, itemLabelIndex]);
  const hasOpenItems = itemLabelIndex.enabled && itemLabelIndex.items.size > 0;
  const hasPinnedBanner = display.hasTasks || (hasOpenItems && !itemsHeaderHost);
  const empty = display.bubbles.length === 0 && !showWorkingIndicator && !display.mcpStartupActive;
  const emptyState =
    empty && !sandboxLaunching && !sandboxFailed ? (
      <ConversationEmptyState>
        <div className="space-y-1.5">
          <h3 className="text-2xl font-medium tracking-[-0.02em]">What should we work on?</h3>
          <p className="text-muted-foreground text-ui">
            {agentsError
              ? `Failed to load agents: ${agentsError instanceof Error ? agentsError.message : String(agentsError)}`
              : "Send a message to get started."}
          </p>
        </div>
      </ConversationEmptyState>
    ) : null;
  // The identity leads the list; with no rows it wraps the empty state, which
  // a Lead's greeting can take over.
  const withSessionIdentity = (content: ReactNode) =>
    !hasMoreHistory && !loadingConversation && conversationId ? (
      <FactorySessionIdentity sessionId={conversationId} canGreetOwner={canGreetOwner}>
        {content}
      </FactorySessionIdentity>
    ) : (
      content
    );
  return (
    <TaskMarkersProvider value={taskMarkers}>
      <ItemLabelScope
        index={itemLabelIndex}
        bubbles={display.bubbles}
        sessionId={display.conversationId ?? null}
      >
        {/* Task preview pinned above the thread, or in the chat card's own toolbar row when it
      has one. Sibling of the viewport (not an overlay) so it shrinks the scroll area rather than
      covering messages. Self-hides with no tasks. */}
        {conversationId &&
          (tasksToolbarHost ? (
            createPortal(
              <ChatTasksPreview conversationId={conversationId} tasks={tasks} inToolbar />,
              tasksToolbarHost,
            )
          ) : (
            <ChatTasksPreview
              conversationId={conversationId}
              tasks={tasks}
              className="mt-14 md:mt-12"
            />
          ))}
        {openItemsOff ? null : itemsHeaderHost ? (
          <TranscriptSessionItems
            host={itemsHeaderHost}
            bubbles={display.bubbles}
            index={itemLabelIndex}
          />
        ) : (
          // The first pinned row clears the header; chat-tasks-preview adds the
          // native shells' safe-area shift (index.css).
          <OpenItemsPanel
            className={
              display.hasTasks && !tasksToolbarHost
                ? undefined
                : "chat-tasks-preview mt-14 md:mt-12"
            }
          />
        )}
        {/* Wrapper div gives us a ref to scope the SelectionPopup to the
      conversation area without requiring Conversation to forward refs. */}
        <div
          ref={setConversationEl}
          className="session-chat-transcript @container/chat relative flex min-h-0 flex-1 overflow-hidden"
        >
          <Conversation
            onScroller={setScroller}
            className={cn(
              !isMobileViewport &&
                (hasPinnedBanner ? "chat-scroll-composer-fade" : "chat-scroll-fade"),
              "flex-1",
            )}
          >
            <ConversationContent
              scrollClassName="transcript-hide-native-scrollbar"
              className={cn(
                "chat-conversation-content mx-auto w-full gap-4 px-4 pb-6 md:px-[clamp(0px,calc((var(--chat-column-width)+3.5rem-100cqi)*0.5),1.75rem)]",
                hasPinnedBanner ? "pt-4" : "pt-20",
                // In a chat pane, the panes view and the pane's strip already clear the header.
                "in-data-chat-pane-body-host:pt-4",
                CHAT_COLUMN_WIDTH,
              )}
            >
              <HistoryAutoLoader
                scrollElement={scroller?.el ?? null}
                rowCount={display.streamBubbles.length}
              />
              {empty ? (
                sandboxLaunching || sandboxFailed ? (
                  <>
                    {withSessionIdentity(null)}
                    <RunnerStartingIndicator variant="hero" />
                  </>
                ) : (
                  withSessionIdentity(emptyState)
                )
              ) : (
                <>
                  <FactoryTicketLinksProvider sessionId={display.conversationId}>
                    <FactoryCardPinsProvider pins={factoryPins}>
                      <VirtualBubbleList
                        header={
                          <>
                            {withSessionIdentity(null)}
                            {/* Older pages prepend here. The slot stays while older history
                        remains, so loading a page never moves the rows below it. */}
                            {(display.hasMoreHistory || display.loadingMoreHistory) && (
                              <HistoryLoadingIndicator loading={display.loadingMoreHistory} />
                            )}
                          </>
                        }
                        bubbles={display.streamBubbles}
                        scrollEl={scroller?.el ?? null}
                        lastAssistantIndex={lastAssistantIndex}
                        showsWorking={display.showsWorking}
                        sessionIdle={sessionStatus === "idle"}
                        conversationId={display.conversationId}
                        hasTasks={display.hasTasks}
                        loadingMoreHistory={display.loadingMoreHistory}
                        disableVirtualization={disableVirtualization}
                        recoveryDisabled={readOnly}
                        messageId={messageId}
                        onGeometryChange={onGeometryChange}
                      />
                      {/* The newest reply's waiting mandate proposal and team, pinned at its end. */}
                      <PinnedFactoryCards pins={factoryPins} />
                    </FactoryCardPinsProvider>
                  </FactoryTicketLinksProvider>
                  {/* Pending elicitation cards, floated to the bottom of the chat
                so an outstanding question stays in view. Newest renders last,
                nearest the composer. Above the Working… indicator. */}
                  {display.pendingElicitations.map((item) => (
                    <Message
                      key={item.elicitationId}
                      from="assistant"
                      className="max-w-full"
                      data-testid="bottom-elicitation"
                      data-message-id={item.elicitationId}
                    >
                      <MessageContent className="w-full">
                        {/* Pending cards render ONLY here (stripPendingElicitations
                          lifts them out of the inline stream), so gating this one
                          callsite covers every actionable approval. */}
                        <ElicitationCard item={item} readOnly={readOnly} />
                      </MessageContent>
                    </Message>
                  ))}
                  {/* Working… shimmer, lit for the whole busy turn. */}
                  <WorkingIndicatorRow
                    key={display.conversationId ?? "landing"}
                    show={showWorkingIndicator}
                  />
                  {/* Managed-sandbox launch status; only when Working is absent. */}
                  {!showWorkingIndicator && <RunnerStartingIndicator variant="row" />}
                  {/* MCP-server startup band (codex-native); clears once the
                round settles (failures stay in host logs, not the chat). */}
                  <McpStartupIndicator />
                </>
              )}
              {/* Frames the initially loaded turn at the top of the viewport. */}
              <LatestTurnSpacer
                key={display.conversationId ?? "landing"}
                scrollElement={scroller?.el ?? null}
                conversationId={display.conversationId}
                blockCount={display.blockCount}
                committedUserIds={display.committedUserIds}
                anchorBubbles={display.streamBubbles}
                hasCommittedAnchor={display.hasCommittedAnchor}
                topGapPx={display.hasTasks ? 16 : undefined}
                measureRef={spacerMeasureRef}
                remeasureNonce={spacerMeasureNonce}
              />
            </ConversationContent>
            <TranscriptPaletteCommands
              conversationId={display.conversationId}
              bubbles={display.streamBubbles}
              messageNav={nav}
            />
            <ConversationScrollButton
              className={
                isMobileViewport
                  ? "bottom-[calc(var(--session-composer-height,0px)+1rem)]"
                  : undefined
              }
            />
          </Conversation>
          {/* Constant-height scrollbar. Sibling of Conversation so it escapes the
        chat-scroll-fade mask. */}
          <TranscriptScrollbar scroller={scroller} topInset={display.hasTasks ? 12 : undefined} />
          {/* Hover the top edge to reveal a pill that loads all older history. */}
          <JumpToTopButton
            containerEl={containerEl}
            scroller={scroller}
            hasMoreHistory={display.hasMoreHistory}
          />
          {/* Too-many-tabs and sandbox-launch warnings, siblings of Conversation. */}
          <FloatingBannerStack>
            <StreamBudgetBanner />
            <SandboxActionBanner />
          </FloatingBannerStack>
          {/* Left-edge minimap: one tick per turn. Desktop-only. */}
          {!isMobileViewport && (
            <TranscriptTurnRail
              conversationId={display.conversationId}
              bubbles={display.bubbles}
              hideSessionMessages={hideSessionMessages}
              hasMoreHistory={display.hasMoreHistory}
              loadingMoreHistory={display.loadingMoreHistory}
              ensureItemVisible={ensureItemVisible}
              activeTurnId={activeTurnId}
            />
          )}
        </div>
      </ItemLabelScope>
    </TaskMarkersProvider>
  );
}

interface TranscriptTurnRailProps {
  conversationId: string | null;
  bubbles: readonly Bubble[];
  hideSessionMessages: boolean;
  hasMoreHistory: boolean;
  loadingMoreHistory: boolean;
  ensureItemVisible: (id: string) => boolean;
  activeTurnId: string | null;
}

export function TranscriptTurnRail(props: TranscriptTurnRailProps) {
  const key = props.conversationId === null ? "landing" : `session:${props.conversationId}`;
  return <DeferredTranscriptTurnRail key={key} {...props} />;
}

function DeferredTranscriptTurnRail(props: TranscriptTurnRailProps) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => startTransition(() => setReady(true)));
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return ready ? <TranscriptTurnRailContent {...props} /> : null;
}

function TranscriptTurnRailContent({
  bubbles,
  hideSessionMessages,
  hasMoreHistory,
  loadingMoreHistory,
  ensureItemVisible,
  activeTurnId,
}: TranscriptTurnRailProps) {
  const turnsRef = useRef<readonly Turn[]>([]);
  const inputRef = useRef({ bubbles, hideSessionMessages });
  const startRef = useRef<(() => void) | null>(null);
  const [result, setResult] = useState<{
    turns: readonly Turn[];
    hideSessionMessages: boolean;
  } | null>(null);

  useEffect(() => {
    let timer = 0;
    let running = false;
    let cancelled = false;
    const start = () => {
      if (running) return;
      running = true;
      const input = inputRef.current;
      let deadline = 0;
      const chunks = transcriptTurnChunks(
        input.bubbles,
        turnsRef.current,
        input.hideSessionMessages,
        () => performance.now() >= deadline,
      );
      const step = () => {
        if (cancelled) return;
        deadline = performance.now() + 4;
        const next = chunks.next();
        if (!next.done) {
          timer = window.setTimeout(step, 0);
          return;
        }
        turnsRef.current = next.value;
        startTransition(() =>
          setResult({ turns: next.value, hideSessionMessages: input.hideSessionMessages }),
        );
        running = false;
        // Finish a snapshot before taking the newest input so streaming can't starve the rail.
        if (inputRef.current !== input) start();
      };
      timer = window.setTimeout(step, 0);
    };
    startRef.current = start;
    start();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      startRef.current = null;
    };
  }, []);
  useEffect(() => {
    if (
      inputRef.current.bubbles === bubbles &&
      inputRef.current.hideSessionMessages === hideSessionMessages
    )
      return;
    inputRef.current = { bubbles, hideSessionMessages };
    startRef.current?.();
  }, [bubbles, hideSessionMessages]);

  if (!result || result.hideSessionMessages !== hideSessionMessages) return null;
  return (
    <TurnRail
      turns={result.turns}
      hasMoreHistory={hasMoreHistory}
      loadingMoreHistory={loadingMoreHistory}
      ensureItemVisible={ensureItemVisible}
      activeTurnId={activeTurnId}
    />
  );
}

/** Gives the transcript's item labels their index, and the session their drafts belong to. */
function ItemLabelScope({
  index,
  bubbles,
  sessionId,
  children,
}: {
  index: ItemLabelIndex;
  bubbles: readonly Bubble[];
  sessionId: string | null;
  children: React.ReactNode;
}) {
  // Where the server stores open items, a stored label takes its state from the store.
  const stored = useStoredOpenItems(sessionId);
  const merged = useMemo(
    () =>
      mergeStoredOpenItems(index, stored, (sinceS) =>
        buildBubbleItemLabelIndex(
          bubbles.filter(
            (bubble) =>
              (bubble.kind !== "user" && bubble.kind !== "assistant") ||
              (bubble.createdAtS ?? sinceS) >= sinceS,
          ),
        ),
      ),
    [index, stored, bubbles],
  );
  return (
    <ItemLabelIndexContext.Provider value={merged}>
      <ItemLabelSessionContext.Provider value={sessionId}>
        <LinkRulesScope sessionId={sessionId}>{children}</LinkRulesScope>
      </ItemLabelSessionContext.Provider>
    </ItemLabelIndexContext.Provider>
  );
}

/** The header's open-items button, with the links this transcript's messages carry. */
function TranscriptSessionItems({
  host,
  bubbles,
  index,
}: {
  host: HTMLElement;
  bubbles: readonly Bubble[];
  index: ItemLabelIndex;
}) {
  const stored = useStoredOpenItems(useContext(ItemLabelSessionContext));
  const links = useMemo(
    () => withStoredLinks(collectBubbleSessionLinks(bubbles, index), stored),
    [bubbles, index, stored],
  );
  return <SessionItemsButton host={host} links={links} />;
}

/**
 * The user turn that owns a given bubble index: the nearest user bubble at or
 * before it (a turn spans from its user bubble to the next). Falls back to the
 * first user turn when the index sits above every one. Pure so the active-tick
 * mapping is testable without the virtualizer, which supplies `midIndex` via
 * `getVirtualItemForOffset` — a lookup over ALL items, so it resolves a turn
 * whose row is windowed out above or below the viewport just the same.
 */
export function activeTurnIdAtBubbleIndex(bubbles: Bubble[], midIndex: number): string | null {
  const isUserTurn = (b: Bubble): b is Extract<Bubble, { kind: "user" }> =>
    b.kind === "user" && !isSystemBubble(b);
  if (bubbles.length === 0) return null;
  const start = Math.min(Math.max(midIndex, 0), bubbles.length - 1);
  for (let i = start; i >= 0; i--) {
    const b = bubbles[i];
    if (b && isUserTurn(b)) return b.itemId;
  }
  return bubbles.find(isUserTurn)?.itemId ?? null;
}

/**
 * Windows the bubble list off the conversation scroll container so only the
 * on-screen slice mounts — switching into a long conversation no longer pays to
 * mount every bubble's markdown/tool subtree at once.
 *
 * The window is one flex child of the content div, sized to the full measured
 * height (`getTotalSize`), with mounted rows padded to their offsets. Keeping the
 * wrapper at full height preserves `scrollHeight`, so the follow pin's
 * at-bottom math, the TranscriptScrollbar, and the LatestTurnSpacer all keep
 * measuring the whole transcript even though most rows are unmounted. Rows are
 * keyed by `bubbleKey` so measured heights follow a bubble across a streaming
 * rebuild or a history prepend.
 */
/**
 * Transcript geometry derived from the virtualizer's model (all items, mounted
 * or not) — the single source of truth the rail and spacer read instead of
 * scanning the windowed DOM.
 */
export interface TranscriptGeometry {
  /** Pulls a turn's row into the mounted window; false if its id isn't found. */
  scrollToItem: (itemId: string) => boolean;
  /** itemId of the user turn owning the viewport midpoint, or null. */
  activeTurnId: string | null;
  /** Bumps whenever the mounted range changes, so the spacer can re-measure a
   *  windowed-out anchor that has since remounted. */
  rangeNonce: number;
}

export type TranscriptViewSnapshot =
  | { atBottom: true }
  | {
      atBottom: false;
      anchorKey: string | null;
      anchorOffset: number;
      fallbackOffset: number;
    };

export function captureTranscriptViewSnapshot({
  atBottom,
  scrollTop,
  anchor,
}: {
  atBottom: boolean;
  scrollTop: number;
  anchor?: { key: string; start: number };
}): TranscriptViewSnapshot {
  if (atBottom) return { atBottom: true };
  return {
    atBottom: false,
    anchorKey: anchor?.key ?? null,
    anchorOffset: anchor ? anchor.start - scrollTop : 0,
    fallbackOffset: Math.round(scrollTop),
  };
}

export function resolveTranscriptViewOffset(
  snapshot: Exclude<TranscriptViewSnapshot, { atBottom: true }>,
  getAnchorStart: (key: string) => number | undefined,
): number {
  const anchorStart = snapshot.anchorKey === null ? undefined : getAnchorStart(snapshot.anchorKey);
  return anchorStart === undefined
    ? snapshot.fallbackOffset
    : Math.max(0, anchorStart - snapshot.anchorOffset);
}

const MAX_CACHED_VIEWS = 24;
const transcriptViewCache = new Map<string, TranscriptViewSnapshot>();
function rememberTranscriptView(convId: string, snap: TranscriptViewSnapshot): void {
  transcriptViewCache.delete(convId); // re-insert to refresh LRU order
  transcriptViewCache.set(convId, snap);
  while (transcriptViewCache.size > MAX_CACHED_VIEWS) {
    const oldest = transcriptViewCache.keys().next().value;
    if (oldest === undefined) break;
    transcriptViewCache.delete(oldest);
  }
}
/** Physical "is this scroll element at (or within a hair of) its bottom". */
const BOTTOM_EPSILON_PX = 8;
/** Space between virtualized rows, shared by the virtualizer's offsets and the list's layout. */
const ROW_GAP_PX = 16;
/**
 * The virtualizer's end distance for the follow gate. Distance is never
 * negative, so -1 turns its end pins off while the reader is away.
 */
const endThreshold = (open: boolean) => (open ? 1 : -1);
const RESTORE_CANCEL_EVENTS = [
  "wheel",
  "touchstart",
  "pointerdown",
  "keydown",
  TRANSCRIPT_SCROLLBAR_DRAG_EVENT,
] as const;
/**
 * The library retries an end pin the browser clamped once the range grows,
 * also after the reader took over, and `cancelScroll()` leaves that retry in
 * place. Until the library drops it there, drop it when the gate closes.
 */
function dropClampRetry(virtualizer: Virtualizer<HTMLElement, Element>): void {
  // oxlint-disable-next-line no-underscore-dangle -- the library's private retry record
  (virtualizer as unknown as { _clampedAdjustment: unknown })._clampedAdjustment = null;
}
/**
 * The row the library anchors on is an undelivered copy: the last row starting
 * at or above the view's top, or the first row when the top is above them all.
 */
function readerInCopy(
  offset: number,
  instance: Virtualizer<HTMLElement, Element>,
  bubbles: readonly Bubble[],
): boolean {
  const row = instance.getVirtualItemForOffset(offset);
  const bubble = row ? bubbles[row.index] : undefined;
  return bubble?.kind === "user" && bubble.undelivered === true;
}
/** A row after `item` sits wholly inside the view at `offset`. */
function laterRowFitsView(
  item: VirtualItem,
  offset: number,
  instance: Virtualizer<HTMLElement, Element>,
): boolean {
  const viewportEnd = offset + (instance.scrollRect?.height ?? 0);
  const measurements = instance.measurementsCache;
  for (let index = item.index + 1; index < measurements.length; index++) {
    const next = measurements[index];
    if (!next || next.start >= viewportEnd) return false;
    if (next.end <= viewportEnd) return true;
  }
  return false;
}
function bubbleIndexForItem(bubbles: readonly Bubble[], itemId: string): number {
  const index = bubbles.findIndex(
    (bubble) =>
      (bubble.kind === "user" && bubble.itemId === itemId) ||
      (bubble.kind === "assistant" && bubble.responseId === itemId),
  );
  return index < 0 ? bubbles.findLastIndex((bubble) => bubbleHasMarker(bubble, itemId)) : index;
}
/**
 * Re-apply `pin` every frame while row heights settle, for the restore budget or until
 * the reader scrolls, taps, or types. Returns a function that stops it early.
 */
export function pinUntilSettled(
  scrollEl: HTMLElement,
  pin: () => void,
  isCurrent: () => boolean,
  onFinish: () => void,
): () => void {
  const deadline = performance.now() + SCROLL_RESTORE_BUDGET_MS;
  let frame = 0;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    for (const type of RESTORE_CANCEL_EVENTS) scrollEl.removeEventListener(type, finish);
    onFinish();
  };
  const tick = () => {
    if (done || !isCurrent()) return;
    if (performance.now() >= deadline) {
      finish();
      return;
    }
    pin();
    frame = requestAnimationFrame(tick);
  };
  for (const type of RESTORE_CANCEL_EVENTS) {
    scrollEl.addEventListener(type, finish, { passive: true });
  }
  pin();
  frame = requestAnimationFrame(tick);
  return finish;
}

/** The transcript's rows; remembers what the reader opened in them across virtual remounts. */
export function VirtualBubbleList(props: ComponentProps<typeof VirtualBubbleListRows>) {
  return (
    <ExpansionMemoryProvider scope={props.conversationId ?? undefined}>
      <VirtualBubbleListRows {...props} />
    </ExpansionMemoryProvider>
  );
}

function VirtualBubbleListRows({
  bubbles,
  scrollEl,
  lastAssistantIndex,
  showsWorking,
  sessionIdle,
  conversationId,
  disableVirtualization,
  recoveryDisabled = false,
  messageId,
  onGeometryChange,
  header,
}: {
  bubbles: Bubble[];
  scrollEl: HTMLElement | null;
  lastAssistantIndex: number;
  showsWorking: boolean;
  sessionIdle: boolean;
  conversationId: string | null | undefined;
  hasTasks: boolean;
  loadingMoreHistory: boolean;
  disableVirtualization: boolean;
  /** Hide retry/recovery controls when the surrounding session is read-only. */
  recoveryDisabled?: boolean;
  messageId?: string | null;
  /** Publishes virtualizer-derived geometry up to the rail/spacer. */
  onGeometryChange: (geometry: TranscriptGeometry) => void;
  /** Everything above the rows; measured into the virtualizer's paddingStart. */
  header?: React.ReactNode;
}) {
  // Null outside a conversation (tests, previews): nothing follows the end there.
  const follow = useTranscriptScroll()?.follow ?? null;
  const followRef = useRef(follow);
  followRef.current = follow;
  const storeConvId = useChatStore((s) => s.conversationId);
  // A queued follow-up is sent as soon as the turn ends, so the reply's actions would
  // only show for a frame.
  const followUpQueued = useChatStore(
    (s) => sendableQueuedHead(s.queuedMessages, conversationId) !== null,
  );
  const actionsPersist = sessionIdle && !followUpQueued;
  const restoringRef = useRef<string | null>(null);
  // Stops a mid-history restore that is still pinning its saved place.
  const stopRestoreRef = useRef<(() => void) | null>(null);
  const latestSnapshotRef = useRef<{
    conversationId: string;
    snapshot: TranscriptViewSnapshot;
  } | null>(null);
  const lastMessageIndex = useMemo(
    () =>
      bubbles.findLastIndex(
        (bubble) =>
          bubble.kind === "assistant" || (bubble.kind === "user" && !isSystemBubble(bubble)),
      ),
    [bubbles],
  );

  const wrapperRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  // The rows' top in the scroll content: the content's top inset plus the
  // header block above the rows. The virtualizer takes it as paddingStart
  // (scrollMargin stays 0) and, anchored to the end, keeps the reader's row in
  // place when it changes. Committed with flushSync from the observer, so the
  // anchored layout paints in the frame the header changed in.
  const [paddingStart, setPaddingStart] = useState(0);
  const paddingStartRef = useRef(paddingStart);
  useLayoutEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl || !scrollEl) return;
    const measure = (observed: boolean) => {
      const next =
        headerEl.getBoundingClientRect().bottom -
        scrollEl.getBoundingClientRect().top +
        scrollEl.scrollTop;
      if (Math.abs(next - paddingStartRef.current) < 0.5) return;
      paddingStartRef.current = next;
      if (observed) flushSync(() => setPaddingStart(next));
      else setPaddingStart(next);
    };
    measure(false);
    if (typeof ResizeObserver === "undefined") return;
    let viewportHeight = scrollEl.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextViewportHeight = scrollEl.clientHeight;
      if (viewportHeight === 0 && nextViewportHeight > 0) {
        // The browser can restore scrollTop without firing scroll when a hidden view returns.
        scrollEl.dispatchEvent(new Event("scroll"));
      }
      viewportHeight = nextViewportHeight;
      measure(true);
    });
    observer.observe(scrollEl);
    observer.observe(headerEl);
    // The content's top inset (pt-4 / pt-20) moves the header without resizing
    // it or the content's own box; its border box changes.
    const content = wrapperRef.current?.parentElement;
    if (content) observer.observe(content, { box: "border-box" });
    return () => observer.disconnect();
  }, [scrollEl, disableVirtualization]);

  // Marks the scroller as virtualized so the stylesheet turns native scroll
  // anchoring off: the virtualizer anchors every change itself, and the
  // browser adjusting for the same in-flow change would double-count it.
  useLayoutEffect(() => {
    if (!scrollEl || disableVirtualization) return;
    scrollEl.setAttribute("data-virtualized-transcript", "");
    return () => scrollEl.removeAttribute("data-virtualized-transcript");
  }, [scrollEl, disableVirtualization]);

  // True from the render that lands a history prepend until its layout effect
  // has measured the rows the page renamed.
  const prependCommitRef = useRef(false);
  // Row keys under which bubbles render; see the rename handling below.
  const rowKeyAliasRef = useRef(new Map<string, string>());
  // Row keys whose bubble was renamed by the prepend being committed.
  const renamedRowKeysRef = useRef(new Set<string>());
  const renderedBubblesRef = useRef<readonly Bubble[]>([]);
  const renderedFirstKeyRef = useRef<string | undefined>(undefined);
  // Keys whose row mounted again with a cached size, until their next measure,
  // and whether the measure the predicate is answering is such a first one.
  const remountedKeysRef = useRef(new Set<string>());
  const measuringRemountRef = useRef(false);
  const lastRowKeyRef = useRef<string | undefined>(undefined);
  // The list is reused across conversation switches; every baseline here
  // (row keys, aliases) describes one conversation.
  const baselineConversationRef = useRef(conversationId);
  const needsViewportHandoffRef = useRef(true);
  if (baselineConversationRef.current !== conversationId) {
    baselineConversationRef.current = conversationId;
    needsViewportHandoffRef.current = true;
    rowKeyAliasRef.current.clear();
    renamedRowKeysRef.current.clear();
    renderedBubblesRef.current = [];
    renderedFirstKeyRef.current = undefined;
    remountedKeysRef.current.clear();
    lastRowKeyRef.current = undefined;
  }

  // An assistant bubble is keyed by its first item, so a history page that
  // continues the top turn renames it. Keep rendering it under the key its row
  // already has: React keeps the node (a remount replays the action row's hover
  // fade on every page) and react-virtual keeps the measured height.
  // Undelivered copies can stay at the top across history prepends, so they
  // cannot identify the first historical row.
  const firstHistoricalIndex = bubbles.findIndex(
    (bubble) => bubble.kind !== "user" || !bubble.undelivered,
  );
  const firstBubbleKey =
    firstHistoricalIndex < 0 ? undefined : bubbleKey(bubbles[firstHistoricalIndex]!);
  const previousRenderedKey = renderedFirstKeyRef.current;
  if (
    previousRenderedKey !== undefined &&
    firstBubbleKey !== undefined &&
    firstBubbleKey !== previousRenderedKey
  ) {
    prependCommitRef.current = true;
    const aliases = rowKeyAliasRef.current;
    const renamed = renamedRowKeysRef.current;
    renamed.clear();
    const currentKeys = new Set(bubbles.map(bubbleKey));
    // Per response, the row key of the assistant bubble that just vanished. A
    // prepend renames at most one bubble per response (the topmost, which the
    // page extends), so one entry per response is enough.
    const vanishedByResponse = new Map<string, string>();
    for (const bubble of renderedBubblesRef.current) {
      const key = bubbleKey(bubble);
      if (bubble.kind === "assistant" && !currentKeys.has(key)) {
        vanishedByResponse.set(bubble.responseId, aliases.get(key) ?? key);
      }
    }
    for (const bubble of bubbles) {
      const key = bubbleKey(bubble);
      if (bubble.kind !== "assistant" || aliases.has(key)) continue;
      const aliasKey = vanishedByResponse.get(bubble.responseId);
      if (aliasKey === undefined) continue;
      aliases.set(key, aliasKey);
      renamed.add(aliasKey);
      vanishedByResponse.delete(bubble.responseId);
    }
    for (const key of aliases.keys()) {
      if (!currentKeys.has(key)) aliases.delete(key);
    }
  }
  renderedFirstKeyRef.current = firstBubbleKey;
  renderedBubblesRef.current = bubbles;
  const rowKey = (bubble: Bubble): string => {
    const key = bubbleKey(bubble);
    return rowKeyAliasRef.current.get(key) ?? key;
  };

  // Finalized bubbles retain their references; only replaced objects need key checks.
  const previousKeyBubblesRef = useRef(bubbles);
  const keyTopologyRef = useRef({ conversationId, bubbles });
  const previousKeyBubbles = previousKeyBubblesRef.current;
  if (
    keyTopologyRef.current.conversationId !== conversationId ||
    previousKeyBubbles.length !== bubbles.length ||
    (previousKeyBubbles !== bubbles &&
      bubbles.some(
        (bubble, index) =>
          bubble !== previousKeyBubbles[index] &&
          bubbleKey(bubble) !== bubbleKey(previousKeyBubbles[index]!),
      ))
  ) {
    keyTopologyRef.current = { conversationId, bubbles };
  }
  previousKeyBubblesRef.current = bubbles;
  const keyTopology = keyTopologyRef.current;
  // Alias changes accompany a prepend/rename or conversation switch, which invalidate this too.
  const getItemKey = useCallback(
    (index: number) => {
      const key = bubbleKey(keyTopology.bubbles[index]!);
      return rowKeyAliasRef.current.get(key) ?? key;
    },
    [keyTopology],
  );

  // Which re-measures move the scroll position (the reader's view stays put):
  // rows above the reader's, never the row they read or rows below it. The
  // rule that decided is for scroll diagnostics.
  const decideAdjustForReader = useCallback(
    (
      item: VirtualItem,
      delta: number,
      instance: Virtualizer<HTMLElement, Element>,
    ): { adjust: boolean; rule: string } => {
      const offset = instance.scrollOffset ?? 0;
      const key = String(item.key);
      const remounted = measuringRemountRef.current;
      measuringRemountRef.current = false;
      // What the reader reads is captured again once this batch of measurements is applied.
      if (!captureQueuedRef.current) {
        captureQueuedRef.current = true;
        queueMicrotask(() => {
          captureQueuedRef.current = false;
          captureInRowAnchorRef.current(false);
        });
      }
      // 1. First measure: the estimate above the fold is corrected.
      if (!instance.itemSizeCache.has(item.key))
        return { adjust: item.start < offset, rule: "first-measure" };
      // 2. A remounted row answers from a stale cached size.
      if (remounted && item.start < offset) return { adjust: true, rule: "remount" };
      // 3. Entirely above the fold, in both scroll directions.
      if (item.end <= offset) return { adjust: true, rule: "above" };
      // 4. The row a page just renamed grew at its top: hold its bottom edge,
      // unless the reader is in an undelivered copy before it.
      if (renamedRowKeysRef.current.has(key) && !readerInCopy(offset, instance, bubblesRef.current))
        return { adjust: true, rule: "renamed" };
      if (item.start >= offset) return { adjust: false, rule: "below" };
      // 5. Spans the fold, with a later row fully in view: hold that row.
      if (laterRowFitsView(item, offset, instance)) return { adjust: true, rule: "later-row" };
      // 6. Spans the fold and fills the view: held when the change is above the
      // reading point inside it.
      const anchor = inRowAnchorRef.current;
      return {
        adjust: anchor !== null && anchor.key === key && changedAboveReader(anchor, delta),
        rule: "in-row",
      };
    },
    [],
  );
  const adjustForReader = useCallback(
    (item: VirtualItem, delta: number, instance: Virtualizer<HTMLElement, Element>): boolean =>
      decideAdjustForReader(item, delta, instance).adjust,
    [decideAdjustForReader],
  );

  // What the reader of a row filling the view is reading (rule 6), captured on
  // scroll events and after each batch of measurements.
  const inRowAnchorRef = useRef<InnerAnchor | null>(null);
  // Scroll diagnostics, for the virtualizer's writes (set below, once the hook has run).
  const diagnosticsRef = useRef<ScrollDiagnosticsRecorder | null>(null);
  const captureQueuedRef = useRef(false);
  const captureInRowAnchorRef = useRef<(afterScroll: boolean) => void>(() => {});
  captureInRowAnchorRef.current = (afterScroll) => {
    const current = inRowAnchorRef.current;
    const instance = virtualizerRef.current;
    // A scroll event between a row's growth and its measure keeps the anchor,
    // so the predicate still sees what moved.
    if (afterScroll && current?.row.isConnected) {
      const measured = instance.itemSizeCache.get(current.key);
      const height = current.row.getBoundingClientRect().height;
      if (measured !== undefined && Math.abs(height - measured) > 0.5) return;
    }
    inRowAnchorRef.current = null;
    const wrapper = wrapperRef.current;
    const offset = instance.scrollOffset;
    if (!scrollEl || !wrapper || disableVirtualization || offset === null) return;
    const item = instance.getVirtualItemForOffset(offset);
    if (!item || item.start >= offset - 0.5 || laterRowFitsView(item, offset, instance)) return;
    const key = String(item.key);
    const row = wrapper.querySelector(`[data-bubble-key="${CSS.escape(key)}"]`);
    if (row) inRowAnchorRef.current = captureInnerAnchor(key, row, scrollEl);
  };
  useEffect(() => {
    if (!scrollEl || disableVirtualization) return;
    const onScroll = () => captureInRowAnchorRef.current(true);
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => scrollEl.removeEventListener("scroll", onScroll);
  }, [scrollEl, disableVirtualization]);

  const virtualizer = useVirtualizer({
    enabled: !disableVirtualization,
    count: bubbles.length,
    getScrollElement: () => scrollEl,
    // Corrected per row by measureElement; a middling bubble keeps the initial
    // total close enough that the first paint doesn't jump.
    estimateSize: () => 280,
    getItemKey,
    gap: ROW_GAP_PX,
    // Each row mounted beyond the viewport is a full markdown render on every session open,
    // and assistant rows often outgrow the viewport, so two rows each side cover a scroll.
    overscan: 2,
    // Chat mode: a change at the top (a history page, the header) keeps the
    // row at the reader's offset in place.
    anchorTo: "end",
    paddingStart,
    scrollMargin: 0,
    // A follow the library queues at render cannot be withdrawn if the reader
    // leaves before the commit; appends are pinned from a layout effect below.
    followOnAppend: false,
    // The follow gate, read live: the controller also pushes each change at once.
    // While open, a row resizing at the end keeps the end.
    scrollEndThreshold: endThreshold(follow ? gateOpen(follow.getState()) : false),
    // The library's own writes (end pins, size corrections) are not the reader's moves.
    scrollToFn: (offset, options, instance) => {
      const from = scrollEl?.scrollTop ?? 0;
      elementScroll(offset, options, instance);
      diagnosticsRef.current?.noteWrite(
        from,
        offset + (options.adjustments ?? 0),
        options.adjustments ?? 0,
        options.behavior === "smooth",
      );
      followRef.current?.virtualizerWrote();
    },
    // Unrounded, unlike the library default: in-flow rows sit at their exact
    // heights, so rounded sizes would drift each row off its virtual offset.
    measureElement: (element, entry, instance) => {
      // The predicate runs right after this for the same row, if its size changed.
      // A remounted row's mark is consumed by its first real observation, not a cached read.
      const measuredKey = (element as HTMLElement).dataset.bubbleKey;
      const observed = entry?.borderBoxSize?.[0]?.blockSize;
      const key = instance.options.getItemKey(instance.indexFromElement(element));
      const cached = observed === undefined && instance.itemSizeCache.has(key);
      measuringRemountRef.current =
        !cached && measuredKey !== undefined && remountedKeysRef.current.delete(measuredKey);
      if (observed !== undefined) return observed;
      // On mount the library falls back to a cached size, else the rounded offsetHeight.
      return cached
        ? measureElement(element, entry, instance)
        : element.getBoundingClientRect().height;
    },
  });
  // Scroll diagnostics, while the device's switch is on; off, nothing is attached.
  const diagnostics = useScrollDiagnostics({
    scrollEl,
    follow,
    conversationId,
    sessionId: () => conversationId ?? null,
    history: () => {
      const state = useChatStore.getState();
      return { more: state.hasMoreHistory, loading: state.loadingMoreHistory };
    },
    list: () => describeListForDiagnostics(virtualizer, headerRef.current, wrapperRef.current),
    unvirtualized: () => disableVirtualization,
  });
  diagnosticsRef.current = diagnostics;
  const shouldAdjust = useMemo(
    () => diagnostics?.wrapAdjust(decideAdjustForReader) ?? adjustForReader,
    [diagnostics, decideAdjustForReader, adjustForReader],
  );
  if (virtualizer.shouldAdjustScrollPositionOnItemSizeChange !== shouldAdjust)
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = shouldAdjust;

  // Follow pins go through the virtualizer, so its scroll state stays in step
  // with them, and its own end pins open and close with the follow gate.
  useLayoutEffect(() => {
    if (!follow || !scrollEl || disableVirtualization) return;
    return follow.registerVirtualizer({
      scrollToEnd: (onSettled) => virtualizer.scrollToEnd({ onSettled }),
      cancelScroll: () => {
        virtualizer.cancelScroll();
        dropClampRetry(virtualizer);
      },
      setGate: (open) => {
        if (!open) dropClampRetry(virtualizer);
        virtualizer.setOptions({ ...virtualizer.options, scrollEndThreshold: endThreshold(open) });
      },
    });
  }, [follow, scrollEl, disableVirtualization, virtualizer]);

  let handoffOffset: number | null = null;
  let handoffHasTarget = false;
  if (
    needsViewportHandoffRef.current &&
    scrollEl &&
    conversationId &&
    storeConvId === conversationId &&
    bubbles.length > 0 &&
    !disableVirtualization
  ) {
    // A newly attached scroller can follow an earlier zero-sized render.
    if (virtualizer.scrollElement !== scrollEl && scrollEl.clientHeight > 0) {
      virtualizer.scrollRect = { width: scrollEl.clientWidth, height: scrollEl.clientHeight };
    }
    // Rebuild the new conversation's measurements before reading the first range.
    const total = virtualizer.getTotalSize();
    const saved = transcriptViewCache.get(conversationId);
    const targetIndex = messageId ? bubbleIndexForItem(bubbles, messageId) : -1;
    const target = targetIndex < 0 ? undefined : virtualizer.measurementsCache[targetIndex];
    const maxOffset = Math.max(0, total - scrollEl.clientHeight);
    if (target) {
      handoffHasTarget = true;
      handoffOffset = Math.max(
        0,
        Math.min(maxOffset, target.start + (target.size - scrollEl.clientHeight) / 2),
      );
    } else if (!messageId && saved && !saved.atBottom) {
      handoffOffset = resolveTranscriptViewOffset(saved, (key) => {
        const index = bubbles.findIndex((bubble) => bubbleKey(bubble) === key);
        return virtualizer.measurementsCache[index]?.start;
      });
    } else {
      handoffOffset = maxOffset;
    }
    virtualizer.scrollOffset = handoffOffset;
  }

  useLayoutEffect(() => {
    if (handoffOffset === null || !scrollEl) return;
    needsViewportHandoffRef.current = false;
    // A pending index scroll belongs to the outgoing conversation.
    virtualizer.cancelScroll?.();
    if (handoffHasTarget) {
      followRef.current?.detach();
      scrollEl.scrollTop = handoffOffset;
    } else if (messageId) {
      scrollEl.scrollTop = handoffOffset;
      followRef.current?.jumpToLatest();
    }
  }, [conversationId, handoffOffset, handoffHasTarget, messageId, scrollEl, virtualizer]);

  // A row mounting again for a key with a cached size: the predicate treats its
  // next measure as a first one (the library's own flag for this is private).
  const measureRow = useCallback(
    (node: HTMLDivElement | null) => {
      const key = node?.dataset.bubbleKey;
      if (
        node &&
        key !== undefined &&
        virtualizer.itemSizeCache.has(key) &&
        !virtualizer.elementsCache.has(key)
      ) {
        // Its first measure, a sync one or the observer's first delivery, uses the mark.
        remountedKeysRef.current.add(key);
      }
      virtualizer.measureElement(node);
    },
    [virtualizer],
  );

  // Latest bubbles/virtualizer read through refs so published callbacks keep a
  // stable identity across renders.
  const bubblesRef = useRef(bubbles);
  bubblesRef.current = bubbles;
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;
  // Where a row's top sits, by key, as the virtualizer currently measures it.
  const anchorStart = useCallback((key: string): number | undefined => {
    const index = bubblesRef.current.findIndex((bubble) => bubbleKey(bubble) === key);
    return index < 0 ? undefined : virtualizerRef.current.getOffsetForIndex(index, "start")?.[0];
  }, []);

  // Persist the item crossing the viewport top, not only a raw scrollTop.
  // Virtual row estimates can change while a conversation is hidden; the key
  // lets restoration follow the same bubble as those estimates settle.
  const hasBubbles = bubbles.length > 0;
  const saveViewRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!scrollEl || !conversationId || !hasBubbles) return;
    const save = () => {
      if (storeConvId !== conversationId) return;
      const top = scrollEl.scrollTop;
      const bottom = scrollEl.scrollHeight - scrollEl.clientHeight;
      if (restoringRef.current === conversationId) return;
      // Following, not nearness, is what a return restores.
      const atEnd = followRef.current?.following ?? bottom - top <= BOTTOM_EPSILON_PX;
      noteReaderAwayFromEnd(conversationId, !atEnd);
      if (atEnd) {
        const snapshot = { atBottom: true } as const;
        latestSnapshotRef.current = { conversationId, snapshot };
        rememberTranscriptView(conversationId, snapshot);
        return;
      }
      // In layout offsets: a correction the library holds (iOS) is in its offset, not scrollTop.
      const layoutTop = virtualizerRef.current.scrollOffset ?? top;
      const anchor = virtualizerRef.current.getVirtualItemForOffset(layoutTop);
      const bubble = anchor ? bubblesRef.current[anchor.index] : undefined;
      const snapshot = captureTranscriptViewSnapshot({
        atBottom: false,
        scrollTop: layoutTop,
        anchor: anchor && bubble ? { key: bubbleKey(bubble), start: anchor.start } : undefined,
      });
      latestSnapshotRef.current = { conversationId, snapshot };
      rememberTranscriptView(conversationId, snapshot);
    };
    save();
    saveViewRef.current = save;
    scrollEl.addEventListener("scroll", save, { passive: true });
    return () => {
      if (saveViewRef.current === save) saveViewRef.current = () => {};
      const latest = latestSnapshotRef.current;
      if (latest?.conversationId === conversationId) {
        rememberTranscriptView(conversationId, latest.snapshot);
      }
      scrollEl.removeEventListener("scroll", save);
    };
  }, [conversationId, scrollEl, storeConvId, hasBubbles]);

  // Restore only when the coherent deferred snapshot changes conversation.
  // Bottom mode follows the end at once, again after sibling layout effects and a frame later.
  // Mid-scroll mode resolves the saved bubble through the virtualizer on every
  // frame, so estimate-to-measure corrections preserve its viewport position.
  useLayoutEffect(() => {
    if (!scrollEl || !conversationId || storeConvId !== conversationId || !hasBubbles || messageId)
      return;
    const saved = transcriptViewCache.get(conversationId);
    restoringRef.current = conversationId;
    let frame = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (restoringRef.current === conversationId) restoringRef.current = null;
      cancelAnimationFrame(frame);
    };

    if (!saved || saved.atBottom) {
      // Follow once; later corrections pin only while the reader still follows.
      followRef.current?.jumpToLatest();
      const pinBottom = () => {
        const current = followRef.current;
        if (current) current.pinNow();
        else scrollEl.scrollTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      };
      if (!followRef.current) pinBottom();
      // Runs after sibling layout effects (notably LatestTurnSpacer) but before
      // the browser's next paint.
      queueMicrotask(() => {
        if (!done && restoringRef.current === conversationId) pinBottom();
      });
      frame = requestAnimationFrame(() => {
        pinBottom();
        frame = requestAnimationFrame(() => {
          finish();
          // A reader who left during the restore had that scroll ignored.
          saveViewRef.current();
        });
      });
      return finish;
    }

    const current = followRef.current;
    current?.detach();
    const stop = pinUntilSettled(
      scrollEl,
      () => {
        scrollEl.scrollTop = resolveTranscriptViewOffset(saved, anchorStart);
      },
      () => restoringRef.current === conversationId,
      finish,
    );
    // A send or Jump to latest, from outside the pane, ends the restore too,
    // as does navigation to a message.
    const unsubscribe = current?.subscribe(() => {
      if (current.following) stop();
    });
    stopRestoreRef.current = stop;
    return () => {
      unsubscribe?.();
      stop();
      if (stopRestoreRef.current === stop) stopRestoreRef.current = null;
    };
  }, [conversationId, scrollEl, storeConvId, hasBubbles, messageId, anchorStart]);

  const scrollToItem = useCallback((itemId: string): boolean => {
    // A task marker can appear twice, so its newest occurrence wins.
    const index = bubbleIndexForItem(bubblesRef.current, itemId);
    if (index < 0) return false;
    stopRestoreRef.current?.();
    followRef.current?.detach();
    virtualizerRef.current.scrollToIndex(index, { align: "center" });
    return true;
  }, []);

  const totalSize = virtualizer.getTotalSize();
  const virtualItems = virtualizer.getVirtualItems();
  const range = virtualizer.range;

  // The handoff offset comes from estimated heights. When the rows measure shorter than the
  // viewport the browser keeps scrollTop where it was and fires no scroll event, so the range
  // would stay at that estimated bottom and leave rows at the top of the viewport unmounted.
  const [, rerange] = useReducer((revision: number) => revision + 1, 0);
  useLayoutEffect(() => {
    if (!scrollEl || disableVirtualization) return;
    const offset = virtualizer.scrollOffset;
    if (offset === null || offset <= scrollEl.scrollTop) return;
    if (scrollEl.scrollHeight - scrollEl.clientHeight > 1) return;
    virtualizer.scrollOffset = scrollEl.scrollTop;
    rerange();
  }, [conversationId, totalSize, scrollEl, disableVirtualization, virtualizer]);

  // The user turn owning the viewport midpoint, from the virtualizer's model —
  // NOT the windowed DOM. `getVirtualItemForOffset` maps a scroll offset to a
  // bubble index across ALL items (mounted or not), so a turn whose row is
  // unmounted above OR below the viewport is still resolved correctly; the
  // active turn is the nearest user bubble at or before that index.
  const activeTurnId = useMemo(() => {
    const scrollOffset = virtualizer.scrollOffset;
    if (scrollOffset === null || bubbles.length === 0) return null;
    const viewport = scrollEl?.clientHeight ?? 0;
    const midItem = virtualizer.getVirtualItemForOffset(scrollOffset + viewport / 2);
    return activeTurnIdAtBubbleIndex(bubbles, midItem?.index ?? bubbles.length - 1);
    // `range` and `totalSize` are deps so the active turn recomputes as the
    // window scrolls and as measurements settle; `scrollOffset` alone isn't a
    // render trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubbles, scrollEl, range, totalSize, virtualizer]);

  useLayoutEffect(() => {
    // Rows a page renamed are measured before the rename set is cleared, so the
    // predicate holds their bottom edge (rule 4). The page itself is anchored by
    // the virtualizer (anchorTo "end").
    const wrapper = wrapperRef.current;
    if (wrapper && prependCommitRef.current && renamedRowKeysRef.current.size > 0) {
      for (const node of wrapper.querySelectorAll<HTMLElement>("[data-index]")) {
        const key = node.dataset.bubbleKey;
        if (key === undefined || !renamedRowKeysRef.current.has(key)) continue;
        virtualizer.resizeItem(Number(node.dataset.index), node.getBoundingClientRect().height);
      }
    }
    if (prependCommitRef.current)
      diagnostics?.note({ type: "prepend", count: bubbles.length, top: scrollEl?.scrollTop ?? 0 });
    prependCommitRef.current = false;
    renamedRowKeysRef.current.clear();
    // A row appended at the end: pin it in this commit if the reader still
    // follows (the gate is read now, not at render), through the same path as
    // the composer and Jump to latest.
    const lastKey = bubbles.length > 0 ? rowKey(bubbles.at(-1)!) : undefined;
    const appended = lastRowKeyRef.current !== undefined && lastKey !== lastRowKeyRef.current;
    lastRowKeyRef.current = lastKey;
    if (appended) followRef.current?.pinNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubbles, virtualizer]);

  // Publish geometry (scroll handle, active turn, range nonce) up to the rail
  // and spacer. rangeNonce bumps on any mounted-range change so a windowed-out
  // spacer anchor that has remounted gets a fresh measure.
  const rangeNonce = (range?.startIndex ?? -1) * 100003 + (range?.endIndex ?? -1);
  useEffect(() => {
    onGeometryChange({ scrollToItem, activeTurnId, rangeNonce });
  }, [onGeometryChange, scrollToItem, activeTurnId, rangeNonce]);

  const headerBlock = (
    <div ref={headerRef} className="flex w-full flex-col gap-4" data-transcript-header="">
      {header}
    </div>
  );

  if (disableVirtualization) {
    // Same wrapper and keyed rows as the virtualized list, so mounted rows keep
    // their DOM nodes and the reader's selection survives into native find.
    return (
      <div ref={wrapperRef} className="flex w-full flex-col">
        {headerBlock}
        <div className="flex w-full flex-col" style={{ rowGap: ROW_GAP_PX }}>
          {bubbles.map((bubble, index) => (
            <div key={rowKey(bubble)} data-bubble-key={rowKey(bubble)} className="relative">
              <BubbleView
                bubble={bubble}
                isLastAssistant={index === lastAssistantIndex}
                showsWorking={showsWorking && index === lastAssistantIndex}
                actionsPersistent={
                  index === lastMessageIndex && bubble.kind === "assistant" && actionsPersist
                }
                recoveryDisabled={recoveryDisabled}
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Rows stay in flow (the browser resolves a drag ending beside out-of-flow
  // rows to the start of the list). The header fills paddingStart; the rows'
  // offset is a margin, not padding, because under an iOS hold the first row's
  // start can fall below paddingStart. The block's minimum height reaches the
  // total size, so nothing after it depends on which rows are mounted: React
  // removes rows that leave the window before it updates the block's style,
  // and on iOS a layout of that in-between DOM clamped the pane to its range.
  const firstItem = virtualItems[0];
  return (
    <div ref={wrapperRef} className="flex w-full flex-col">
      {headerBlock}
      <div
        className="flex w-full flex-col"
        style={{
          rowGap: ROW_GAP_PX,
          marginTop: firstItem ? firstItem.start - paddingStart : 0,
          minHeight: firstItem ? Math.max(0, totalSize - firstItem.start) : 0,
        }}
      >
        {virtualItems.map((item) => {
          const bubble = bubbles[item.index];
          if (!bubble) return null;
          return (
            <div
              key={rowKey(bubble)}
              data-index={item.index}
              data-bubble-key={rowKey(bubble)}
              ref={measureRow}
              className="relative"
            >
              <BubbleView
                bubble={bubble}
                isLastAssistant={item.index === lastAssistantIndex}
                showsWorking={showsWorking && item.index === lastAssistantIndex}
                actionsPersistent={
                  item.index === lastMessageIndex && bubble.kind === "assistant" && actionsPersist
                }
                recoveryDisabled={recoveryDisabled}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const Transcript = memo(TranscriptImpl);

// The transcript's list inside the real Conversation frame, over the scroll
// harness. Rows take the height `heightOf` gives their key; a test file that
// wants the real virtualizer core mocks `@tanstack/react-virtual` back to it.

import { act, render } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { Conversation, ConversationContent } from "@/components/ai-elements/conversation";
import type { Bubble } from "@/lib/renderItems";
import { useChatStore } from "@/store/chatStore";
import { VirtualBubbleList } from "../Transcript";
import type { ConversationScroller, TranscriptFollow } from "../transcriptFollow";
import { type ScrollHarness, createScrollHarness } from "./scrollHarness";

export interface TranscriptView {
  bubbles: Bubble[];
  conversationId: string;
  /** Rendered above the rows, inside the list (the session identity, the history indicator). */
  header?: ReactNode;
  /** Rendered above the list in the content (the task tracker's inset). */
  above?: ReactNode;
  /** Rendered after the list in the content (the latest-turn spacer). */
  below?: ReactNode;
  loadingMoreHistory?: boolean;
  plain?: boolean;
  /** Runs once in the render that shows this view, after the list rendered and before the commit. */
  duringRender?: () => void;
}

export interface MountedTranscript {
  h: ScrollHarness;
  follow: () => TranscriptFollow;
  /** The view shown now. */
  view: () => TranscriptView;
  /** Render another view; a new conversation id switches conversations, as the page does. */
  show: (view: TranscriptView) => void;
  /** Frames, each followed by its microtasks (a settled scroll command reports in one). */
  frames: (count?: number) => Promise<void>;
  /** Frames until the pane's writes stop for 20 frames, up to `limit`. */
  settle: (limit?: number) => Promise<void>;
}

let scroller: ConversationScroller | null = null;

const ran = new WeakSet<TranscriptView>();

/** Rendered after the list, so `duringRender` runs once the list itself has rendered. */
function DuringRender({ view }: { view: TranscriptView }) {
  if (view.duringRender && !ran.has(view)) {
    ran.add(view);
    view.duringRender();
  }
  return null;
}

function Chat({ view }: { view: TranscriptView }) {
  const [current, setCurrent] = useState<ConversationScroller | null>(null);
  scroller = current;
  return (
    <Conversation onScroller={setCurrent}>
      <ConversationContent>
        {view.above}
        {current && (
          <VirtualBubbleList
            bubbles={view.bubbles}
            scrollEl={current.el}
            lastAssistantIndex={-1}
            showsWorking={false}
            sessionIdle
            conversationId={view.conversationId}
            hasTasks={false}
            loadingMoreHistory={view.loadingMoreHistory ?? false}
            disableVirtualization={view.plain ?? false}
            onGeometryChange={() => {}}
            header={view.header}
          />
        )}
        {view.below}
        <DuringRender view={view} />
      </ConversationContent>
    </Conversation>
  );
}

export async function mountTranscript(
  view: TranscriptView,
  {
    viewport,
    heightOf,
    ios = false,
    layoutOnRemoval = false,
    scrollEnd = false,
  }: {
    viewport: number;
    heightOf: (key: string) => number | undefined;
    ios?: boolean;
    layoutOnRemoval?: boolean;
    scrollEnd?: boolean;
  },
): Promise<MountedTranscript> {
  useChatStore.setState({ conversationId: view.conversationId });
  const h = createScrollHarness({ viewport, ios, heightOf, layoutOnRemoval, scrollEnd });
  const rendered = render(<Chat view={view} />);
  const frames = async (count = 1) => {
    for (let frame = 0; frame < count; frame++) {
      h.frame();
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await act(async () => {});
    }
  };
  const settle = async (limit = 400) => {
    let quiet = 0;
    for (let frame = 0; frame < limit && quiet < 20; frame++) {
      const before = h.writes().length;
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await frames();
      quiet = h.writes().length === before ? quiet + 1 : 0;
    }
  };
  let shown = view;
  const show = (next: TranscriptView) => {
    shown = next;
    // The page switches the store first, then renders the incoming conversation.
    if (useChatStore.getState().conversationId !== next.conversationId)
      act(() => useChatStore.setState({ conversationId: next.conversationId }));
    act(() => rendered.rerender(<Chat view={next} />));
  };
  await frames(4);
  return { h, follow: () => scroller!.follow, view: () => shown, show, frames, settle };
}

/** Unmount bookkeeping for `afterEach`, with the harness's own disposal. */
export function resetTranscriptHarness(mounted: MountedTranscript | null) {
  mounted?.h.dispose();
  scroller = null;
  useChatStore.setState({ conversationId: null });
}

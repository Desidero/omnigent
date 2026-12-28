// A space with its controls and comments, as a session's side panel and New session show it.
// Its actions, quotes and addressed comments go to `sessionId` when it is shown beside a
// session, and otherwise to the viewer's space session.
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { InfoIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CommentsPanel } from "@/shell/CommentsPanel";
import type { Space, SpaceContent } from "@/spaces/api/spaceApi";
import { endSpaceOpening } from "@/lib/spaceRailTabs";
import { CachedSpaceFrame } from "@/spaces/host/CachedSpaceFrame";
import {
  discardShownSpaceFrames,
  markSpaceFramesRevisionChanged,
  markSpaceFramesUsed,
  replaceShownSpaceFrames,
  spaceViewerKey,
  unmarkSpaceFramesUsed,
  usedSpaceFrameContent,
} from "@/spaces/host/spaceFrameCache";
import type { SpaceFrame, SpaceFrameProps } from "@/spaces/host/SpaceFrame";
import { openSpaceSession } from "@/spaces/host/spaceSession";
import type { SpacePageStateReport } from "@/spaces/host/spaceBridge";
import { SPACE_SDK_VERSION, type SpacePageState } from "@/spaces/sdk/spaceProtocol";
import { SpaceBuildingState } from "./SpaceBuildingState";
import { SpaceErrorNotice } from "./SpaceErrorNotice";
import { SpaceCommentsButton } from "./SpaceToolbar";
import { TemplateDraftBanner } from "./TemplateDraftBanner";
import { spaceErrorMessage, useSpaceNavigate } from "./spaceNavigation";
import { SPACES_KEY, permissionsKey, spaceContentKey, spaceContentQuery } from "./spaceQueries";
import { useSpaceComments } from "./useSpaceComments";

/**
 * While a newly published revision loads, the page keeps running the one before it, so a
 * design change doesn't blank the space. Only for the same space seen with the same access:
 * another space, or changed access, waits for its own content.
 */
function previousRevisionOfSameSpace(space: Space) {
  const key = spaceContentKey(space, "");
  return (
    previous: SpaceContent | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
  ) => {
    const before = previousQuery?.queryKey;
    if (!previous || !before) return undefined;
    const sameSpace = before[key.length - 3] === key[key.length - 3];
    const sameAccess = before[key.length - 1] === key[key.length - 1];
    return sameSpace && sameAccess ? previous : undefined;
  };
}

/**
 * What a kept frame is asked for by: the space, its revision, the viewer and their access. A
 * project's Home keeps a frame of its own, so one that may read tickets shows nowhere else.
 */
function spaceFrameKey(space: Space, content: SpaceContent, ticketsProjectId?: string): string {
  const key = `${space.id}:${content.revision_id}:${spaceViewerKey(space)}:${permissionsKey(space)}`;
  return ticketsProjectId === undefined ? key : `${key}:home:${ticketsProjectId}`;
}

/** How long the viewer may go on in an outdated page before a notice says a newer one waits. */
const HAND_OVER_NOTICE_MS = 5_000;
/** How long the newer page may take to start, and to take the older one's state up. */
const HAND_OVER_START_MS = 20_000;
const HAND_OVER_TAKE_MS = 5_000;

/**
 * What the viewer let a page read of their sessions or tickets can be in its state. In another
 * person's space that permission is for one version, so the next one isn't given the state.
 */
function mayHandOver(space: Space, content: SpaceContent): boolean {
  return (
    space.owner_id === space.viewer_id ||
    !content.capabilities.some((name) => name === "sessions.read" || name === "tickets.read")
  );
}

interface HandOver {
  content: SpaceContent;
  ready: boolean;
  state?: SpacePageState;
}

/** Says that the newer version waits for the viewer to pause, once that takes a while. */
function WaitingVersionNotice() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), HAND_OVER_NOTICE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-sm text-muted-foreground"
    >
      <InfoIcon className="size-3.5 shrink-0" />A newer version loads when you finish typing. What
      you wrote stays.
    </div>
  );
}

function PublishedSpace({
  space,
  revision,
  sessionId,
  onReloadSpace,
  onContentLoaded,
  onAddComment,
  commentsStacked,
  ticketsProject,
  ticketsViewerId,
  ticketsActive,
  hostedComposer,
}: {
  space: Space;
  revision: string;
  sessionId?: string;
  onReloadSpace: () => void;
  onContentLoaded?: (content: SpaceContent) => void;
  onAddComment?: Parameters<typeof SpaceFrame>[0]["onAddComment"];
  commentsStacked?: boolean;
  ticketsProject?: SpaceFrameProps["ticketsProject"];
  ticketsViewerId?: SpaceFrameProps["ticketsViewerId"];
  ticketsActive?: SpaceFrameProps["ticketsActive"];
  hostedComposer?: SpaceFrameProps["hostedComposer"];
}) {
  // Once the viewer has used the page, it keeps the content on screen until they reload. A newer
  // version, or a refresh of this one, would otherwise remount the frame and clear what they typed.
  const ticketsProjectId = ticketsProject?.id;
  // A page they used and left is kept running: coming back shows it, still counted as used.
  const [usedContent, setUsedContent] = useState<SpaceContent | undefined>(() =>
    usedSpaceFrameContent(space, ticketsProjectId),
  );
  // Again once this page is in place: a page it replaced in the same step had not let its
  // frame go when this one first rendered.
  useLayoutEffect(() => {
    setUsedContent((current) => current ?? usedSpaceFrameContent(space, ticketsProjectId));
    // Only as the page mounts.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pageUsed = usedContent !== undefined;
  const content = useQuery<SpaceContent, Error, SpaceContent, readonly unknown[]>({
    ...spaceContentQuery(space, usedContent?.revision_id ?? revision),
    placeholderData: previousRevisionOfSameSpace(space),
  });
  const [revisionChanged, setRevisionChanged] = useState(false);
  const shownRevision = content.isPlaceholderData ? undefined : content.data?.revision_id;
  // The new version arrived: its notice is done. A used page shows its latched content, so a
  // newer query result is not the version on screen and leaves the notice in place.
  // Only once another version shows: a notice taken over with a kept frame is not yet done.
  const noticeRevisionRef = useRef(shownRevision);
  useEffect(() => {
    if (noticeRevisionRef.current === shownRevision) return;
    noticeRevisionRef.current = shownRevision;
    if (!pageUsed && shownRevision !== undefined) setRevisionChanged(false);
  }, [pageUsed, shownRevision]);
  // The page learned that a newer revision is published: load it now rather than at the next
  // poll, so the page does not sit on errors about a revision that is gone. A used page waits.
  const shownRef = useRef<SpaceContent | undefined>(undefined);
  const onRevisionChanged = useCallback(() => {
    setRevisionChanged(true);
    // The page is told once, so its kept frame carries it for the place that shows it next.
    if (shownRef.current)
      markSpaceFramesRevisionChanged(spaceFrameKey(space, shownRef.current, ticketsProjectId));
    if (!pageUsed) onReloadSpace();
  }, [onReloadSpace, pageUsed, space, ticketsProjectId]);
  // The frame this page got was kept from an earlier one: it takes that page's notes over.
  const onRestored = useCallback((state: { used: boolean; revisionChanged: boolean }) => {
    if (state.used) setUsedContent((current) => current ?? shownRef.current);
    if (state.revisionChanged) setRevisionChanged(true);
  }, []);
  // A page that can hand over what the viewer has in it is replaced without asking them. The
  // newer version starts out of sight beside it, takes its state up, and only then is shown:
  // until that worked, the old page is there with everything in it.
  const [handsOver, setHandsOver] = useState<string>();
  const [gaveUpOn, setGaveUpOn] = useState<string>();
  const canHandOver =
    usedContent !== undefined &&
    handsOver === usedContent.revision_id &&
    mayHandOver(space, usedContent);
  const newer = useQuery({
    ...spaceContentQuery(space, revision),
    enabled: canHandOver && revision !== usedContent.revision_id,
  });
  const newerContent =
    canHandOver && newer.data && newer.data.revision_id !== usedContent.revision_id
      ? newer.data
      : undefined;
  // Each names who the server saw as the viewer when it was read. Signed in as someone else since,
  // in another tab, this app learns that only with its next read of the space.
  const viewerChanged =
    newerContent !== undefined &&
    (newerContent.viewer_principal_id === undefined ||
      newerContent.viewer_principal_id !== usedContent?.viewer_principal_id);
  const newerFits =
    newerContent === undefined ||
    (!viewerChanged &&
      newerContent.sdk_version === SPACE_SDK_VERSION &&
      newerContent.revision_id !== gaveUpOn);
  const loadsByItself = canHandOver && newerFits && !newer.isError;
  const standbyContent = loadsByItself ? newerContent : undefined;
  // The hand-over under way: whether the newer page is ready to take over, then what it was given.
  const [handOver, setHandOver] = useState<HandOver>();
  const handOverRef = useRef(handOver);
  const updateHandOver = useCallback((next: HandOver | undefined) => {
    handOverRef.current = next;
    setHandOver(next);
  }, []);
  // The old page goes on, with the notice that offers to reload it.
  const giveUpHandOver = useCallback(() => {
    const current = handOverRef.current;
    if (current === undefined) return;
    discardShownSpaceFrames(spaceFrameKey(space, current.content, ticketsProjectId));
    setGaveUpOn(current.content.revision_id);
    updateHandOver(undefined);
  }, [space, ticketsProjectId, updateHandOver]);
  const giveUpRef = useRef(giveUpHandOver);
  giveUpRef.current = giveUpHandOver;
  const standbyKey =
    standbyContent && usedContent
      ? `${spaceFrameKey(space, usedContent, ticketsProjectId)}>${spaceFrameKey(space, standbyContent, ticketsProjectId)}`
      : undefined;
  const standbyContentRef = useRef(standbyContent);
  standbyContentRef.current = standbyContent;
  useLayoutEffect(() => {
    const next = standbyContentRef.current;
    updateHandOver(standbyKey && next ? { content: next, ready: false } : undefined);
  }, [standbyKey, updateHandOver]);
  // The wait for the viewer's pause has no limit; the newer page's own two steps do.
  const step = handOver && (handOver.state ? "take" : handOver.ready ? undefined : "start");
  useEffect(() => {
    if (step === undefined) return undefined;
    const limit = step === "start" ? HAND_OVER_START_MS : HAND_OVER_TAKE_MS;
    const timer = setTimeout(() => giveUpRef.current(), limit);
    return () => clearTimeout(timer);
  }, [step, standbyKey]);
  const pageFrameRef = useRef<HTMLDivElement>(null);
  // What the frame shows: the content the viewer has used, or else the query's, which is the
  // previous version while a new one loads.
  const shownContent = usedContent ?? content.data;
  shownRef.current = shownContent;
  const markPageUsed = useCallback(() => {
    if (usedContent || !content.data) return;
    setUsedContent(content.data);
    // The kept frame carries it: this page's own note goes when the viewer leaves.
    markSpaceFramesUsed(spaceFrameKey(space, content.data, ticketsProjectId));
  }, [content.data, usedContent, space, ticketsProjectId]);
  const onPageState = useCallback(
    (report: SpacePageStateReport) => {
      const shown = shownRef.current;
      if (report.kind === "ready") {
        setHandsOver(shown?.revision_id);
        // Also one the viewer only scrolled, which nothing else tells: it is never just replaced.
        if (shown && mayHandOver(space, shown)) markPageUsed();
        return;
      }
      if (report.kind === "gone") {
        giveUpHandOver();
        setHandsOver(undefined);
        return;
      }
      const current = handOverRef.current;
      if (current === undefined || !current.ready) return;
      if (report.kind === "failed") giveUpHandOver();
      else if (report.kind === "state" && current.state === undefined)
        updateHandOver({ ...current, state: report.state });
    },
    [giveUpHandOver, markPageUsed, space, updateHandOver],
  );
  const onStandbyState = useCallback(
    (report: SpacePageStateReport) => {
      const current = handOverRef.current;
      const shown = shownRef.current;
      if (current === undefined || shown === undefined) return;
      if (report.kind === "ready") updateHandOver({ ...current, ready: true });
      else if (report.kind === "failed" || report.kind === "gone") giveUpHandOver();
      else if (report.kind === "restored" && current.state !== undefined) {
        const key = spaceFrameKey(space, shown, ticketsProjectId);
        // It holds what the viewer typed, so it counts as used too.
        replaceShownSpaceFrames(key, spaceFrameKey(space, current.content, ticketsProjectId));
        updateHandOver(undefined);
        setUsedContent(current.content);
        setHandsOver(current.content.revision_id);
        setRevisionChanged(false);
      }
    },
    [giveUpHandOver, space, ticketsProjectId, updateHandOver],
  );
  // Told by an answer before the space's next poll: learn which revision is out now.
  const learnNewer =
    (canHandOver && revisionChanged && revision === usedContent.revision_id) || viewerChanged;
  useEffect(() => {
    if (learnNewer) onReloadSpace();
    // Once per notice: `onReloadSpace` changes with every render of some callers.
  }, [learnNewer]); // eslint-disable-line react-hooks/exhaustive-deps
  // Focus moving into the sandboxed frame blurs this window and leaves the frame as the active
  // element; focus events don't cross into this document, so that is how the page is seen used.
  useEffect(() => {
    const onWindowBlur = () =>
      setTimeout(() => {
        if (pageFrameRef.current?.contains(document.activeElement)) markPageUsed();
      }, 0);
    window.addEventListener("blur", onWindowBlur);
    return () => window.removeEventListener("blur", onWindowBlur);
  }, [markPageUsed]);
  useEffect(() => {
    if (content.data && !content.isPlaceholderData) onContentLoaded?.(content.data);
  }, [content.data, content.isPlaceholderData, onContentLoaded]);
  // A page that can't be shown mounts no frame, so nothing else would end a space's opening screen
  // (see `beginSpaceOpening`): the notice it shows instead must be seen.
  const unshown =
    (content.isError && usedContent === undefined) ||
    (shownContent !== undefined && shownContent.sdk_version !== SPACE_SDK_VERSION);
  useEffect(() => {
    if (unshown) endSpaceOpening(space.id);
  }, [unshown, space.id]);

  // A used page keeps its frame when a refresh fails: the error would replace it and lose the draft.
  if (content.isError && usedContent === undefined) {
    return (
      <SpaceErrorNotice
        className="m-3"
        title="Couldn’t load the space"
        error={content.error}
        onRetry={() => void content.refetch()}
      />
    );
  }
  const outdated =
    usedContent !== undefined && (revisionChanged || revision !== usedContent.revision_id);
  if (shownContent === undefined) {
    return (
      <div className="flex min-h-60 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-ui font-medium">{space.name}</p>
        <p role="status" className="flex items-center gap-2 text-ui text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" />
          Loading space…
        </p>
      </div>
    );
  }
  if (shownContent.sdk_version !== SPACE_SDK_VERSION) {
    return (
      <SpaceErrorNotice
        className="m-3"
        title="This space needs a newer version of Omnigent"
        error="Its page was written for an SDK this app doesn’t support yet."
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {content.isPlaceholderData && !revisionChanged && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-sm text-muted-foreground"
        >
          <Loader2Icon className="size-3.5 shrink-0 animate-spin" />
          Updating to the new version…
        </div>
      )}
      {revisionChanged && !pageUsed && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 text-ui"
        >
          <InfoIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex-1">A newer version of this space was published. Loading it…</span>
          <Button
            variant="outline"
            size="sm"
            componentId="spaces.load_new_version"
            onClick={() => {
              setRevisionChanged(false);
              onReloadSpace();
            }}
          >
            Load new version
          </Button>
        </div>
      )}
      {outdated && loadsByItself && handOver?.ready && <WaitingVersionNotice />}
      {outdated && !loadsByItself && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 text-ui"
        >
          <InfoIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex-1">
            New version available. Reloading clears what you typed here.
          </span>
          <Button
            variant="outline"
            size="sm"
            componentId="spaces.reload_new_version"
            onClick={() => {
              // Their choice to give the page up: its frame is no longer kept for its draft.
              unmarkSpaceFramesUsed(spaceFrameKey(space, usedContent, ticketsProjectId));
              setUsedContent(undefined);
              setRevisionChanged(false);
              onReloadSpace();
            }}
          >
            Reload
          </Button>
        </div>
      )}
      <div ref={pageFrameRef} className="relative flex min-h-0 flex-1 flex-col">
        {[shownContent, standbyContent].map((version) => {
          if (version === undefined) return null;
          const standby = version !== shownContent;
          const cacheKey = spaceFrameKey(space, version, ticketsProjectId);
          return (
            // Keyed by the frame, so the page that takes over stays mounted as it is shown.
            <div
              key={cacheKey}
              ref={(element) => {
                // Set here: React 18 does not know the attribute.
                element?.toggleAttribute("inert", standby);
              }}
              data-testid={standby ? "space-frame-standby" : undefined}
              aria-hidden={standby || undefined}
              className={cn(
                "flex min-h-0 flex-1 flex-col",
                standby && "pointer-events-none invisible absolute inset-0 overflow-hidden",
              )}
            >
              <CachedSpaceFrame
                // A change to the viewer's access starts the page again, with what it may do now.
                cacheKey={cacheKey}
                app={space}
                content={version}
                onRevisionChanged={standby ? onReloadSpace : onRevisionChanged}
                onRestored={standby ? undefined : onRestored}
                standby={standby}
                pageState={standby ? handOver?.state : undefined}
                handOverTo={!standby && handOver?.ready ? handOver.content.revision_id : undefined}
                onPageState={standby ? onStandbyState : onPageState}
                sessionId={sessionId}
                onAddComment={onAddComment}
                commentsStacked={commentsStacked}
                ticketsProject={ticketsProject}
                ticketsViewerId={ticketsViewerId}
                ticketsActive={ticketsActive}
                hostedComposer={hostedComposer}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface SpaceViewProps {
  space: Space;
  /** The session it is shown beside, in that session's side panel; none beside New session. */
  sessionId?: string;
  /** Reloads the space, after it publishes a version or its sharing changes. */
  onReloadSpace: () => void;
  /** The space's controls, given the comments toggle to place among them. */
  renderToolbar: (commentsButton: ReactNode) => ReactNode;
  /** Where the controls go instead of above the space: the side panel's bar in full screen. */
  toolbarTarget: HTMLElement | null;
  onContentLoaded?: (content: SpaceContent) => void;
  /** Whether it fills the screen, with its session out of sight. */
  fullScreen?: boolean;
  /** Shows the session it is shown with, leaving full screen. */
  onOpenSession?: () => void;
  /** The Factory project whose Home tab shows this space; its tickets are readable to the space. */
  ticketsProject?: SpaceFrameProps["ticketsProject"];
  ticketsViewerId?: SpaceFrameProps["ticketsViewerId"];
  ticketsActive?: SpaceFrameProps["ticketsActive"];
  /** Reply opens this session composer over the space instead of leaving the page. */
  hostedComposer?: SpaceFrameProps["hostedComposer"];
}

export function SpaceView({
  space,
  sessionId,
  onReloadSpace,
  renderToolbar,
  toolbarTarget,
  onContentLoaded,
  fullScreen = false,
  onOpenSession,
  ticketsProject,
  ticketsViewerId,
  ticketsActive,
  hostedComposer,
}: SpaceViewProps) {
  const navigate = useSpaceNavigate();
  const queryClient = useQueryClient();
  const address = useCallback(
    (message: string, onDelivered: (sessionId: string) => void) =>
      openSpaceSession(space, message, navigate, {
        deliver: true,
        reveal: false,
        railSessionId: sessionId,
        onDelivered,
      }),
    [navigate, sessionId, space],
  );
  const comments = useSpaceComments(space, space.permissions.publish ? address : undefined);
  const commentsButtonRef = useRef<HTMLButtonElement>(null);
  // The panel's close control is only shown on small screens, where the toggle is the way back.
  const closeComments = useCallback(() => {
    comments.setOpen(false);
    commentsButtonRef.current?.focus();
  }, [comments]);
  const controls = (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {renderToolbar(<SpaceCommentsButton comments={comments} buttonRef={commentsButtonRef} />)}
    </div>
  );
  // An unpublished space shows its building state, which mounts no frame, so a space opened from a
  // link in this tab stops waiting for one (see `beginSpaceOpening`).
  const unpublished = !space.published_revision;
  useEffect(() => {
    if (unpublished) endSpaceOpening(space.id);
  }, [unpublished, space.id]);
  const reload = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: [...SPACES_KEY, "content", space.id] });
    onReloadSpace();
  }, [onReloadSpace, queryClient, space.id]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbarTarget ? (
        createPortal(controls, toolbarTarget)
      ) : (
        <div
          role="toolbar"
          aria-label={`${space.name} controls`}
          className="flex shrink-0 items-center gap-1 border-b border-border px-4 py-1.5"
        >
          {controls}
        </div>
      )}
      {comments.error !== undefined && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-sm text-destructive"
        >
          <TriangleAlertIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            Couldn’t update the comments: {spaceErrorMessage(comments.error)}
          </span>
        </div>
      )}
      {/* Below md the panel stacks under the space; from md it sits beside it. */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {space.pending_revision_id && (
            <TemplateDraftBanner space={space} onPublished={onReloadSpace} />
          )}
          {space.published_revision ? (
            <PublishedSpace
              // A new revision of this space keeps its state; another space or viewer, or the
              // viewer's changed access, starts afresh.
              key={`${space.id}:${spaceViewerKey(space)}:${permissionsKey(space)}`}
              space={space}
              revision={space.published_revision}
              sessionId={sessionId}
              onReloadSpace={reload}
              onContentLoaded={onContentLoaded}
              onAddComment={comments.canComment ? comments.startComment : undefined}
              commentsStacked={comments.open}
              ticketsProject={ticketsProject}
              ticketsViewerId={ticketsViewerId}
              ticketsActive={ticketsActive}
              hostedComposer={hostedComposer}
            />
          ) : (
            <SpaceBuildingState
              spaceId={space.id}
              active={ticketsActive !== false}
              canPublish={space.permissions.publish}
              besideSession={sessionId !== undefined}
              onOpenSession={fullScreen ? onOpenSession : undefined}
              onPublished={onReloadSpace}
            />
          )}
        </div>
        {comments.open && (
          <CommentsPanel
            {...comments.panel}
            onClose={closeComments}
            // Short screens keep part of the space: the panel takes at most 40% of the height.
            className="max-md:h-[min(16rem,40dvh)]"
          />
        )}
      </div>
    </div>
  );
}

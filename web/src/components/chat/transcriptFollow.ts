// Whether the transcript follows new output at its end, and the pins that do it.
//
// The rule: away from the end, nothing moves the reader; at the end, new output
// follows them; they leave only by scrolling away and come back only by
// reaching the end themselves, by sending, or by Jump to latest.
//
// The decision is a pure reducer (`nextFollow`) over the scroll element's own
// geometry, so it works with or without a virtualizer. Its gate, following
// with no hold, is published to the registered virtualizer in the same task as
// any change; the virtualizer pins rows it measures, and this controller pins
// what it cannot see (content after the list, a resized viewport).

import { createContext, useContext, useSyncExternalStore } from "react";

/** Reader input since the pane was last quiet: its direction, or "other" (a tap, Tab). */
export type FollowIntent = "down" | "up" | "other";

export interface FollowState {
  following: boolean;
  /** scrollTop at the previous scroll event, or after a write of our own. */
  lastTop: number;
  intent: FollowIntent | null;
  /** A selection drag in the transcript: pins wait. */
  selecting: boolean;
  /** The app moves the pane itself (`suspend()`): pins wait, and its moves are not the reader's. */
  suspended: number;
  /** Our end command is on its way through the virtualizer. */
  endPending: boolean;
  /** Content that shrinks under each pin and grows back (it depends on the position): pins wait. */
  looping: boolean;
}

export type FollowEvent =
  /**
   * A scroll event. `clampTo`: the lowest end the scroll range shrank to since
   * the previous scroll event, or null if it did not shrink. `direct`: the
   * reader moves the pane itself (a finger on it and its fling, the pane's own
   * scrollbar), so the move is their direction.
   */
  | { type: "scroll"; top: number; distance: number; clampTo: number | null; direct: boolean }
  /** Reader input. `canScrollUp`: the pane, not a nested scroller, would take an upward move. */
  | { type: "input"; intent: FollowIntent; distance: number; canScrollUp: boolean }
  | { type: "quiet" }
  | { type: "detach" }
  | { type: "follow" }
  | { type: "wrote"; top: number }
  | { type: "hold"; hold: "select" | "suspend" | "loop"; on: boolean }
  | { type: "endPending"; pending: boolean };

export const INITIAL_FOLLOW_STATE: FollowState = {
  following: true,
  lastTop: 0,
  intent: null,
  selecting: false,
  suspended: 0,
  endPending: false,
  looping: false,
};

/** Within this distance of the end counts as at the end. */
export const AT_END_PX = 1;

/** Pins may run: following, with no hold. */
export const gateOpen = (state: FollowState): boolean =>
  state.following && !state.selecting && state.suspended === 0 && !state.looping;

export function nextFollow(state: FollowState, event: FollowEvent): FollowState {
  switch (event.type) {
    case "scroll": {
      if (state.suspended > 0) return { ...state, lastTop: event.top };
      const movedUp = event.top < state.lastTop - 0.5;
      const movedDown = event.top > state.lastTop + 0.5;
      // At the end the range shrank to: the browser clamped the pane there.
      const atClamp = event.clampTo !== null && Math.abs(event.top - event.clampTo) <= AT_END_PX;
      // A shrink explains a move up only when the shrunk end is above where the pane was.
      const clamped = atClamp && event.clampTo! < state.lastTop - 0.5;
      let { intent, following } = state;
      // A direct gesture's direction is the pane's own movement under it.
      if (event.direct && movedUp && !clamped) intent = "up";
      else if (event.direct && movedDown) intent = "down";
      if (following && movedUp && event.distance > AT_END_PX) {
        // Any move up is the reader's (find, focus, a gesture) unless it is a
        // clamp, or our own end command is on its way with no input since.
        const readerMoved = intent === "up" || (!clamped && (intent !== null || !state.endPending));
        if (readerMoved) following = false;
      } else if (
        !following &&
        movedDown &&
        intent === "down" &&
        event.distance <= AT_END_PX &&
        // A shrink can clamp a reader still short of the end onto it.
        !atClamp
      ) {
        following = true;
      }
      return { ...state, following, intent, lastTop: event.top };
    }
    case "input": {
      if (state.suspended > 0) return state;
      let { following } = state;
      if (event.intent === "up" && following && event.canScrollUp) following = false;
      // Downward input at an end the pane already sits on produces no scroll event.
      else if (event.intent === "down" && !following && event.distance <= AT_END_PX)
        following = true;
      // A tap mid-gesture keeps the gesture's direction.
      const intent = event.intent === "other" && state.intent ? state.intent : event.intent;
      return { ...state, following, intent };
    }
    case "quiet":
      return state.intent === null ? state : { ...state, intent: null };
    case "detach":
      return state.following ? { ...state, following: false } : state;
    case "follow":
      return { ...state, following: true, intent: null };
    case "wrote":
      return { ...state, lastTop: event.top };
    case "hold":
      if (event.hold === "select") return { ...state, selecting: event.on };
      if (event.hold === "loop") return { ...state, looping: event.on };
      return { ...state, suspended: Math.max(0, state.suspended + (event.on ? 1 : -1)) };
    case "endPending":
      return { ...state, endPending: event.pending };
  }
}

/** What the controller asks of a registered virtualizer. */
export interface FollowVirtualizer {
  /** Scroll to the end; `onSettled(reached)` when the command ends, either way. */
  scrollToEnd: (onSettled: (reached: boolean) => void) => void;
  cancelScroll: () => void;
  /** Whether the virtualizer's own end pins may run. */
  setGate: (open: boolean) => void;
}

/** What the app asked the controller to do, as a probe hears it. */
export type FollowRequest = "send" | "jumpToLatest" | "detach" | "suspend" | "release" | "pinNow";

/** Hears the controller's decisions and their reasons (scroll diagnostics). */
export interface FollowProbe {
  /** Following or the gate changed, by `event`; `distance` from the end after it. */
  transition: (
    event: FollowEvent,
    before: FollowState,
    after: FollowState,
    distance: number,
  ) => void;
  request: (request: FollowRequest) => void;
  /** Its resize observer delivered. */
  resized: () => void;
  pinned: (via: "end-command" | "write") => void;
}

export interface FollowSnapshot {
  following: boolean;
  /** Not following, or not yet at the end: Jump to latest has somewhere to go. */
  showJumpToLatest: boolean;
}

/** Input stays one gesture until `scrollend`, or until the pane has been quiet this long. */
export const GESTURE_QUIET_MS = 150;
/** An end command that settles short of the end, with no reader input since, is reissued this often. */
export const END_RETRIES = 3;
/**
 * End commands settling short at the same spot, with the same range and no
 * input between them, this many times in a row stop pins until the range
 * changes, the reader acts or Jump to latest: something outside the transcript
 * keeps moving the pane back, and fighting it makes the view flip.
 */
export const SHORT_SETTLES = END_RETRIES + 1;
/** The same shrink at the end this many times in a row stops pins until the content changes otherwise. */
export const LOOP_PINS = 3;
/** Shrinks further apart than this are separate changes, not a loop. */
export const LOOP_WINDOW_MS = 500;
/** A loop hold is lifted for one more pin once the content has been still this long. */
export const LOOP_RETRY_MS = 500;

/** Space on these activates them instead of scrolling. */
const SPACE_TAKERS =
  'button, a[href], summary, input, select, textarea, [contenteditable], [role="button"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="link"]';

const KEY_INTENTS: Record<string, FollowIntent> = {
  ArrowDown: "down",
  PageDown: "down",
  End: "down",
  ArrowUp: "up",
  PageUp: "up",
  Home: "up",
  Tab: "other",
};

/**
 * How a key press scrolls the pane `el`, or null when it does not: keys scroll
 * the pane when focus is in it, or on the page after a click in it.
 */
export function keyScrollIntent(
  event: KeyboardEvent,
  el: HTMLElement,
  pointerInPane: boolean,
): FollowIntent | null {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return null;
  if (isEditableTarget(event.target)) return null;
  // Shift with anything but Space extends a selection instead of scrolling.
  if (event.shiftKey && event.key !== " ") return null;
  if (event.key === " " && event.target instanceof Element && event.target.closest(SPACE_TAKERS))
    return null;
  const target = event.target instanceof Node ? event.target : null;
  const doc = el.ownerDocument;
  const inPane = target !== null && el.contains(target);
  if (!inPane && !(pointerInPane && (target === doc.body || target === doc))) return null;
  return event.key === " " ? (event.shiftKey ? "up" : "down") : (KEY_INTENTS[event.key] ?? null);
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

/** True when an element between the target and the pane would take the move itself. */
export function nestedScrollerTakes(
  target: EventTarget | null,
  scrollEl: HTMLElement,
  intent: FollowIntent,
): boolean {
  if (intent === "other") return false;
  for (let node = target instanceof Element ? target : null; node && node !== scrollEl;) {
    if (node instanceof HTMLElement) {
      const { overflowY } = getComputedStyle(node);
      if (overflowY === "auto" || overflowY === "scroll") {
        const room =
          intent === "up" ? node.scrollTop : node.scrollHeight - node.clientHeight - node.scrollTop;
        if (room > AT_END_PX) return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

export class TranscriptFollow {
  private state: FollowState = INITIAL_FOLLOW_STATE;
  private el: HTMLElement | null = null;
  private virtualizer: FollowVirtualizer | null = null;
  private publishedGate: boolean | null = null;
  private listeners = new Set<() => void>();
  private snapshot: FollowSnapshot = { following: true, showJumpToLatest: false };
  private touching = false;
  /** A direct gesture (finger, pane scrollbar) until the pane is quiet. */
  private direct = false;
  private pointerDown = false;
  private pointerInPane = false;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  /** The scroll range at the previous scroll event, and the lowest seen since. */
  private rangeAtScroll = 0;
  private lowestRange = 0;
  /** Numbers our end commands, so a superseded one's settle is ignored. */
  private endCommand = 0;
  private endRetries = 0;
  /** The end the content keeps shrinking away from, the end it shrinks to, and how many times in a row. */
  private undoneEnd: number | null = null;
  private undoneTo: number | null = null;
  private undoneAt = 0;
  private loopRetried = false;
  private retriedAt = 0;
  private loopTimer: ReturnType<typeof setTimeout> | null = null;
  private undonePins = 0;
  /** Where the last end command settled short (range and scrollTop), and how many times in a row. */
  private shortLanding: { range: number; top: number } | null = null;
  private shortSettles = 0;
  /** Which detector holds pins (the `looping` hold): repeated shrinks, repeated short settles. */
  private undoneHeld = false;
  /** The end a virtualizer write moved a following pane up to, before the shrink was laid out. */
  private shrinkWritten: number | null = null;
  private shortHeld = false;
  /** The scroll range at the previous resize. */
  private resizedRange = 0;
  private probe: FollowProbe | null = null;

  get following(): boolean {
    return this.state.following;
  }

  getState(): FollowState {
    return this.state;
  }

  getSnapshot = (): FollowSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Pins go through this virtualizer, and its end pins follow the gate, until the returned function runs. */
  registerVirtualizer(virtualizer: FollowVirtualizer): () => void {
    this.virtualizer = virtualizer;
    this.publishedGate = gateOpen(this.state);
    virtualizer.setGate(this.publishedGate);
    return () => {
      if (this.virtualizer !== virtualizer) return;
      this.virtualizer = null;
      this.endCommand += 1;
      this.dispatch({ type: "endPending", pending: false });
    };
  }

  /** Report decisions to `probe` until the returned function runs. */
  setProbe(probe: FollowProbe): () => void {
    this.probe = probe;
    return () => {
      if (this.probe === probe) this.probe = null;
    };
  }

  /** Follow the end again and go there now: Jump to latest. */
  jumpToLatest = (): void => {
    this.probe?.request("jumpToLatest");
    this.dispatch({ type: "follow" });
    // A fling still running is no longer the reader's direction.
    if (!this.touching) this.direct = false;
    this.clearLoop();
    this.endRetries = END_RETRIES;
    // Through the virtualizer even at the DOM end: rows near the end may still be estimates.
    if (gateOpen(this.state)) this.pin();
    this.publish();
  };

  /** A message or command was sent: follow its reply, before its row renders. */
  onSend = (): void => {
    this.probe?.request("send");
    this.jumpToLatest();
  };

  /**
   * The virtualizer wrote the pane's position: its scroll event is not the
   * reader's move. Moving a following pane up from the end, it follows content
   * that shrank there before the browser lays the shrink out, which is the
   * shrink the resize observer would otherwise report: count it the same way,
   * unless the layout already shows the shrink (the observer counted it).
   */
  virtualizerWrote = (): void => {
    const el = this.el;
    if (!el) return;
    const top = el.scrollTop;
    const from = this.state.lastTop;
    const range = this.range();
    if (
      this.state.following &&
      top < from - 0.5 &&
      top < range - 0.5 &&
      from >= range - AT_END_PX
    ) {
      this.noteUndonePin(from, top);
      this.shrinkWritten = top;
    }
    this.dispatch({ type: "wrote", top });
  };

  /** Stop following before the app moves the reader somewhere else. */
  detach = (): void => {
    this.probe?.request("detach");
    this.dispatch({ type: "detach" });
    this.cancelScroll();
    this.publish();
  };

  /** Pin now, in this task, when the gate is open and the pane is short of the end. */
  pinNow = (): void => {
    this.probe?.request("pinNow");
    this.reconcile();
    this.publish();
  };

  /** The app's scrollbar thumb moved the pane this way. */
  thumbDrag = (direction: "up" | "down"): void => this.onInput(direction, null);

  /** The app pins the pane itself (a drawer drag): no pins, and its moves are not the reader's. */
  suspend = (): (() => void) => {
    this.probe?.request("suspend");
    this.dispatch({ type: "hold", hold: "suspend", on: true });
    this.cancelScroll();
    this.publish();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.probe?.request("release");
      this.dispatch({ type: "hold", hold: "suspend", on: false });
      if (this.el) this.dispatch({ type: "wrote", top: this.el.scrollTop });
      this.reconcile();
      this.publish();
    };
  };

  /** Drop a pending virtualizer scroll, and forget it: the reader or the app takes over. */
  cancelScroll = (): void => {
    if (!this.virtualizer) return;
    this.endCommand += 1;
    if (this.state.endPending) this.dispatch({ type: "endPending", pending: false });
    this.virtualizer.cancelScroll();
  };

  /** Listen to the scroll element and its content. Returns the teardown. */
  attach(el: HTMLElement, content: HTMLElement): () => void {
    this.el = el;
    this.state = { ...this.state, lastTop: el.scrollTop };
    this.resetRange();
    this.resizedRange = this.rangeAtScroll;
    const doc = el.ownerDocument;
    const onWheel = (event: WheelEvent) => {
      // Ctrl+wheel (and a trackpad pinch) zooms the page instead of scrolling it.
      if (event.deltaY === 0 || event.ctrlKey) return;
      this.onInput(event.deltaY > 0 ? "down" : "up", event.target);
    };
    // Only a finger on the pane is a gesture on it, not a tap on Send or Jump to latest.
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length > 0 || !this.touching) return;
      this.touching = false;
      // A finger that rested before lifting leaves no scroll to end its gesture.
      this.armQuiet();
    };
    const onTouchStart = (event: TouchEvent) => {
      this.touching = true;
      this.direct = true;
      // A finger lifting from a row a render removed reaches neither the pane nor the page.
      for (const type of ["touchend", "touchcancel"])
        event.target?.addEventListener(type, onTouchEnd as EventListener, { once: true });
      this.onInput("other", event.target);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const intent = keyScrollIntent(event, el, this.pointerInPane);
      if (intent) this.onInput(intent, event.target);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      this.pointerInPane = target !== null && el.contains(target);
      this.pointerDown = true;
      // The pane's own scrollbar, or a middle-button autoscroll.
      if (target === el || (this.pointerInPane && event.button === 1)) {
        this.direct = true;
        this.onInput("other", target);
      }
      this.updateSelecting();
    };
    const onPointerUp = () => {
      this.pointerDown = false;
      if (this.direct && !this.touching) this.armQuiet();
      this.updateSelecting();
    };
    const onSelectionChange = () => this.updateSelecting();
    const onScrollEnd = () => this.quiet();
    const onScroll = () => this.onScroll();
    const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
      [el, "scroll", onScroll, { passive: true }],
      [el, "scrollend", onScrollEnd, { passive: true }],
      [el, "wheel", onWheel as EventListener, { passive: true }],
      [el, "touchstart", onTouchStart as EventListener, { passive: true }],
      // The finger can lift outside the pane, or on a node a render removed.
      [el, "touchend", onTouchEnd as EventListener, { passive: true, capture: true }],
      [el, "touchcancel", onTouchEnd as EventListener, { passive: true, capture: true }],
      [doc, "touchend", onTouchEnd as EventListener, { passive: true, capture: true }],
      [doc, "touchcancel", onTouchEnd as EventListener, { passive: true, capture: true }],
      // Bubbling, so a key a widget in the pane handles (preventDefault) does not count.
      [doc, "keydown", onKeyDown as EventListener, {}],
      [doc, "pointerdown", onPointerDown as EventListener, { capture: true }],
      [doc, "pointerup", onPointerUp, { capture: true }],
      [doc, "pointercancel", onPointerUp, { capture: true }],
      [doc, "selectionchange", onSelectionChange, {}],
    ];
    for (const [target, type, listener, options] of listeners)
      target.addEventListener(type, listener, options);
    // After layout, before paint: the viewport, and content the virtualizer does not measure.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.onResize());
    observer?.observe(el);
    // Border box: a padding change moves the content without resizing its box.
    observer?.observe(content, { box: "border-box" });
    // A Jump to latest before the element attached had nothing to move.
    this.reconcile();
    this.publish();
    return () => {
      for (const [target, type, listener, options] of listeners)
        target.removeEventListener(type, listener, options);
      observer?.disconnect();
      if (this.quietTimer !== null) clearTimeout(this.quietTimer);
      this.quietTimer = null;
      if (this.loopTimer !== null) clearTimeout(this.loopTimer);
      this.loopTimer = null;
      if (this.el === el) this.el = null;
    };
  }

  private range(): number {
    const el = this.el;
    return el ? Math.max(0, el.scrollHeight - el.clientHeight) : 0;
  }

  private resetRange(): void {
    this.rangeAtScroll = this.range();
    this.lowestRange = this.rangeAtScroll;
  }

  private distance(): number {
    return this.el ? Math.max(0, this.range() - this.el.scrollTop) : 0;
  }

  private dispatch(event: FollowEvent): void {
    const before = this.state;
    this.state = nextFollow(before, event);
    if (
      this.probe &&
      (before.following !== this.state.following ||
        before.endPending !== this.state.endPending ||
        gateOpen(before) !== gateOpen(this.state))
    )
      this.probe.transition(event, before, this.state, this.distance());
    // In the same task as the change, so no pin the virtualizer decides later reads a stale gate.
    const open = gateOpen(this.state);
    if (this.virtualizer && this.publishedGate !== open) {
      this.publishedGate = open;
      this.virtualizer.setGate(open);
    }
  }

  private publish(): void {
    const following = this.state.following;
    const showJumpToLatest = !following || this.distance() > AT_END_PX;
    if (
      this.snapshot.following === following &&
      this.snapshot.showJumpToLatest === showJumpToLatest
    )
      return;
    this.snapshot = { following, showJumpToLatest };
    for (const listener of this.listeners) listener();
  }

  /** The gesture is over: forget its direction, and finish a pin it interrupted. */
  private quiet(): void {
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    // A resting finger or a held scrollbar keeps its gesture.
    if (this.touching || (this.direct && this.pointerDown)) return;
    this.direct = false;
    this.dispatch({ type: "quiet" });
    this.reconcile();
    this.publish();
  }

  private armQuiet(): void {
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => this.quiet(), GESTURE_QUIET_MS);
  }

  private clearLoop(): void {
    this.clearUndone();
    this.clearShort();
  }

  /** Forget the repeated shrinks, and lift their hold. */
  private clearUndone(): void {
    this.undoneEnd = null;
    this.undoneTo = null;
    this.undonePins = 0;
    this.loopRetried = false;
    if (this.loopTimer !== null) clearTimeout(this.loopTimer);
    this.loopTimer = null;
    this.undoneHeld = false;
    this.syncLoopHold();
  }

  /** Forget the repeated short settles, and lift their hold. */
  private clearShort(): void {
    this.shortLanding = null;
    this.shortSettles = 0;
    this.shortHeld = false;
    this.syncLoopHold();
  }

  /** Pins wait while either detector holds them. */
  private syncLoopHold(): void {
    const on = this.undoneHeld || this.shortHeld;
    if (this.state.looping !== on) this.dispatch({ type: "hold", hold: "loop", on });
  }

  private onInput(intent: FollowIntent, target: EventTarget | null): void {
    const el = this.el;
    if (!el || nestedScrollerTakes(target, el, intent)) return;
    const wasFollowing = this.state.following;
    // Following, a shrink seen now is a clamp whose scroll event is on its way;
    // escaped, a shrink before this input is not what its move runs into.
    if (wasFollowing) this.lowestRange = Math.min(this.lowestRange, this.range());
    else this.resetRange();
    // The gesture starts where the pane is now, also after a write whose scroll event is on its way.
    this.dispatch({ type: "wrote", top: el.scrollTop });
    this.clearLoop();
    this.dispatch({
      type: "input",
      intent,
      distance: this.distance(),
      canScrollUp: el.scrollTop > 0,
    });
    // The reader's input takes over from any scroll still on its way.
    this.cancelScroll();
    this.armQuiet();
    if (!wasFollowing && this.state.following) this.reconcile();
    this.publish();
  }

  private onScroll(): void {
    const el = this.el;
    if (!el) return;
    const range = this.range();
    const lowest = Math.min(this.lowestRange, range);
    const clampTo = lowest < this.rangeAtScroll - 0.5 ? lowest : null;
    const wasFollowing = this.state.following;
    this.dispatch({
      type: "scroll",
      top: el.scrollTop,
      distance: this.distance(),
      clampTo,
      direct: this.direct,
    });
    this.rangeAtScroll = range;
    this.lowestRange = range;
    if (wasFollowing && !this.state.following) this.cancelScroll();
    else if (this.state.following) {
      // Following but short of the end: growth whose resize is still on its way.
      this.reconcile();
    }
    if (this.state.intent !== null) this.armQuiet();
    this.publish();
  }

  private onResize(): void {
    this.probe?.resized();
    const el = this.el;
    const range = this.range();
    // The content shrank under the pane at its end and took the end with it,
    // unless the virtualizer's write already counted this shrink.
    const written = this.shrinkWritten;
    if (Math.abs(range - this.resizedRange) > 0.5) this.shrinkWritten = null;
    if (
      el &&
      this.state.following &&
      range < this.resizedRange - 0.5 &&
      el.scrollTop >= range - AT_END_PX &&
      !(written !== null && Math.abs(range - written) <= AT_END_PX)
    )
      this.noteUndonePin(this.resizedRange, range);
    this.resizedRange = range;
    if (this.undoneHeld && this.loopTimer !== null) this.armLoopRetry();
    // A shrink that left the pane short of its new end did not clamp it.
    if (el && el.scrollTop < this.range() - AT_END_PX) this.resetRange();
    else this.lowestRange = Math.min(this.lowestRange, this.range());
    this.reconcile();
    this.publish();
  }

  private updateSelecting(): void {
    const el = this.el;
    let selecting = false;
    if (el && this.pointerDown) {
      const selection = el.ownerDocument.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
        const common = selection.getRangeAt(0).commonAncestorContainer;
        selecting = common.contains(el) || el.contains(common);
      }
    }
    if (selecting === this.state.selecting) return;
    this.dispatch({ type: "hold", hold: "select", on: selecting });
    // A pending virtualizer scroll would drag the selection with it.
    if (selecting) this.cancelScroll();
    else this.reconcile();
    this.publish();
  }

  /**
   * Content whose height follows the position shrinks each time the pane
   * reaches the same end and grows back once it leaves: stop pinning it.
   */
  private noteUndonePin(end: number, clampTo: number): void {
    const now = performance.now();
    const samePair =
      this.undoneEnd !== null &&
      this.undoneTo !== null &&
      Math.abs(end - this.undoneEnd) <= AT_END_PX &&
      Math.abs(clampTo - this.undoneTo) <= AT_END_PX;
    const again = samePair && now - this.undoneAt <= LOOP_WINDOW_MS;
    this.undoneEnd = end;
    this.undoneTo = clampTo;
    this.undoneAt = now;
    this.undonePins = again ? this.undonePins + 1 : 1;
    if (this.undoneHeld) return;
    // A retry that held past the window ended that loop; a later shrink starts afresh.
    if (this.loopRetried && now - this.retriedAt > LOOP_WINDOW_MS) this.loopRetried = false;
    // After one retry, the same shrink holds again for good (until the content moves on).
    if (this.undonePins < LOOP_PINS && !(this.loopRetried && samePair)) return;
    this.undoneHeld = true;
    this.syncLoopHold();
    // An end command still running would keep chasing the end.
    this.cancelScroll();
    if (!this.loopRetried) this.armLoopRetry();
  }

  /** Count an end command that settled short; true when that holds pins (see `SHORT_SETTLES`). */
  private noteShortSettle(): boolean {
    const el = this.el;
    if (!el) return false;
    const landing = { range: this.range(), top: el.scrollTop };
    const previous = this.shortLanding;
    const same =
      previous !== null &&
      Math.abs(landing.range - previous.range) <= AT_END_PX &&
      Math.abs(landing.top - previous.top) <= AT_END_PX;
    this.shortSettles = same ? this.shortSettles + 1 : 1;
    this.shortLanding = landing;
    if (this.shortSettles < SHORT_SETTLES) return false;
    this.shortHeld = true;
    this.syncLoopHold();
    return true;
  }

  /** Content that toggled quickly and then stayed still gets one more pin. */
  private armLoopRetry(): void {
    if (this.loopTimer !== null) clearTimeout(this.loopTimer);
    this.loopTimer = setTimeout(() => {
      this.loopTimer = null;
      this.loopRetried = true;
      this.retriedAt = performance.now();
      this.undoneHeld = false;
      this.syncLoopHold();
      this.reconcile();
      this.publish();
    }, LOOP_RETRY_MS);
  }

  /** Pin when the gate is open, the pane is short of the end and no end command is on its way. */
  private reconcile(): void {
    // Content at any height but the two it alternates between has moved on.
    const range = this.range();
    if (
      this.undoneEnd !== null &&
      Math.abs(range - this.undoneEnd) > AT_END_PX &&
      Math.abs(range - this.undoneTo!) > AT_END_PX
    )
      this.clearUndone();
    // So has content whose end commands kept settling short at one range.
    if (this.shortLanding !== null && Math.abs(range - this.shortLanding.range) > AT_END_PX)
      this.clearShort();
    if (!this.el || !gateOpen(this.state) || this.state.endPending) return;
    if (this.distance() <= AT_END_PX) return;
    this.endRetries = END_RETRIES;
    this.pin();
  }

  /** One end command at a time: the virtualizer retargets it as the end moves. */
  private pin(): void {
    const el = this.el;
    if (!el) return;
    const virtualizer = this.virtualizer;
    this.probe?.pinned(virtualizer ? "end-command" : "write");
    if (!virtualizer) {
      el.scrollTop = this.range();
      this.dispatch({ type: "wrote", top: el.scrollTop });
      return;
    }
    const command = ++this.endCommand;
    this.dispatch({ type: "endPending", pending: true });
    virtualizer.scrollToEnd((reached) => {
      // Input and cancels supersede the command, so this one had none since it started.
      if (command !== this.endCommand) return;
      this.dispatch({ type: "endPending", pending: false });
      if (reached) this.clearShort();
      else if (this.noteShortSettle()) {
        this.publish();
        return;
      }
      // Retired short of the end (a clamp read as external, a safety valve):
      // go again, a bounded number of times.
      if (!reached && this.endRetries > 0) {
        this.endRetries -= 1;
        if (gateOpen(this.state) && this.distance() > AT_END_PX) this.pin();
      }
      this.publish();
    });
    // Its first write lands now; its scroll event comes later.
    if (command === this.endCommand) this.dispatch({ type: "wrote", top: el.scrollTop });
  }
}

/** The transcript's scroll element and its follow controller. */
export interface TranscriptScroll {
  el: HTMLElement | null;
  follow: TranscriptFollow;
}

/** The scroll element and controller as lifted to the page, once the element exists. */
export interface ConversationScroller {
  el: HTMLElement;
  follow: TranscriptFollow;
}

export const TranscriptScrollContext = createContext<TranscriptScroll | null>(null);

/** The transcript's scroll context, or null outside a conversation (tests, previews). */
export function useTranscriptScroll(): TranscriptScroll | null {
  return useContext(TranscriptScrollContext);
}

const NOT_FOLLOWING: FollowSnapshot = { following: false, showJumpToLatest: false };
const noSubscription = () => () => {};

/** Re-renders when following or Jump to latest's visibility changes. */
export function useFollowSnapshot(follow: TranscriptFollow | null | undefined): FollowSnapshot {
  return useSyncExternalStore(
    follow?.subscribe ?? noSubscription,
    follow ? follow.getSnapshot : () => NOT_FOLLOWING,
  );
}

// For scroll helpers outside React (message navigation, deep links).
let activeFollow: TranscriptFollow | null = null;

/** Make `follow` the one `detachActiveTranscript` reaches. Returns the undo. */
export function setActiveTranscriptFollow(follow: TranscriptFollow): () => void {
  activeFollow = follow;
  return () => {
    if (activeFollow === follow) activeFollow = null;
  };
}

/** Stop the open transcript following before moving its reader. No-op without one. */
export function detachActiveTranscript(): void {
  activeFollow?.detach();
}

// Keeps an anchored popover inside the part of the screen a phone's on-screen
// keyboard leaves visible. iOS does not shrink the layout viewport for the
// keyboard, so a popover placed against it can end up under the keyboard.

import { useEffect, useState, type CSSProperties } from "react";
import { useIOSNativeKeyboardInset } from "@/hooks/useIOSNativeKeyboardInset";

/** Below this, a shorter visible area is browser chrome, not a keyboard. */
const KEYBOARD_MIN_HEIGHT_PX = 80;
/** Room kept between the popover and the keyboard or the top of the screen. */
export const POPOVER_KEYBOARD_MARGIN_PX = 8;
/** The element Radix's popper positions around a popover's content. */
const POPPER_WRAPPER_SELECTOR = "[data-radix-popper-content-wrapper]";

/** The visible band, in the client coordinates `getBoundingClientRect` reports. */
export interface VisibleBand {
  top: number;
  bottom: number;
  /** Keyboard above the visual viewport's bottom, which the popper does not already avoid. */
  belowViewport: number;
}

/** Whether client coordinates are relative to the visual viewport (WebKit), as floating-ui decides. */
export function clientRectsFollowVisualViewport(): boolean {
  return typeof CSS !== "undefined" && !!CSS.supports?.("-webkit-backdrop-filter", "none");
}

/**
 * The band the keyboard leaves visible: the visual viewport (which shrinks
 * in mobile Safari), cut further by the keyboard inset the iOS shell
 * reports. `null` when no keyboard covers part of the layout.
 */
export function keyboardVisibleBand(
  layoutHeight: number,
  viewport: { offsetTop: number; height: number } | null,
  nativeInset: number,
  clientIsVisual: boolean,
): VisibleBand | null {
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportBottom = viewport ? viewportTop + viewport.height : layoutHeight;
  const bottom = Math.min(viewportBottom, layoutHeight - nativeInset);
  if (layoutHeight - (bottom - viewportTop) < KEYBOARD_MIN_HEIGHT_PX) return null;
  const origin = clientIsVisual ? viewportTop : 0;
  return {
    top: Math.round(viewportTop - origin),
    bottom: Math.round(bottom - origin),
    belowViewport: Math.round(viewportBottom - bottom),
  };
}

/**
 * How far to move a popover at `rect` vertically (negative is up) so it sits
 * inside `band` with `margin` to spare. One taller than the band keeps its
 * bottom, where a reply box sits, in view.
 */
export function popoverShiftIntoBand(
  rect: { top: number; bottom: number },
  band: Pick<VisibleBand, "top" | "bottom">,
  margin: number,
): number {
  const roomBelow = band.bottom - margin - rect.bottom;
  if (roomBelow < 0) return Math.round(roomBelow);
  const overTop = band.top + margin - rect.top;
  if (overTop > 0) return Math.round(Math.min(overTop, roomBelow));
  return 0;
}

/**
 * While `open` and a keyboard covers part of the screen, props for a Radix
 * popover's content: a height cap that fits the visible band (as
 * `--popover-visible-height`, for the content's own `max-h`) and collision
 * padding for keyboard the visual viewport does not exclude (the iOS shell's).
 * Put `markerRef` on any element inside the content: the hook also moves the
 * positioned wrapper into the band, even when its anchor sits under the keyboard.
 */
export function usePopoverAboveKeyboard(open: boolean): {
  markerRef: (element: HTMLElement | null) => void;
  style: CSSProperties | undefined;
  collisionPadding: { bottom: number } | undefined;
} {
  const nativeInset = useIOSNativeKeyboardInset(open);
  const [marker, setMarker] = useState<HTMLElement | null>(null);
  const [band, setBand] = useState<VisibleBand | null>(null);

  useEffect(() => {
    if (!open) {
      setBand(null);
      return;
    }
    const viewport = window.visualViewport ?? null;
    const sync = () => {
      const next = keyboardVisibleBand(
        window.innerHeight,
        viewport,
        nativeInset,
        clientRectsFollowVisualViewport(),
      );
      setBand((current) =>
        current?.top === next?.top &&
        current?.bottom === next?.bottom &&
        current?.belowViewport === next?.belowViewport
          ? current
          : next,
      );
    };
    sync();
    viewport?.addEventListener("resize", sync);
    viewport?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    return () => {
      viewport?.removeEventListener("resize", sync);
      viewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
    };
  }, [open, nativeInset]);

  useEffect(() => {
    if (band === null || marker === null) return;
    // Move the popper's wrapper rather than the content: on phones the card's
    // glass background sits beside the content in that wrapper.
    const placed =
      marker.closest<HTMLElement>(POPPER_WRAPPER_SELECTOR) ?? marker.parentElement ?? marker;
    let applied = 0;
    let frame = 0;
    // The popper positions its wrapper asynchronously (scrolls, resizes, flips),
    // so follow it each frame while the keyboard is up.
    const follow = () => {
      const rect = placed.getBoundingClientRect();
      const next = popoverShiftIntoBand(
        { top: rect.top - applied, bottom: rect.bottom - applied },
        band,
        POPOVER_KEYBOARD_MARGIN_PX,
      );
      if (next !== applied) {
        applied = next;
        placed.style.translate = next === 0 ? "" : `0 ${next}px`;
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      placed.style.translate = "";
    };
  }, [band, marker]);

  const style =
    band === null
      ? undefined
      : ({
          "--popover-visible-height": `${band.bottom - band.top - 2 * POPOVER_KEYBOARD_MARGIN_PX}px`,
        } as CSSProperties);
  return {
    markerRef: setMarker,
    style,
    collisionPadding:
      band === null || band.belowViewport === 0 ? undefined : { bottom: band.belowViewport },
  };
}

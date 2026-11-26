import { useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent } from "react";
import { useIOSNativeKeyboardInset } from "@/hooks/useIOSNativeKeyboardInset";

/**
 * The iOS shell keeps the page full height under its keyboard, so a sheet
 * docked to the bottom edge ends up under it. While `active`, props for the
 * sheet that stand it on the keyboard and keep the field being typed in it in
 * view as the sheet moves and its height cap shrinks.
 */
export function useSheetAboveKeyboard(active: boolean): {
  style: CSSProperties | undefined;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
} {
  const keyboardInset = useIOSNativeKeyboardInset(active);
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (keyboardInset === 0 || sheet === null) return;
    const reveal = () => {
      const field = focused.current;
      if (field !== null && field === document.activeElement) {
        field.scrollIntoView?.({ block: "nearest" });
      }
    };
    reveal();
    // The shell publishes the sheet's height cap a frame after the inset: follow the sheet's resizes.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [keyboardInset, sheet]);
  return {
    style: keyboardInset > 0 ? { bottom: keyboardInset, paddingBottom: "1rem" } : undefined,
    onFocus: (event) => {
      setSheet(event.currentTarget);
      // Focus in a popover opened from the sheet bubbles here too; only the sheet's own counts.
      focused.current = event.currentTarget.contains(event.target) ? event.target : null;
    },
  };
}

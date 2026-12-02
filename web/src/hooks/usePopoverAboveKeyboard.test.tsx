import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  keyboardVisibleBand,
  popoverShiftIntoBand,
  usePopoverAboveKeyboard,
} from "./usePopoverAboveKeyboard";

describe("keyboardVisibleBand", () => {
  it("is null while no keyboard covers the layout", () => {
    expect(keyboardVisibleBand(844, { offsetTop: 0, height: 844 }, 0, true)).toBeNull();
    // Browser chrome showing or hiding is not a keyboard.
    expect(keyboardVisibleBand(844, { offsetTop: 0, height: 790 }, 0, true)).toBeNull();
  });

  it("follows the visual viewport, in the client coordinates of the engine", () => {
    expect(keyboardVisibleBand(844, { offsetTop: 0, height: 480 }, 0, true)).toEqual({
      top: 0,
      bottom: 480,
      belowViewport: 0,
    });
    // A panned WebKit viewport is the client origin; elsewhere the layout is.
    expect(keyboardVisibleBand(844, { offsetTop: 200, height: 480 }, 0, true)).toEqual({
      top: 0,
      bottom: 480,
      belowViewport: 0,
    });
    expect(keyboardVisibleBand(844, { offsetTop: 200, height: 480 }, 0, false)).toEqual({
      top: 200,
      bottom: 680,
      belowViewport: 0,
    });
  });

  it("takes the keyboard the iOS shell reports when WebKit's viewport stays full", () => {
    expect(keyboardVisibleBand(844, { offsetTop: 0, height: 844 }, 336, true)).toEqual({
      top: 0,
      bottom: 508,
      belowViewport: 336,
    });
  });

  it("counts a keyboard the shrunk viewport already excludes once", () => {
    expect(keyboardVisibleBand(844, { offsetTop: 0, height: 480 }, 364, true)).toEqual({
      top: 0,
      bottom: 480,
      belowViewport: 0,
    });
  });
});

describe("popoverShiftIntoBand", () => {
  const band = { top: 0, bottom: 500 };

  it("leaves a popover that fits alone", () => {
    expect(popoverShiftIntoBand({ top: 100, bottom: 400 }, band, 8)).toBe(0);
  });

  it("lifts a popover whose bottom is under the keyboard", () => {
    expect(popoverShiftIntoBand({ top: 300, bottom: 700 }, band, 8)).toBe(-208);
  });

  it("lifts a popover placed above an anchor the keyboard covers", () => {
    expect(popoverShiftIntoBand({ top: 560, bottom: 800 }, band, 8)).toBe(-308);
  });

  it("brings a popover above a panned viewport down, but not past its bottom", () => {
    expect(popoverShiftIntoBand({ top: 50, bottom: 250 }, { top: 200, bottom: 680 }, 8)).toBe(158);
    expect(popoverShiftIntoBand({ top: 50, bottom: 660 }, { top: 200, bottom: 680 }, 8)).toBe(12);
  });

  it("keeps the bottom in view for a popover taller than the band", () => {
    expect(popoverShiftIntoBand({ top: -50, bottom: 600 }, band, 8)).toBe(-108);
  });
});

describe("usePopoverAboveKeyboard", () => {
  let viewport: EventTarget & { height: number; offsetTop: number };
  let frames: FrameRequestCallback[];

  beforeEach(() => {
    vi.stubGlobal("innerHeight", 844);
    viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    vi.stubGlobal("visualViewport", viewport);
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function openPopoverAt(rect: { top: number; bottom: number }) {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-radix-popper-content-wrapper", "");
    wrapper.getBoundingClientRect = () => ({ ...rect }) as DOMRect;
    const marker = document.createElement("span");
    wrapper.appendChild(marker);
    const hook = renderHook(() => usePopoverAboveKeyboard(true));
    act(() => hook.result.current.markerRef(marker));
    return { hook, wrapper };
  }

  it("leaves the popover alone until a keyboard rises, then fits and lifts it", () => {
    vi.stubGlobal("CSS", { supports: () => true });
    const { hook, wrapper } = openPopoverAt({ top: 400, bottom: 800 });
    expect(hook.result.current.style).toBeUndefined();

    act(() => {
      viewport.height = 480;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(hook.result.current.style).toEqual({ "--popover-visible-height": "464px" });
    // The wrapper moves, so the glass background beside the content moves with it.
    expect(wrapper.style.translate).toBe("0 -328px");
    expect(hook.result.current.collisionPadding).toBeUndefined();

    act(() => {
      viewport.height = 844;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(hook.result.current.style).toBeUndefined();
    expect(wrapper.style.translate).toBe("");
  });

  it("measures the wrapper without its own shift on later frames", () => {
    vi.stubGlobal("CSS", { supports: () => true });
    const { wrapper } = openPopoverAt({ top: 400, bottom: 800 });
    act(() => {
      viewport.height = 480;
      viewport.dispatchEvent(new Event("resize"));
    });
    // The browser now reports the moved rect; the shift must hold, not grow.
    wrapper.getBoundingClientRect = () => ({ top: 72, bottom: 472 }) as DOMRect;
    act(() => frames.at(-1)?.(0));
    expect(wrapper.style.translate).toBe("0 -328px");
  });

  it("leaves a card that fits a panned WebKit viewport where it is", () => {
    vi.stubGlobal("CSS", { supports: () => true });
    const { hook, wrapper } = openPopoverAt({ top: 100, bottom: 450 });
    act(() => {
      Object.assign(viewport, { height: 480, offsetTop: 200 });
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(hook.result.current.style).toMatchObject({ "--popover-visible-height": "464px" });
    expect(wrapper.style.translate).toBe("");
  });
});

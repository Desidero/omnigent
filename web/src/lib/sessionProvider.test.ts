import { describe, expect, it } from "vitest";
import type { HostProvider } from "@/hooks/useHostProviders";
import { resolveSessionProvider } from "./sessionProvider";

const MAX1: HostProvider = {
  name: "max1",
  kind: "subscription",
  label: "a",
  default: true,
  ready: true,
};
const MAX2: HostProvider = { ...MAX1, name: "max2", label: "b", default: false };

const base = { userPick: undefined, projectProvider: undefined, accountsApply: true };

describe("resolveSessionProvider", () => {
  it("runs on the host default with no pick and no project account", () => {
    expect(resolveSessionProvider({ ...base, providers: [MAX1, MAX2] })).toEqual({
      override: null,
      fallback: null,
    });
  });

  it("uses the project's account when the host lists it", () => {
    expect(
      resolveSessionProvider({ ...base, projectProvider: "max2", providers: [MAX1, MAX2] }),
    ).toEqual({ override: "max2", fallback: null });
  });

  it.each([{ projectProvider: "max1" }, { userPick: "max1" }])(
    "keeps a named account that is the host default today: %o",
    (choice) => {
      expect(resolveSessionProvider({ ...base, ...choice, providers: [MAX1, MAX2] })).toEqual({
        override: "max1",
        fallback: null,
      });
    },
  );

  it("keeps the user's pick when the host lists it as unusable, for the host to refuse", () => {
    expect(
      resolveSessionProvider({
        ...base,
        userPick: "max2",
        providers: [MAX1, { ...MAX2, ready: false }],
      }),
    ).toEqual({ override: "max2", fallback: null });
  });

  it("says so when the user's pick isn't offered by the host or harness chosen since", () => {
    const choice = resolveSessionProvider({ ...base, userPick: "max2", providers: [MAX1] });
    expect(choice.override).toBeNull();
    expect(choice.fallback).toMatch(/^Account "max2" isn't available for this harness/);
  });

  it("lets the user's pick win over the project's account", () => {
    expect(
      resolveSessionProvider({
        ...base,
        userPick: null,
        projectProvider: "max2",
        providers: [MAX1, MAX2],
      }),
    ).toEqual({ override: null, fallback: null });
  });

  it("falls back with a reason when the host can't run the harness on it", () => {
    const choice = resolveSessionProvider({
      ...base,
      projectProvider: "codex-alt",
      providers: [MAX1, MAX2],
    });
    expect(choice.override).toBeNull();
    expect(choice.fallback).toMatch(/"codex-alt" isn't available for this harness/);
  });

  it("falls back with a reason when the account is not signed in", () => {
    const choice = resolveSessionProvider({
      ...base,
      projectProvider: "max2",
      providers: [MAX1, { ...MAX2, ready: false }],
    });
    expect(choice.override).toBeNull();
    expect(choice.fallback).toMatch(/isn't signed in/);
  });

  it.each([{ projectProvider: "max2" }, { userPick: "max2" }])(
    "sends the chosen account while the list loads or is unavailable: %o",
    (choice) => {
      expect(resolveSessionProvider({ ...base, ...choice, providers: undefined })).toEqual({
        override: "max2",
        fallback: null,
      });
    },
  );

  it.each([
    { projectProvider: undefined, override: null, runsOn: "the default account" },
    { projectProvider: "max2", override: "max2", runsOn: `the project's account "max2"` },
  ])("says so when the pick was for another host or harness: $runsOn", (choice) => {
    expect(
      resolveSessionProvider({
        ...base,
        projectProvider: choice.projectProvider,
        pickedElsewhere: true,
        providers: [MAX1, MAX2],
      }),
    ).toEqual({
      override: choice.override,
      fallback: `The account you picked was for another host or harness; using ${choice.runsOn}.`,
    });
  });

  it("ignores the project's account for an agent with its own credential, but not a pick", () => {
    const pinned = { ...base, agentPinsCredential: true, providers: [MAX1, MAX2] };
    const choice = resolveSessionProvider({ ...pinned, projectProvider: "max1" });
    expect(choice.override).toBeNull();
    expect(choice.fallback).toMatch(/"max1" isn't used: this agent has its own credential/);
    // The server refuses it, and says why.
    expect(resolveSessionProvider({ ...pinned, userPick: "max2" }).override).toBe("max2");
  });

  it("says so when accounts don't apply to the session", () => {
    const choice = resolveSessionProvider({
      ...base,
      projectProvider: "max2",
      providers: undefined,
      accountsApply: false,
    });
    expect(choice.override).toBeNull();
    expect(choice.fallback).toMatch(/doesn't apply to sandbox or routed sessions/);
  });
});

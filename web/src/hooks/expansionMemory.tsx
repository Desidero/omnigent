import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";

/**
 * The reader's explicit open/closed choices for collapsibles inside transcript
 * rows. The virtual list unmounts rows that leave its window; without this a
 * row scrolled back into view comes back collapsed while the list still holds
 * its expanded height, and the content below it jumps.
 */
interface ExpansionMemory {
  get: (key: string) => boolean | undefined;
  set: (key: string, open: boolean | undefined) => void;
}

const ExpansionMemoryContext = createContext<ExpansionMemory | null>(null);

/** Choices kept per transcript; the oldest are dropped past this many. */
const MAX_REMEMBERED = 2_000;

/** Remembers choices for the transcript below it, per conversation (`scope`). */
export function ExpansionMemoryProvider({
  scope,
  children,
}: {
  scope: string | undefined;
  children: ReactNode;
}) {
  const choicesRef = useRef(new Map<string, boolean>());
  const memory = useMemo<ExpansionMemory>(() => {
    const choices = choicesRef.current;
    const scoped = (key: string) => `${scope ?? ""}\u0000${key}`;
    return {
      get: (key) => choices.get(scoped(key)),
      set: (key, open) => {
        const full = scoped(key);
        choices.delete(full);
        if (open === undefined) return;
        choices.set(full, open);
        if (choices.size > MAX_REMEMBERED) {
          const oldest = choices.keys().next().value;
          if (oldest !== undefined) choices.delete(oldest);
        }
      },
    };
  }, [scope]);
  return (
    <ExpansionMemoryContext.Provider value={memory}>{children}</ExpansionMemoryContext.Provider>
  );
}

/**
 * A collapsible's remembered choice, read once when it mounts, and a setter
 * that records a new choice (undefined forgets it). Without a key or outside a
 * transcript nothing is remembered.
 */
export function useExpansionMemory(key: string | undefined) {
  const memory = useContext(ExpansionMemoryContext);
  const [remembered] = useState(() => (key === undefined ? undefined : memory?.get(key)));
  const remember = useCallback(
    (open: boolean | undefined) => {
      if (key !== undefined) memory?.set(key, open);
    },
    [memory, key],
  );
  return { remembered, remember };
}

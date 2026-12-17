// Persisted scroll-anomaly records, and the ways to get them out (copy,
// download, the console). IndexedDB: a write is asynchronous, so saving a
// record never blocks the frame the anomaly happened in, and a megabyte of
// records stays out of the localStorage quota the app's settings share.
// Where IndexedDB is unavailable, records last as long as the page.

import { copyText } from "@/lib/clipboard";
import type { Anomaly, DiagnosticEvent } from "./detector";
import { readScrollDiagnosticsEnabled, writeScrollDiagnosticsEnabled } from "./flag";

export interface ScrollDiagnosticsRecord {
  id?: number;
  /** ISO time of the anomaly. */
  at: string;
  kind: Anomaly["kind"];
  details: Anomaly["details"];
  repeats: number;
  sessionId: string | null;
  appVersion: string | null;
  /** "desktop-app", "phone-app", "phone-browser" or "browser", and a coarse browser and OS. */
  platform: { app: string; ua: string };
  display: ScrollDiagnosticsDisplay;
  /** The events before it, oldest first; `t` is ms relative to the anomaly. */
  events: DiagnosticEvent[];
  /** The oldest events dropped so the record fits its cap. */
  truncatedEvents: number;
  /** Its size as JSON, for the storage cap. */
  bytes: number;
}

/** The screen as the page saw it: fractional ratios and zoom are suspects for sub-pixel jumps. */
export interface ScrollDiagnosticsDisplay {
  dpr: number;
  /** Window width over the page's, an estimate of the browser zoom. */
  zoom: number | null;
  /** Pinch zoom. */
  visualScale: number | null;
  pane: { width: number; height: number } | null;
}

export interface RecordLimits {
  maxRecords: number;
  /** All records together. */
  maxBytes: number;
  /** One record: its oldest events are dropped past this. */
  maxRecordBytes: number;
  /** The newest records of each kind kept while older ones of other kinds can go. */
  minPerKind: number;
}

export const RECORD_LIMITS: RecordLimits = {
  maxRecords: 50,
  maxBytes: 2_000_000,
  maxRecordBytes: 250_000,
  minPerKind: 3,
};

const utf8 = new TextEncoder();

/** The UTF-8 size of `value` as JSON. */
function jsonBytes(value: unknown): number {
  return utf8.encode(JSON.stringify(value)).length;
}

/** `record` with its size measured, its oldest events dropped until it fits `maxRecordBytes`. */
export function fitRecord(
  record: ScrollDiagnosticsRecord,
  limits: RecordLimits = RECORD_LIMITS,
): ScrollDiagnosticsRecord {
  const { id: _id, ...fields } = record;
  const sizes = fields.events.map(jsonBytes);
  // The size field and the drop count, at their widest.
  const base = jsonBytes({ ...fields, events: [], truncatedEvents: 0, bytes: 0 }) + 2 * 8;
  let total = base + sizes.reduce((sum, size) => sum + size + 1, 0);
  let drop = 0;
  while (drop < sizes.length && total > limits.maxRecordBytes) total -= sizes[drop++]! + 1;
  return {
    ...fields,
    events: drop > 0 ? fields.events.slice(drop) : fields.events,
    truncatedEvents: fields.truncatedEvents + drop,
    bytes: total,
  };
}

/** What eviction and the summary read of a record, kept beside it. */
export interface RecordSize {
  id: number;
  bytes: number;
  kind: string;
  at: string;
}

/**
 * Ids to delete so the rest fit the limits: the oldest first, sparing the
 * newest `minPerKind` of each kind while others can go, so one noisy kind
 * cannot push out the rest.
 */
export function recordsToDrop(
  records: readonly Pick<RecordSize, "id" | "bytes" | "kind">[],
  limits: RecordLimits = RECORD_LIMITS,
): number[] {
  const byAge = [...records].sort((a, b) => a.id - b.id);
  let total = byAge.reduce((sum, record) => sum + record.bytes, 0);
  let remaining = byAge.length;
  const fits = () => remaining <= limits.maxRecords && total <= limits.maxBytes;
  const perKind = new Map<string, number>();
  for (const record of byAge) perKind.set(record.kind, (perKind.get(record.kind) ?? 0) + 1);
  const drop = new Set<number>();
  const take = (record: (typeof byAge)[number]) => {
    drop.add(record.id);
    total -= record.bytes;
    remaining -= 1;
    perKind.set(record.kind, perKind.get(record.kind)! - 1);
  };
  for (const record of byAge) {
    if (fits()) break;
    if (perKind.get(record.kind)! > limits.minPerKind) take(record);
  }
  for (const record of byAge) {
    if (fits()) break;
    if (!drop.has(record.id)) take(record);
  }
  return [...drop];
}

/** How many records are kept, and when the newest was taken. */
export interface ScrollDiagnosticsStats {
  count: number;
  lastAt: string | null;
  /** IndexedDB refused to open: these are the page's records, and earlier ones may be on disk. */
  unavailable?: boolean;
}

function statsOf(sizes: readonly Pick<RecordSize, "id" | "at">[]): ScrollDiagnosticsStats {
  const newest = sizes.reduce<Pick<RecordSize, "id" | "at"> | null>(
    (a, b) => (a === null || b.id > a.id ? b : a),
    null,
  );
  return { count: sizes.length, lastAt: newest?.at ?? null };
}

export interface ScrollDiagnosticsStore {
  add: (record: ScrollDiagnosticsRecord) => Promise<void>;
  /** Oldest first. */
  list: () => Promise<ScrollDiagnosticsRecord[]>;
  /** Without reading the records themselves. */
  stats: () => Promise<ScrollDiagnosticsStats>;
  clear: () => Promise<void>;
}

/** Records in memory, under the same limits. */
export function memoryStore(limits: RecordLimits = RECORD_LIMITS): ScrollDiagnosticsStore {
  let records: (ScrollDiagnosticsRecord & { id: number })[] = [];
  let nextId = 1;
  return {
    add: async (record) => {
      records.push({ ...fitRecord(record, limits), id: nextId++ });
      const drop = new Set(recordsToDrop(records, limits));
      records = records.filter((each) => !drop.has(each.id));
    },
    list: async () => [...records],
    stats: async () => statsOf(records),
    clear: async () => {
      records = [];
    },
  };
}

const DB_NAME = "omnigent-scroll-diagnostics";
const DB_VERSION = 2;
const STORE = "records";
/** A `RecordSize` per record: eviction and the summary read these, not the records. */
const SIZES = "sizes";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Records in IndexedDB `factory`, under `limits`. `ready` settles once the database opens or fails to. */
export function indexedDbStore(
  factory: IDBFactory,
  limits: RecordLimits = RECORD_LIMITS,
): ScrollDiagnosticsStore & { ready: () => Promise<void> } {
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => {
    opened ??= new Promise((resolve, reject) => {
      const req = factory.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of [STORE, SIZES])
          if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name);
        db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
        db.createObjectStore(SIZES, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return opened;
  };
  return {
    ready: async () => {
      await open();
    },
    add: async (record) => {
      const fitted = fitRecord(record, limits);
      const { id: _id, ...fresh } = fitted;
      const db = await open();
      // One transaction: the record, its size, and the eviction it makes necessary.
      const tx = db.transaction([STORE, SIZES], "readwrite");
      const records = tx.objectStore(STORE);
      const sizes = tx.objectStore(SIZES);
      const known = sizes.getAll();
      known.onsuccess = () => {
        const added = records.add(fresh);
        added.onsuccess = () => {
          const entry: RecordSize = {
            id: added.result as number,
            bytes: fitted.bytes,
            kind: fitted.kind,
            at: fitted.at,
          };
          sizes.put(entry);
          const all = [...(known.result as RecordSize[]), entry];
          for (const id of recordsToDrop(all, limits)) {
            records.delete(id);
            sizes.delete(id);
          }
        };
      };
      await done(tx);
    },
    list: async () => {
      const db = await open();
      const tx = db.transaction(STORE, "readonly");
      return (await request(tx.objectStore(STORE).getAll())) as ScrollDiagnosticsRecord[];
    },
    stats: async () => {
      const db = await open();
      const tx = db.transaction(SIZES, "readonly");
      return statsOf((await request(tx.objectStore(SIZES).getAll())) as RecordSize[]);
    },
    clear: async () => {
      const db = await open();
      const tx = db.transaction([STORE, SIZES], "readwrite");
      tx.objectStore(STORE).clear();
      tx.objectStore(SIZES).clear();
      await done(tx);
    },
  };
}

/**
 * IndexedDB `factory`, or memory where there is none or it refuses to open
 * (some private windows), which `stats` reports as `unavailable`. Once the
 * database is open, its failures are errors: a clear that failed must not look
 * like one that worked.
 */
export function pageStore(factory: IDBFactory | undefined): ScrollDiagnosticsStore {
  const memory = memoryStore();
  const fallback: ScrollDiagnosticsStore = {
    ...memory,
    stats: async () => ({ ...(await memory.stats()), unavailable: true }),
  };
  if (!factory) return fallback;
  const idb = indexedDbStore(factory);
  let available: Promise<boolean> | null = null;
  // Settings asks for the summary on every visit: do not create the database just to say it is empty.
  const exists = async () => {
    if (available || typeof factory.databases !== "function") return true;
    try {
      return (await factory.databases()).some((db) => db.name === DB_NAME);
    } catch {
      return true;
    }
  };
  const pick = async () => {
    available ??= idb.ready().then(
      () => true,
      () => false,
    );
    return (await available) ? idb : fallback;
  };
  return {
    add: async (record) => (await pick()).add(record),
    list: async () => (await pick()).list(),
    stats: async () => ((await exists()) ? (await pick()).stats() : memory.stats()),
    clear: async () => (await pick()).clear(),
  };
}

let shared: ScrollDiagnosticsStore | null = null;

/** The page's store. */
export function scrollDiagnosticsStore(): ScrollDiagnosticsStore {
  shared ??= pageStore(typeof indexedDB === "undefined" ? undefined : indexedDB);
  return shared;
}

/** Use `store` as the page's store, for tests. */
export function setScrollDiagnosticsStoreForTests(store: ScrollDiagnosticsStore | null): void {
  shared = store;
}

export const EXPORT_FORMAT = "omnigent-scroll-diagnostics";

/** Every record as one JSON document. */
export async function exportScrollDiagnostics(): Promise<string> {
  const records = await scrollDiagnosticsStore().list();
  return JSON.stringify(
    { format: EXPORT_FORMAT, version: 1, exportedAt: new Date().toISOString(), records },
    null,
    1,
  );
}

export async function copyScrollDiagnostics(): Promise<void> {
  await copyText(await exportScrollDiagnostics());
}

export async function downloadScrollDiagnostics(): Promise<void> {
  const json = await exportScrollDiagnostics();
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `omnigent-scroll-diagnostics-${new Date().toISOString().slice(0, 19)}.json`;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function scrollDiagnosticsStats(): Promise<ScrollDiagnosticsStats> {
  return scrollDiagnosticsStore().stats();
}

export function clearScrollDiagnostics(): Promise<void> {
  return scrollDiagnosticsStore().clear();
}

/** One line per record, for the console. */
export interface ScrollDiagnosticsSummary {
  id: number | undefined;
  at: string;
  kind: string;
  repeats: number;
  sessionId: string | null;
  events: number;
}

export interface ScrollDiagnosticsConsole {
  /** Save the last 15 seconds now, with a note; resolves to how many transcripts it saved, once stored. */
  mark: (note?: string) => Promise<number>;
  enabled: () => boolean;
  enable: () => boolean;
  disable: () => boolean;
  list: () => Promise<ScrollDiagnosticsSummary[]>;
  export: () => Promise<string>;
  copy: () => Promise<void>;
  download: () => Promise<void>;
  clear: () => Promise<void>;
}

/** The console accessor's name on `window`. */
export const SCROLL_DIAGNOSTICS_CONSOLE = "__omnigentScrollDiagnostics";

const windowGlobals = () =>
  window as unknown as Record<string, ScrollDiagnosticsConsole | undefined>;

/** The console accessor, once a transcript installed it. */
export function scrollDiagnosticsConsole(): ScrollDiagnosticsConsole | undefined {
  return windowGlobals()[SCROLL_DIAGNOSTICS_CONSOLE];
}

/** `window.__omnigentScrollDiagnostics`, installed by a transcript while logging is on. */
export function installScrollDiagnosticsConsole(mark: (note?: string) => Promise<number>): void {
  if (scrollDiagnosticsConsole()) return;
  windowGlobals()[SCROLL_DIAGNOSTICS_CONSOLE] = {
    mark,
    enabled: readScrollDiagnosticsEnabled,
    enable: () => writeScrollDiagnosticsEnabled(true),
    disable: () => writeScrollDiagnosticsEnabled(false),
    list: async () =>
      (await scrollDiagnosticsStore().list()).map((record) => ({
        id: record.id,
        at: record.at,
        kind: record.kind,
        repeats: record.repeats,
        sessionId: record.sessionId,
        events: record.events.length,
      })),
    export: exportScrollDiagnostics,
    copy: copyScrollDiagnostics,
    download: downloadScrollDiagnostics,
    clear: clearScrollDiagnostics,
  };
}

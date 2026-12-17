import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import type { DiagnosticEvent } from "./detector";
import {
  RECORD_LIMITS,
  type RecordLimits,
  type ScrollDiagnosticsRecord,
  fitRecord,
  indexedDbStore,
  memoryStore,
  pageStore,
  recordsToDrop,
} from "./store";

/** A record with `events` events of about 100 bytes each. */
function record(index: number, events = 0): ScrollDiagnosticsRecord {
  return {
    at: new Date(index * 1000).toISOString(),
    kind: "escaped-shift",
    details: { index },
    repeats: 0,
    sessionId: "s",
    appVersion: null,
    platform: { app: "browser", ua: "Chrome 131 / macOS" },
    display: { dpr: 1, zoom: 1, visualScale: 1, pane: { width: 800, height: 600 } },
    events: Array.from({ length: events }, (_, at): DiagnosticEvent => ({
      type: "adjust",
      t: at,
      key: "user:m-".padEnd(48, "x"),
      delta: 1,
      adjusted: false,
      rule: "below",
      start: 0,
    })),
    truncatedEvents: 0,
    bytes: 0,
  };
}

describe("recordsToDrop", () => {
  it("drops the oldest past the record count", () => {
    const records = Array.from({ length: 53 }, (_, index) => ({
      id: index + 1,
      bytes: 10,
      kind: "escaped-shift",
    }));
    expect(recordsToDrop(records)).toEqual([1, 2, 3]);
  });

  it("drops the oldest past the byte cap", () => {
    const limits = { ...RECORD_LIMITS, maxBytes: 1000, maxRecordBytes: 500 };
    const records = [1, 2, 3].map((id) => ({ id, bytes: 400, kind: "escaped-shift" }));
    expect(recordsToDrop(records, limits)).toEqual([1]);
  });

  it("keeps the newest few of each kind while a noisy kind can give way", () => {
    const limits = { ...RECORD_LIMITS, maxRecords: 6, minPerKind: 2 };
    const records = [
      { id: 1, bytes: 10, kind: "lost-follow" },
      { id: 2, bytes: 10, kind: "lost-follow" },
      ...[3, 4, 5, 6, 7, 8].map((id) => ({ id, bytes: 10, kind: "follow-flicker" })),
    ];
    expect(recordsToDrop(records, limits)).toEqual([3, 4]);
    // Past the caps with every kind at its minimum, the oldest go anyway.
    const tight = { ...limits, maxRecords: 3 };
    expect(recordsToDrop(records.slice(0, 4), tight)).toEqual([1]);
  });
});

describe("fitRecord", () => {
  it("measures a record that fits, and keeps its events", () => {
    const fitted = fitRecord(record(1, 10));
    expect(fitted.events).toHaveLength(10);
    expect(fitted.truncatedEvents).toBe(0);
    expect(fitted.bytes).toBeGreaterThanOrEqual(JSON.stringify(fitted).length);
    expect(fitted.bytes).toBeLessThan(JSON.stringify(fitted).length + 40);
  });

  it("drops the oldest events past the record cap, and counts them", () => {
    const limits = { ...RECORD_LIMITS, maxRecordBytes: 5000 };
    const fitted = fitRecord(record(1, 200), limits);
    expect(fitted.truncatedEvents).toBeGreaterThan(0);
    expect(fitted.events.length + fitted.truncatedEvents).toBe(200);
    expect(fitted.events.at(-1)!.t).toBe(199);
    expect(fitted.bytes).toBeLessThanOrEqual(5000);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(5000);
  });

  it("counts the cap in UTF-8 bytes, not characters", () => {
    const limits = { ...RECORD_LIMITS, maxRecordBytes: 5000 };
    const wide = record(1, 200);
    // Three bytes a character: a key under 5000 characters can be over 5000 bytes.
    wide.events = wide.events.map((event) => ({ ...event, key: "user:".padEnd(48, "\u20ac") }));
    const fitted = fitRecord(wide, limits);
    const bytes = new TextEncoder().encode(JSON.stringify(fitted)).length;
    expect(bytes).toBeLessThanOrEqual(5000);
    expect(fitted.bytes).toBeGreaterThanOrEqual(bytes);
    expect(fitted.events.length).toBeGreaterThan(0);
  });
});

describe.each([
  ["IndexedDB", (limits: RecordLimits = RECORD_LIMITS) => indexedDbStore(new IDBFactory(), limits)],
  ["memory", (limits: RecordLimits = RECORD_LIMITS) => memoryStore(limits)],
])("%s store", (_name, create) => {
  it("keeps the newest 50 records", async () => {
    const store = create();
    for (let index = 0; index < 60; index++) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as anomalies arrive
      await store.add(record(index));
    }
    const kept = await store.list();
    expect(kept).toHaveLength(RECORD_LIMITS.maxRecords);
    expect(kept[0]!.details.index).toBe(10);
    expect(kept.at(-1)!.details.index).toBe(59);
  });

  it("keeps every record and all of them together under their caps", async () => {
    const limits = { ...RECORD_LIMITS, maxBytes: 60_000, maxRecordBytes: 20_000 };
    const store = create(limits);
    for (let index = 0; index < 10; index++) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as anomalies arrive
      await store.add(record(index, 400));
    }
    const kept = await store.list();
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.at(-1)!.details.index).toBe(9);
    expect(kept.every((each) => JSON.stringify(each).length <= limits.maxRecordBytes)).toBe(true);
    expect(kept.reduce((sum, each) => sum + each.bytes, 0)).toBeLessThanOrEqual(limits.maxBytes);
    await store.clear();
    expect(await store.list()).toEqual([]);
  });

  it("summarizes without the records", async () => {
    const store = create();
    expect(await store.stats()).toEqual({ count: 0, lastAt: null });
    await store.add(record(1));
    await store.add(record(2));
    expect(await store.stats()).toEqual({ count: 2, lastAt: record(2).at });
  });
});

/** IndexedDB whose transactions fail while `failing.on`. */
function flakyFactory(failing: { on: boolean }): IDBFactory {
  const real = new IDBFactory();
  return {
    open: (name: string, version?: number) => {
      const req = real.open(name, version);
      req.addEventListener("success", () => {
        const db = req.result;
        const transaction = db.transaction.bind(db);
        db.transaction = ((...args: Parameters<IDBDatabase["transaction"]>) => {
          if (failing.on) throw new DOMException("disk full", "QuotaExceededError");
          return transaction(...args);
        }) as IDBDatabase["transaction"];
      });
      return req;
    },
  } as unknown as IDBFactory;
}

describe("the page's store", () => {
  it("reports a failed clear, and keeps the records it could not clear", async () => {
    const failing = { on: false };
    const store = pageStore(flakyFactory(failing));
    await store.add(record(1));
    failing.on = true;
    await expect(store.clear()).rejects.toThrow("disk full");
    failing.on = false;
    expect(await store.list()).toHaveLength(1);
  });

  it("does not create the database to say it holds nothing", async () => {
    const factory = new IDBFactory();
    const store = pageStore(factory);
    expect(await store.stats()).toEqual({ count: 0, lastAt: null });
    expect(await factory.databases()).toEqual([]);
    await store.add(record(1));
    expect((await store.stats()).count).toBe(1);
  });

  it("keeps records in memory where IndexedDB will not open, and says so", async () => {
    const refusing = {
      open: () => {
        const req = {} as IDBOpenDBRequest;
        queueMicrotask(() => req.onerror?.(new Event("error")));
        return req;
      },
    } as unknown as IDBFactory;
    const store = pageStore(refusing);
    expect(await store.stats()).toEqual({ count: 0, lastAt: null, unavailable: true });
    await store.add(record(1));
    expect(await store.list()).toHaveLength(1);
    expect(await store.stats()).toMatchObject({ count: 1, unavailable: true });
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect((await store.stats()).unavailable).toBe(true);
  });
});

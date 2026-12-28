# event-trigger-line

Needs: none
Covers: 4a7750c020d2d6ac

An automation started by Omnigent events sends its prompt and the events as
JSON. The chat showed all of it as a message the user had written. It now shows
one muted line, such as "Watcher: 2 sessions stopped with an error", which opens
to what happened, the prompt and the events in full.

- **Turn on:** always on. Web app only.
- **Docs:** "Running on Omnigent events" in [AUTOMATIONS.md](../AUTOMATIONS.md).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- Only the exact block that `render_events_prompt` in upstream's `session_triggers.py` writes is recognised; any other message that mentions the tag stays the user's own.
- The message still starts a turn (`isSystemUserContent` is false), as every automation's prompt does.
- The opened line holds the events' JSON unchanged.

## Key code

- `web/src/lib/systemMessage.ts`: `parseTriggerEvents`, `TRIGGER_EVENTS_RE`

## Tests

- `web/src/lib/systemMessage.test.ts`
- `web/src/components/blocks/SystemMessage.test.tsx`

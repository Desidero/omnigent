import { CopyIcon, DownloadIcon, SaveIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  useScrollDiagnosticsEnabled,
  writeScrollDiagnosticsEnabled,
} from "@/components/chat/scrollDiagnostics/flag";
import { markScrollDiagnostics } from "@/components/chat/scrollDiagnostics/recorder";
import {
  type ScrollDiagnosticsStats,
  clearScrollDiagnostics,
  copyScrollDiagnostics,
  downloadScrollDiagnostics,
  scrollDiagnosticsStats,
} from "@/components/chat/scrollDiagnostics/store";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY } from "@/pages/settings/search/catalog/general";
import { SettingsEntryLabel, SettingsItem } from "@/pages/settings/search/SettingsItem";
import { settingsControlProps } from "@/pages/settings/search/settingsControl";

const NOTHING: ScrollDiagnosticsStats = { count: 0, lastAt: null };

const UNAVAILABLE =
  "Storage is unavailable in this browser: records last until the page reloads, and any saved earlier may still be on disk.";

function summary({ count, lastAt, unavailable }: ScrollDiagnosticsStats): string {
  const records = count === 1 ? "1 record" : `${count} records`;
  const kept =
    count === 0
      ? "Nothing recorded yet."
      : lastAt
        ? `${records}, the last ${new Date(lastAt).toLocaleString()}.`
        : `${records}.`;
  return unavailable ? `${kept} ${UNAVAILABLE}` : kept;
}

/** This device's switch for transcript scroll diagnostics, and its records' save, copy, download and clear. */
export function ScrollDiagnosticsControl() {
  const enabled = useScrollDiagnosticsEnabled();
  const [stats, setStats] = useState<ScrollDiagnosticsStats>(NOTHING);
  const refresh = useCallback(() => {
    scrollDiagnosticsStats().then(setStats, () => setStats(NOTHING));
  }, []);
  useEffect(refresh, [refresh, enabled]);
  const toggle = useCallback((next: boolean) => {
    if (!writeScrollDiagnosticsEnabled(next)) {
      toast.error("Couldn't save this setting. Check that your browser allows site storage.");
    }
  }, []);
  const mark = useCallback(() => {
    markScrollDiagnostics("settings").then(
      (saved) => {
        if (saved === 0) toast.info("Nothing to save: open a session first");
        else toast.success("Saved the last 15 seconds of scrolling");
        refresh();
      },
      () => {
        toast.error("Couldn't save scroll diagnostics");
        refresh();
      },
    );
  }, [refresh]);
  const copy = useCallback(() => {
    if (stats.count === 0) {
      toast.info("Nothing recorded yet");
      return;
    }
    copyScrollDiagnostics().then(
      () => toast.success("Copied scroll diagnostics"),
      () => toast.error("Couldn't copy scroll diagnostics"),
    );
  }, [stats.count]);
  const download = useCallback(() => {
    if (stats.count === 0) {
      toast.info("Nothing recorded yet");
      return;
    }
    downloadScrollDiagnostics().catch(() => toast.error("Couldn't download scroll diagnostics"));
  }, [stats.count]);
  const clear = useCallback(() => {
    clearScrollDiagnostics().then(
      async () => {
        const next = await scrollDiagnosticsStats().catch(() => NOTHING);
        setStats(next);
        if (next.unavailable)
          toast.warning(
            "Cleared this page's scroll diagnostics. Storage is unavailable, so records saved earlier may still be on disk.",
          );
        else toast.success("Cleared scroll diagnostics");
      },
      () => {
        toast.error("Couldn't clear scroll diagnostics");
        refresh();
      },
    );
  }, [refresh]);
  const showRecords = enabled || stats.count > 0;

  return (
    <SettingsItem entry={TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY} className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-6">
        <SettingsEntryLabel entry={TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY} className="flex-1" />
        <Switch
          {...settingsControlProps(TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY)}
          checked={enabled}
          onCheckedChange={toggle}
          data-testid="transcript-scroll-diagnostics-toggle"
          className="mt-0.5 shrink-0"
          componentId="settings.general.transcript_scroll_diagnostics"
        />
      </div>
      {showRecords && (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground text-xs">{summary(stats)}</p>
          <div className="flex flex-wrap gap-2">
            {enabled && (
              <Button
                variant="outline"
                size="sm"
                {...settingsControlProps(TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY, "mark")}
                onClick={mark}
                componentId="settings.general.transcript_scroll_diagnostics.mark"
              >
                <SaveIcon className="size-4" />
                Save last 15 s
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              {...settingsControlProps(TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY, "copy")}
              onClick={copy}
              componentId="settings.general.transcript_scroll_diagnostics.copy"
            >
              <CopyIcon className="size-4" />
              Copy
            </Button>
            <Button
              variant="outline"
              size="sm"
              {...settingsControlProps(TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY, "download")}
              onClick={download}
              componentId="settings.general.transcript_scroll_diagnostics.download"
            >
              <DownloadIcon className="size-4" />
              Download
            </Button>
            <Button
              variant="ghost"
              size="sm"
              {...settingsControlProps(TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY, "clear")}
              onClick={clear}
              componentId="settings.general.transcript_scroll_diagnostics.clear"
            >
              <Trash2Icon className="size-4" />
              Clear
            </Button>
          </div>
        </div>
      )}
    </SettingsItem>
  );
}

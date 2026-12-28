import { useEffect, useRef, useState } from "react";
import { XIcon } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";
import { isAndroidShell } from "@/lib/nativeBridge";

// The domains the Android app takes for a workspace (WORKSPACE_DOMAINS in its Origins.kt).
const DATABRICKS_WORKSPACE_DOMAINS = ["databricks.com", "azuredatabricks.net"];

function isDatabricksWorkspaceHost(hostname: string): boolean {
  return DATABRICKS_WORKSPACE_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
}

/**
 * Whether the Android app may load `url` in place of the whole app, or act on it as a sign-out:
 * its server's own addresses, and any address of the workspace it is signed in to. The page can't
 * tell which hosts are that workspace's, so every workspace host counts.
 */
function staysInAndroidApp(url: URL): boolean {
  if (!isAndroidShell()) return false;
  const { origin, hostname } = window.location;
  return (
    url.origin === origin ||
    (isDatabricksWorkspaceHost(hostname) && isDatabricksWorkspaceHost(url.hostname))
  );
}

/**
 * A link a space asked for that Omnigent couldn't open on its own, for the viewer to tap. It says
 * where the link goes, since the space chose it. Key it by `href`, so each link starts afresh.
 *
 * `inAppPath` is set for a page of this app: Open shows it here, through `onOpenInApp`.
 * `takeFocus` is for a link the viewer just clicked: one that comes unasked leaves focus alone.
 */
export function SpaceLinkBar({
  href,
  inAppPath = null,
  onOpenInApp,
  takeFocus = true,
  onClose,
}: {
  href: string;
  inAppPath?: string | null;
  onOpenInApp?: (path: string) => void;
  takeFocus?: boolean;
  onClose: () => void;
}) {
  const url = new URL(href);
  const copyOnly = inAppPath === null && staysInAndroidApp(url);

  // The bar comes before the space, so Tab from the space would miss it.
  const openRef = useRef<HTMLAnchorElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (takeFocus) (openRef.current ?? copyRef.current)?.focus();
  }, [takeFocus]);

  // Nothing reports whether a tapped link opened. The page going out of sight does; until then
  // the address stays here.
  const tappedRef = useRef(false);
  useEffect(() => {
    const onVisibilityChange = () => {
      if (tappedRef.current && document.visibilityState === "hidden") onClose();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [onClose]);

  const [copyResult, setCopyResult] = useState<"copied" | "failed" | null>(null);
  const copy = () =>
    copyText(href).then(
      () => setCopyResult("copied"),
      () => setCopyResult("failed"),
    );

  return (
    <Alert className="sticky top-0 z-10 shrink-0 has-data-[slot=alert-action]:pr-2.5">
      <AlertTitle className="pr-12">This space wants to open a link</AlertTitle>
      <AlertDescription className="min-w-0">
        {/* A long address scrolls here, so it can't push the buttons or the space off the screen.
            The longest host name still fits on a phone, up to the domain it ends in. */}
        <div className="max-h-48 overflow-y-auto break-all select-text">
          <div className="font-medium text-foreground">{url.host}</div>
          <div>{href}</div>
        </div>
        {copyOnly && <div>Copy the address and open it in your browser.</div>}
      </AlertDescription>
      <div className="mt-2 flex flex-wrap gap-2">
        {!copyOnly && (
          <Button
            asChild
            size="sm"
            className="mobile-touch-target"
            componentId="spaces.link_bar.open"
          >
            <a
              ref={openRef}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${url.host}`}
              onClick={(event) => {
                if (inAppPath !== null && onOpenInApp) {
                  event.preventDefault();
                  onClose();
                  onOpenInApp(inAppPath);
                  return;
                }
                tappedRef.current = true;
              }}
            >
              Open
            </a>
          </Button>
        )}
        <Button
          ref={copyRef}
          size="sm"
          variant="outline"
          className="mobile-touch-target"
          componentId="spaces.link_bar.copy"
          onClick={() => void copy()}
        >
          {copyResult === "copied"
            ? "Copied"
            : copyResult === "failed"
              ? "Couldn’t copy"
              : "Copy address"}
        </Button>
      </div>
      <AlertAction>
        <Button
          variant="ghost"
          size="icon-sm"
          className="mobile-touch-target"
          aria-label="Dismiss link"
          componentId="spaces.link_bar.dismiss"
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </AlertAction>
    </Alert>
  );
}

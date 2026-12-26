import { useEffect, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import type { SpaceActionRequest } from "./spaceBridge";

// How long Send waits once the bar appears, so a tap meant for what was there before sends nothing.
const SEND_DELAY_MS = 500;

/**
 * An action a space asked for without a click Omnigent saw, for the viewer to send or not. It
 * shows everything the request says, since the space chose it, and takes no focus. Key it by
 * request, so a press that began on one request's Send can't end on another's.
 */
export function SpaceActionBar({
  request,
  onSend,
  onDismiss,
}: {
  request: SpaceActionRequest;
  onSend: () => void;
  onDismiss: () => void;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), SEND_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <Alert className="sticky top-0 z-10 shrink-0">
      <AlertTitle>This space wants to send its agent a request</AlertTitle>
      <AlertDescription className="min-w-0">
        <div>Omnigent didn’t recognize a click in the space, so it hasn’t been sent yet.</div>
        {/* Long params scroll here, so they can't push the buttons or the space off the screen. */}
        <div className="max-h-48 overflow-y-auto break-words whitespace-pre-wrap select-text">
          <div className="font-medium text-foreground">{request.action}</div>
          {Object.keys(request.params).length > 0 && (
            <div>{JSON.stringify(request.params, null, 2)}</div>
          )}
        </div>
      </AlertDescription>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          className="mobile-touch-target"
          componentId="spaces.action_bar.send"
          disabled={!ready}
          onClick={onSend}
        >
          Send
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="mobile-touch-target"
          componentId="spaces.action_bar.dismiss"
          onClick={onDismiss}
        >
          Don’t send
        </Button>
      </div>
    </Alert>
  );
}

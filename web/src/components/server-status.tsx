// Whether the local server is there, as the status bar and the banner say it.

import { CopyField } from "@/components/ui/copy-field";
import { useServerStatus } from "@/lib/live";
import { cn } from "@/lib/utils";

/** Green "live" while the page's socket to the server is open, red "offline" when it isn't. */
export function ServerDot() {
  const status = useServerStatus();
  const label = status === "live" ? "live" : status === "offline" ? "offline" : "connecting";
  return (
    <span className="flex items-center gap-1.5" data-server-status={status} data-connection={status}>
      <span
        aria-hidden
        className={cn(
          "size-2 rounded-full",
          status === "live" ? "bg-green" : status === "offline" ? "bg-red" : "bg-faint",
        )}
      />
      <span className={status === "offline" ? "text-red" : undefined}>{label}</span>
    </span>
  );
}

/** Under the title bar while the server is gone. Pages stay on screen as they were. */
export function OfflineBanner() {
  if (useServerStatus() !== "offline") return null;
  return (
    <div
      role="status"
      className="flex flex-shrink-0 items-center gap-3 border-b border-border bg-paper px-3 py-1.5 text-label text-text"
    >
      <span className="size-2 flex-shrink-0 rounded-full bg-red" aria-hidden />
      <span>
        geumul isn't running. Start it with <code className="font-mono text-micro">geumul app</code>.
      </span>
      <CopyField value="geumul app" className="ml-auto w-40" />
    </div>
  );
}

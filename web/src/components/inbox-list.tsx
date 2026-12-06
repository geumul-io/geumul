// Home's inbox: what agents have asked Julia, newest first, each with the
// scene's thumbnail, the ask and when; Open ▸ goes to the studio in the right
// mode. Answered asks move to a short list under it.

import { useState } from "react";
import { Link } from "react-router";
import { Box, ChevronRight } from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { EmptyNote } from "@/components/empty-state";
import { tileUrl, type InboxItem } from "@/lib/api";
import { useInbox } from "@/lib/inbox";
import { ago } from "@/lib/time";
import { cn } from "@/lib/utils";
import { modePath } from "@/studio/modes";

const RECENT = 5;

export function InboxList() {
  const { items, waiting } = useInbox();
  const answered = (items ?? []).filter((i) => i.state === "answered").sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? "")).slice(0, RECENT);
  return (
    <>
      {waiting.length === 0 ? (
        <EmptyNote>Nothing waiting for you.</EmptyNote>
      ) : (
        <ul aria-label="Waiting for you" className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {waiting.map((item) => (
            <WaitingRow key={`${item.project}/${item.id}`} item={item} />
          ))}
        </ul>
      )}
      {answered.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-1 text-micro font-medium text-muted-foreground">Recently answered</h3>
          <ul aria-label="Recently answered" className="flex flex-col gap-0.5">
            {answered.map((item) => (
              <li key={`${item.project}/${item.id}`} className="flex items-baseline gap-2 text-label text-muted-foreground">
                <span className="text-text">
                  {item.project} › {item.scene}
                </span>
                <span>{answerWords(item)}</span>
                <span className="ml-auto text-micro text-faint tabular">{item.closedAt ? ago(item.closedAt) : ""}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function WaitingRow({ item }: { item: InboxItem }) {
  const to = modePath(item.project, item.scene, item.mode);
  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <Thumb project={item.project} scene={item.scene} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate font-medium text-text">
            {item.project} <span className="text-faint">›</span> {item.scene}
          </span>
          <span className="ml-auto flex-shrink-0 text-micro text-faint tabular">{ago(item.askedAt)}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="truncate text-label text-muted-foreground">{item.ask}</span>
          <Link
            to={to}
            aria-label={`Open ${item.project} › ${item.scene}`}
            className="ml-auto flex flex-shrink-0 items-center gap-0.5 text-label font-medium text-accent hover:underline"
          >
            Open <ChevronRight className="size-3.5" />
          </Link>
        </div>
        <div className="text-micro text-faint">
          {item.who} · round {item.round}
        </div>
      </div>
    </li>
  );
}

/** The scene's own picture, 256 px from its camera, shown small; a box when there's none. */
function Thumb({ project, scene }: { project: string; scene: string }) {
  const { mode } = useTheme();
  const [failed, setFailed] = useState(false);
  return (
    <div className={cn("flex size-14 flex-shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-viewport-bg")}>
      {failed ? (
        <Box className="size-5 text-faint" aria-hidden />
      ) : (
        <img src={tileUrl(project, scene, { theme: mode, size: 256 })} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
      )}
    </div>
  );
}

function answerWords(item: InboxItem): string {
  const a = item.answer;
  if (!a) return "";
  const head = a.verdict === "picked" ? `picked ${a.variant}` : a.verdict === "changes" ? `picked ${a.variant}, with changes` : "rejected all";
  return a.note ? `${head} · “${a.note}”` : head;
}

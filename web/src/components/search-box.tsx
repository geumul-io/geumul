// The library's search box, for any page with a list to search: the same box in
// the same place (the start of the page's toolbar), with / to focus it. The
// search is in the URL as ?q=, so Back and a shared link bring it back.

import { useCallback, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Search } from "lucide-react";
import { useKeyAction } from "@/components/keymap-provider";

/**
 * The page's ?q=, and a setter that rewrites it in place (no history entry per
 * letter). The text is held here and written to the URL after: the router's
 * updates land a moment later, one per letter, and a box that followed each
 * of them would lose what was typed since.
 */
export function useUrlQuery(): [string, (q: string) => void] {
  const [params, setParams] = useSearchParams();
  const inUrl = params.get("q") ?? "";
  const [text, setText] = useState(inUrl);
  // What this box wrote: the URL catching up with those isn't news. Anything
  // else (a link, the palette) sets the box.
  const [written, setWritten] = useState<ReadonlySet<string>>(() => new Set());
  const [seen, setSeen] = useState(inUrl);
  if (seen !== inUrl) {
    setSeen(inUrl);
    if (!written.has(inUrl)) setText(inUrl);
  }
  const set = useCallback(
    (q: string) => {
      setText(q);
      setWritten((w) => new Set(w).add(q));
      setParams(
        (was) => {
          const next = new URLSearchParams(was);
          if (q) next.set("q", q);
          else next.delete("q");
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return [text, set];
}

export function SearchBox({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (q: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useKeyAction("search.focus", () => ref.current?.focus());
  return (
    <label className="flex h-7 min-w-40 flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-label focus-within:border-accent">
      <Search className="size-3.5 shrink-0 text-faint" />
      <input
        ref={ref}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint"
      />
    </label>
  );
}

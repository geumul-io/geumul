// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/markdown-content.tsx. Changed for
// geumul: its tokens are geumul links (`geumul:…`, opening here) and the three
// kinds of mention; the project's files named in prose or in a code span link
// to their page (lib/message-links.ts); memory links, skills, thread ids, the
// find bar's marks and the desktop app's own links are Mycelium's and gone;
// every image is a link, since the page can't load the hub's uploads; no
// inline mode.

import React from "react";
import { Link } from "react-router";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { Tooltip } from "@/components/ui/tooltip";
import { MarkdownTable } from "@/components/markdown-table";
import { TOKEN_IN_TEXT } from "@/lib/context-line";
import { HANDLE_PATTERN, INTERRUPT_MENTION_SIGIL, SILENT_MENTION_SIGIL } from "@/lib/mentions";
import { linkPieces, type LinkIndex } from "@/lib/message-links";
import { typeset } from "@/lib/typeset";

// geumul links and mentions, in one pass so a body is split once. A geumul link
// comes first, so the `@v3` in `geumul:chair@v3` is never read as a mention. A
// silent mention `@~handle` is its own token, drawn quieter than one that asked
// for something; an interrupting `@!handle` is one too, with a tooltip saying
// what it did. A mention's handle is the hub's (`HANDLE_PATTERN`): dots inside,
// never at its end.
const TOKENS = new RegExp(`(${TOKEN_IN_TEXT.source}|@[~!]?${HANDLE_PATTERN})`, "g");

const SILENT_HINT = "Mentioned silently, not notified";
const INTERRUPT_HINT = "Interrupts the agent if it's working, so it reads this now";

const FILE_LINK = "text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent";

/** Whether a link leads out of geumul: an absolute http(s) or mailto URL on
 *  another origin. A relative link, or one to this page's origin, stays. */
export function isExternalHref(href: string | undefined, origin?: string): boolean {
  if (!href) return false;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false; // relative: a path in this app
  }
  if (url.protocol === "mailto:") return true;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const here = origin ?? (typeof window === "undefined" ? "" : window.location.origin);
  return url.origin !== here;
}

/** Plain text with the project's files that it names as links: models to their page, scenes to the studio. */
function filesIn(text: string, index: LinkIndex | null, prose: (s: string) => string): React.ReactNode {
  const pieces = linkPieces(text, index);
  if (pieces.length === 1 && typeof pieces[0] === "string") return prose(pieces[0]);
  return pieces.map((p, i) =>
    typeof p === "string" ? (
      <React.Fragment key={i}>{prose(p)}</React.Fragment>
    ) : (
      <Link key={i} to={p.to} className={FILE_LINK}>
        {p.text}
      </Link>
    ),
  );
}

const same = (s: string) => s;

interface Props {
  children: string;
  className?: string;
  /** The project's assets and scenes, so the files a message names link to them; null links none. */
  files?: LinkIndex | null;
}

export function MarkdownContent({ children, className, files = null }: Props) {
  const renderText = React.useCallback(
    (text: string, linkOut = true): React.ReactNode => {
      const parts = text.split(TOKENS);
      return parts.map((part, i) => {
        // Odd indices are the captured tokens; even indices are plain text, drawn
        // with typographic punctuation (`lib/typeset.ts`); the source keeps what was typed.
        if (i % 2 === 0) return <React.Fragment key={i}>{linkOut ? filesIn(part, files, typeset) : typeset(part)}</React.Fragment>;
        if (part.startsWith("geumul:")) {
          if (!linkOut) return part;
          return (
            <Link key={i} to={`/a/${encodeURIComponent(part.slice("geumul:".length))}`} className="rounded border border-border bg-surface px-1 font-mono text-[12px] text-accent hover:underline">
              {part}
            </Link>
          );
        }
        if (part.startsWith(SILENT_MENTION_SIGIL)) {
          return (
            <Tooltip key={i} content={SILENT_HINT}>
              <span aria-description={SILENT_HINT} className="font-semibold text-muted-foreground">
                {part}
              </span>
            </Tooltip>
          );
        }
        if (part.startsWith(INTERRUPT_MENTION_SIGIL)) {
          return (
            <Tooltip key={i} content={INTERRUPT_HINT}>
              <span aria-description={INTERRUPT_HINT} className="font-semibold text-accent">
                {part}
              </span>
            </Tooltip>
          );
        }
        return (
          <span key={i} className="font-semibold text-accent">
            {part}
          </span>
        );
      });
    },
    [files],
  );

  const processNode = React.useCallback(
    // `linkOut` is off inside a link's own text, which a link can't sit in.
    function walk(node: React.ReactNode, linkOut = true): React.ReactNode {
      if (typeof node === "string") return renderText(node, linkOut);
      if (Array.isArray(node)) return node.map((n, i) => <React.Fragment key={i}>{walk(n, linkOut)}</React.Fragment>);
      if (React.isValidElement(node)) {
        // A code span is prose *about* syntax: no mentions or geumul links in it. A
        // file the project has, named in one (`scenes/showroom.scene.json`), still
        // links, and keeps its code look. A code block stays as written.
        if (node.type === "code") {
          const text = (node.props as { children?: React.ReactNode }).children;
          return linkOut && typeof text === "string" ? <code>{filesIn(text, files, same)}</code> : node;
        }
        if (node.type === "pre") return node;
        const props = node.props as { children?: React.ReactNode; href?: string };
        return React.cloneElement(
          node as React.ReactElement<{ children?: React.ReactNode }>,
          undefined,
          // A link's own text is walked here, before the link draws it.
          walk(props.children, linkOut && props.href === undefined),
        );
      }
      return node;
    },
    [renderText, files],
  );

  const renderAnchor = React.useCallback(
    ({ href, children }: { href?: string; children?: React.ReactNode }) =>
      // A link out of geumul opens beside it rather than replacing it.
      isExternalHref(href) ? (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {processNode(children, false)}
        </a>
      ) : (
        <a href={href}>{processNode(children, false)}</a>
      ),
    [processNode],
  );

  return (
    <div className={`markdown-body ${className ?? ""}`}>
      <ReactMarkdown
        // `remark-breaks` turns a single newline into a line break, the way chat
        // apps do. Agents post terminal-style prose with single newlines; without
        // this CommonMark collapses them into one paragraph and every message walls
        // up. Blank-line paragraph breaks and lists are unaffected. Strikethrough
        // takes `~~`, so two silent `@~` mentions on a line never strike it out.
        remarkPlugins={[[remarkGfm, { singleTilde: false }], remarkBreaks]}
        components={{
          a: renderAnchor,
          p: ({ children }) => <p>{processNode(children)}</p>,
          li: ({ children }) => <li>{processNode(children)}</li>,
          strong: ({ children }) => <strong>{processNode(children)}</strong>,
          em: ({ children }) => <em>{processNode(children)}</em>,
          // The table's own Markdown, sliced from the source by its position,
          // so Copy keeps links, code and emphasis in the cells as written.
          table: ({ children: rows, node }) => {
            const start = node?.position?.start.offset;
            const end = node?.position?.end.offset;
            const source = start !== undefined && end !== undefined ? children.slice(start, end) : undefined;
            return <MarkdownTable source={source}>{rows}</MarkdownTable>;
          },
          // `style` carries the column's alignment (`:--:`, `--:`).
          td: ({ children, style }) => <td style={style}>{processNode(children)}</td>,
          th: ({ children, style }) => <th style={style}>{processNode(children)}</th>,
          h1: ({ children }) => <h1>{processNode(children)}</h1>,
          h2: ({ children }) => <h2>{processNode(children)}</h2>,
          h3: ({ children }) => <h3>{processNode(children)}</h3>,
          h4: ({ children }) => <h4>{processNode(children)}</h4>,
          h5: ({ children }) => <h5>{processNode(children)}</h5>,
          h6: ({ children }) => <h6>{processNode(children)}</h6>,
          // An image is a link to it: the page loads nothing a message names, so
          // reading it tells no site anything.
          img: ({ src, alt }) =>
            typeof src !== "string" || !src ? (
              <>{alt}</>
            ) : (
              <a href={src} target="_blank" rel="noreferrer">
                {alt || src}
              </a>
            ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

// geumul's name and mark in the app. The mark is a placeholder until
// @design's SVG lands: the wordmark alone, lowercase.

export const APP_NAME = "geumul";

export function Wordmark({ className }: { className?: string }) {
  return <span className={className}>{APP_NAME}</span>;
}

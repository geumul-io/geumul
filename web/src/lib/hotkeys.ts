// The platform, for spelling a key: ⌘ on a Mac, Ctrl elsewhere. The keys
// themselves are the keymap's (lib/keymap.ts).

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

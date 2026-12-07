// The page's line to the local server: one WebSocket, held open. The status
// bar's dot is this socket, and when it drops the offline banner shows. The
// page keeps trying to reconnect, a little slower each time.
//
// The studio also talks over it: it sends `watch` for the scene it shows and
// hears each change to it. useLive's send and subscribe are that half.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type ServerStatus = "connecting" | "live" | "offline";

export type LiveMessage = { type: string } & Record<string, unknown>;
type Listener = (message: LiveMessage) => void;

interface Live {
  status: ServerStatus;
  /** Sends if the socket is open; returns whether it did. */
  send: (message: unknown) => boolean;
  subscribe: (listener: Listener) => () => void;
  /** When the socket last opened (performance.now()): what was fetched before it may have missed a push. */
  since: number;
}

const LiveContext = createContext<Live>({ status: "connecting", send: () => false, subscribe: () => () => {}, since: 0 });

/** Reconnect delays, in ms; the last one repeats. */
const BACKOFF = [500, 1000, 2000, 5000];

export function liveUrl(location: Location = window.location): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`;
}

// One function for the life of the page: `connect` is an effect dependency,
// and a new one on each render would reconnect on each render.
const openSocket = (url: string) => new WebSocket(url);

export function LiveProvider({
  children,
  connect = openSocket,
}: {
  children: ReactNode;
  /** Makes the socket; tests pass a fake. */
  connect?: (url: string) => WebSocket;
}) {
  const [status, setStatus] = useState<ServerStatus>("connecting");
  const [since, setSince] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const listeners = useRef(new Set<Listener>());

  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer = 0;
    let attempt = 0;
    let stopped = false;

    const open = () => {
      if (stopped) return;
      try {
        socket = connect(liveUrl());
      } catch {
        retry();
        return;
      }
      socket.onopen = () => {
        attempt = 0;
        socketRef.current = socket;
        setSince(performance.now());
        setStatus("live");
      };
      socket.onmessage = (event: MessageEvent) => {
        let message: unknown;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message && typeof message === "object" && typeof (message as { type?: unknown }).type === "string") {
          for (const l of listeners.current) l(message as LiveMessage);
        }
      };
      socket.onclose = () => {
        socketRef.current = null;
        setStatus("offline");
        retry();
      };
    };
    const retry = () => {
      if (stopped) return;
      timer = window.setTimeout(open, BACKOFF[Math.min(attempt++, BACKOFF.length - 1)]);
    };

    open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      socketRef.current = null;
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [connect]);

  const send = useCallback((message: unknown) => {
    const s = socketRef.current;
    if (!s || s.readyState !== 1) return false;
    s.send(JSON.stringify(message));
    return true;
  }, []);
  const subscribe = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    return () => void listeners.current.delete(listener);
  }, []);
  const value = useMemo(() => ({ status, send, subscribe, since }), [status, send, subscribe, since]);

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useServerStatus(): ServerStatus {
  return useContext(LiveContext).status;
}

export function useLive(): Live {
  return useContext(LiveContext);
}

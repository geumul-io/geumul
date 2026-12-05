// Whether the local server is there: the page holds a WebSocket open to it.
// The status bar's dot is this socket, and when it drops the offline banner
// shows. The page keeps trying to reconnect, a little slower each time.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type ServerStatus = "connecting" | "live" | "offline";

const LiveContext = createContext<ServerStatus>("connecting");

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
        setStatus("live");
      };
      socket.onclose = () => {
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
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [connect]);

  return <LiveContext.Provider value={status}>{children}</LiveContext.Provider>;
}

export function useServerStatus(): ServerStatus {
  return useContext(LiveContext);
}

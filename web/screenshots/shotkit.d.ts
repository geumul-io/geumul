// shotkit ships no types: what capture.ts uses of it.

declare module "shotkit" {
  export function capture(spec: Record<string, unknown>, opts?: { log?: (msg: string) => void }): Promise<{ base64: string; ms: { total: number } }>;
  export function shutdown(): Promise<void>;
}

declare module "*/shotkit/src/app.mjs" {
  export function ensureMockServer(opts?: { log?: (msg: string) => void }): Promise<string>;
  export function stopMockServer(): void;
}

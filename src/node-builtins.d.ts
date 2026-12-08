// Minimal ambient declarations for the Node built-ins src/worker.ts imports, so `tsc -p .`
// type-checks without @types/node. The worker runs in Orca's Node process, where these modules
// are always present; the declarations only need to cover what the worker uses.
declare module 'node:child_process' {
  export function execFile(
    command: string,
    args: readonly string[],
    options: { timeout?: number; maxBuffer?: number },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): void
}
declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readdir(
    path: string,
    options: { withFileTypes: true }
  ): Promise<{ name: string; isDirectory(): boolean }[]>
  export function stat(path: string): Promise<{ isFile(): boolean; size: number }>
}
declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean })
    prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[] }
    close(): void
  }
}
declare module 'node:os' {
  export function homedir(): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
// Minimal built-in Node.js runtime declarations for zero-dependency TypeScript type-checking.

declare const process: {
  readonly execPath: string
  readonly platform: string
  readonly env: Record<string, string | undefined>
}

interface NodeBuffer extends Uint8Array {
  subarray(begin?: number, end?: number): NodeBuffer
  toString(encoding?: 'utf8' | 'hex' | 'base64'): string
}

type Buffer = NodeBuffer

declare const Buffer: {
  alloc(size: number): NodeBuffer
  allocUnsafe(size: number): NodeBuffer
  from(input: string | ArrayLike<number> | ArrayBufferView, encoding?: 'utf8' | 'hex' | 'base64'): NodeBuffer
  concat(list: ReadonlyArray<Uint8Array>, totalLength?: number): NodeBuffer
  byteLength(input: string, encoding?: 'utf8'): number
}

declare module 'node:fs' {
  export interface Stats {
    readonly dev: number
    readonly ino: number
    readonly size: number
    readonly mtimeMs: number
    isFile(): boolean
    isDirectory(): boolean
    isSymbolicLink(): boolean
  }
  export interface Dirent {
    readonly name: string
    isDirectory(): boolean
    isFile(): boolean
    isSymbolicLink(): boolean
  }
  export interface FSWatcher {
    close(): void
    on(event: 'error', listener: (err: Error) => void): this
  }
  export function existsSync(path: string): boolean
  export function statSync(path: string): Stats
  export function lstatSync(path: string): Stats
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[]
  export function readdirSync(path: string): string[]
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function readFileSync(path: string): NodeBuffer
  export function writeFileSync(path: string, content: string | Uint8Array, encoding?: 'utf8'): void
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function mkdtempSync(prefix: string): string
  export function symlinkSync(target: string, path: string): void
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
  export function openSync(path: string, flags: 'r'): number
  export function readSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null
  ): number
  export function closeSync(fd: number): void
  export function realpathSync(path: string): string
  export function watch(
    filename: string,
    options?: { recursive?: boolean; persistent?: boolean },
    listener?: (eventType: 'rename' | 'change', filename: string | null) => void
  ): FSWatcher

  const fsDefault: {
    existsSync: typeof existsSync
    statSync: typeof statSync
    lstatSync: typeof lstatSync
    readdirSync: typeof readdirSync
    readFileSync: typeof readFileSync
    writeFileSync: typeof writeFileSync
    mkdirSync: typeof mkdirSync
    mkdtempSync: typeof mkdtempSync
    symlinkSync: typeof symlinkSync
    rmSync: typeof rmSync
    openSync: typeof openSync
    readSync: typeof readSync
    closeSync: typeof closeSync
    realpathSync: typeof realpathSync
    watch: typeof watch
  }
  export default fsDefault
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
  const osDefault: {
    homedir: typeof homedir
    tmpdir: typeof tmpdir
  }
  export default osDefault
}

declare module 'node:path' {
  export const win32: {
    dirname: typeof dirname
    join: typeof join
    normalize: typeof normalize
  }
  export const posix: {
    basename: typeof basename
    dirname: typeof dirname
    join: typeof join
    normalize: typeof normalize
  }
  export const sep: string
  export function join(...paths: string[]): string
  export function resolve(...paths: string[]): string
  export function relative(from: string, to: string): string
  export function isAbsolute(path: string): boolean
  export function basename(path: string, suffix?: string): string
  export function extname(path: string): string
  export function dirname(path: string): string
  export function normalize(path: string): string
  const pathDefault: {
    win32: typeof win32
    posix: typeof posix
    sep: string
    join: typeof join
    resolve: typeof resolve
    relative: typeof relative
    isAbsolute: typeof isAbsolute
    basename: typeof basename
    extname: typeof extname
    dirname: typeof dirname
    normalize: typeof normalize
  }
  export default pathDefault
}

declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      timeout?: number
      maxBuffer?: number
      signal?: AbortSignal
      killSignal?: string
      env?: Record<string, string | undefined>
    },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:test' {
  export interface TestContext {
    name: string
  }
  export function describe(name: string, fn: () => void | Promise<void>): void
  export function it(name: string, fn: (t: TestContext) => void | Promise<void>): void
  export function test(name: string, fn: (t: TestContext) => void | Promise<void>): void
  export function before(fn: () => void | Promise<void>): void
  export function after(fn: () => void | Promise<void>): void
  export function beforeEach(fn: () => void | Promise<void>): void
  export function afterEach(fn: () => void | Promise<void>): void
}

declare module 'node:assert/strict' {
  function assert(value: unknown, message?: string): asserts value
  namespace assert {
    export function ok(value: unknown, message?: string): asserts value
    export function equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T
    export function notEqual(actual: unknown, expected: unknown, message?: string): void
    export function deepEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T
    export function notDeepEqual(actual: unknown, expected: unknown, message?: string): void
    export function match(value: string, pattern: RegExp, message?: string): void
    export function throws(fn: () => unknown, expected?: RegExp | Error | ((err: unknown) => boolean)): void
    export function rejects(
      promise: Promise<unknown> | (() => Promise<unknown>),
      expected?: RegExp | Error | ((err: unknown) => boolean)
    ): Promise<void>
    export function fail(message?: string): never
  }
  export default assert
}

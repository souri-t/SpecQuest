import { spawn } from 'node:child_process';
import { basename } from 'node:path';

export class Problem extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function requireThat(condition: unknown, message: string, status = 400): asserts condition {
  if (!condition) throw new Problem(status, message);
}

export function cleaned(value: unknown, max: number) {
  requireThat(typeof value === 'string' && value.length <= max, `${max}文字以内で入力してください。`);
  return value.trim();
}

export const missing = (message: string) => new Problem(404, message);

export function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function includes<T>(values: readonly T[], value: unknown): value is T {
  return values.some((item) => item === value);
}

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
  timeout?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export async function run(binary: string, args: string[], { cwd, env = process.env, input,
  timeout = 30000, maxBytes = 1024 * 1024, signal }: CommandOptions = {}): Promise<Buffer> {
  signal?.throwIfAborted();
  return await new Promise<Buffer>((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = spawn(binary, args, { cwd, env, detached: group, stdio: ['pipe', 'pipe', 'pipe'] });
    const buffers: Buffer[] = [];
    let bytes = 0;
    let stderr = '';
    let failure: Error | undefined;
    const end = (reason: string) => {
      failure ??= new Error(reason);
      if (!group) child.kill('SIGKILL');
      else if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if (fields(error).code !== 'ESRCH') child.kill('SIGKILL');
        }
      }
    };
    const abort = () => end('aborted');
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => end('timeout'), timeout);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) end('output limit');
      else buffers.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8').slice(0, 8192 - stderr.length);
    });
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      if (failure) reject(failure);
      else if (code !== 0) reject(Object.assign(new Error(`${basename(binary)} exited with ${code}`), { stderr, code }));
      else resolve(Buffer.concat(buffers));
    });
    child.stdin.end(input);
  });
}

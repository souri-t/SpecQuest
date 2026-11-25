import { spawn } from 'node:child_process';
import { basename } from 'node:path';

export const analysisLimit = 48 * 1024;
export const feedbackTypes = ['Recognized', 'NewAwareness', 'RecognitionMismatch', 'Discomfort'];
export const statuses = ['Pending', 'Investigating', 'Resolved'];
export const causes = ['SpecificationError', 'Misunderstanding', 'MissingSpecification', 'Ambiguity', 'ImplementationMismatch', 'QuestionError', 'Other'];

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireThat(condition, message, status = 400) {
  if (!condition) throw new Problem(status, message);
}

export function cleaned(value, max) {
  requireThat(typeof value === 'string' && value.length <= max, `${max}文字以内で入力してください。`);
  return value.trim();
}

export const missing = (message) => new Problem(404, message);

export async function run(binary, args, { cwd, env = process.env, input, timeout = 30000, maxBytes = 1024 * 1024 } = {}) {
  return await new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = spawn(binary, args, { cwd, env, detached: group, stdio: ['pipe', 'pipe', 'pipe'] });
    const buffers = [];
    let bytes = 0;
    let stderr = '';
    let failure;
    const end = (reason) => {
      failure ??= new Error(reason);
      if (!group) child.kill('SIGKILL');
      else if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') child.kill('SIGKILL');
        }
      }
    };
    const timer = setTimeout(() => end('timeout'), timeout);
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) end('output limit');
      else buffers.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8').slice(0, 8192 - stderr.length);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (code !== 0) reject(Object.assign(new Error(`${basename(binary)} exited with ${code}`), { stderr, code }));
      else resolve(Buffer.concat(buffers));
    });
    child.stdin.end(input);
  });
}

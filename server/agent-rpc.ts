import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export type RpcMessage = Record<string, any>;

export function connectAgentRpc(path: string, args: string[], cwd: string, env: NodeJS.ProcessEnv,
  onMessage: (message: RpcMessage) => void, onExit: (error: Error) => void) {
  const child = spawn(path, args, { cwd, env });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, { resolve: (value: RpcMessage) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let closed = false;
  let stderr = '';
  let escalation: ReturnType<typeof setTimeout> | undefined;

  function write(message: object) {
    if (closed) throw new Error('The local agent process has closed.');
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  function finish(error: Error) {
    clearTimeout(escalation);
    if (closed) return;
    closed = true;
    lines.close();
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    onExit(error);
  }

  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-1800); });
  child.stdin.on('error', () => { /* The process may exit with a pending write. */ });
  child.on('error', finish);
  child.on('close', (code) => finish(new Error(stderr.trim() || `The local agent process exited (${code ?? 'stopped'}).`)));
  lines.on('line', (line) => {
    let message: RpcMessage;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') return;
    const request = !message.method ? pending.get(message.id) : undefined;
    if (!request) {
      onMessage(message);
      return;
    }
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message ?? 'The agent request failed.'));
    else request.resolve(message.result ?? {});
  });

  return {
    request(method: string, params = {}) {
      return new Promise<RpcMessage>((resolve, reject) => {
        const id = ++nextId;
        write({ id, method, params });
        pending.set(id, { resolve, reject });
      });
    },
    notify(method: string, params?: object) { write({ method, params }); },
    respond(id: string | number, result: object) { write({ id, result }); },
    reject(id: string | number, code: number, message: string) { write({ id, error: { code, message } }); },
    close() {
      if (closed || escalation) return;
      child.stdin.end();
      child.kill('SIGTERM');
      escalation = setTimeout(() => child.kill('SIGKILL'), 3000);
      escalation.unref();
    },
  };
}

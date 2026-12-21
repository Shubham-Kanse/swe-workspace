import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';

function theme(dark: boolean) {
  return dark
    ? { background: '#171717', foreground: '#e5e5e5', cursor: '#f5f5f5', selectionBackground: '#525252' }
    : { background: '#ffffff', foreground: '#262626', cursor: '#171717', selectionBackground: '#d4d4d4' };
}

export default function AgentTerminal({ sessionId, dark }: { sessionId: string; dark: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<Terminal | null>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const terminal = new Terminal({
      fontFamily: 'Geist Mono, Menlo, monospace',
      fontSize: 12,
      cursorStyle: 'bar',
      scrollback: 5_000,
      disableStdin: true,
      theme: theme(document.documentElement.classList.contains('dark')),
    });
    instance.current = terminal;
    terminal.open(element);
    terminal.focus();

    const url = new URL('/api/agent-terminal', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('id', sessionId);
    let socket: WebSocket | undefined;
    let disposed = false;
    let retry: number | undefined;

    function send(message: object) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    }

    function fit() {
      const bounds = element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!element || !bounds?.width || !bounds.height) return;
      const viewport = element.querySelector<HTMLElement>('.xterm-viewport');
      const scrollbar = viewport ? viewport.offsetWidth - viewport.clientWidth : 0;
      const cols = Math.max(2, Math.min(320, Math.floor((element.clientWidth - scrollbar) * terminal.cols / bounds.width)));
      const rows = Math.max(2, Math.min(200, Math.floor(element.clientHeight * terminal.rows / bounds.height)));
      if (terminal.cols !== cols || terminal.rows !== rows) terminal.resize(cols, rows);
    }

    function connect() {
      const connection = new WebSocket(url);
      socket = connection;
      connection.onopen = () => {
        terminal.reset();
        fit();
        send({ type: 'resize', cols: terminal.cols, rows: terminal.rows });
      };
      connection.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.type === 'output') terminal.write(message.data);
        if (message.type === 'status') {
          terminal.options.disableStdin = message.status !== 'running';
          if (message.status === 'running') {
            fit();
            send({ type: 'resize', cols: terminal.cols, rows: terminal.rows });
          }
        }
      };
      connection.onclose = () => {
        terminal.options.disableStdin = true;
        if (!disposed) retry = window.setTimeout(connect, 1500);
      };
    }

    const input = terminal.onData((data) => send({ type: 'input', data }));
    const resize = terminal.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }));
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    void document.fonts.ready.then(() => { if (!disposed) fit(); });
    const frame = requestAnimationFrame(connect);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(retry);
      observer.disconnect();
      input.dispose();
      resize.dispose();
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = null;
        socket.close();
      }
      terminal.dispose();
      instance.current = null;
    };
  }, [sessionId]);

  useEffect(() => {
    if (instance.current) instance.current.options.theme = theme(dark);
  }, [dark]);

  return <div className="terminal-surface" ref={host} aria-label="Interactive terminal" />;
}

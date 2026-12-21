import type { IncomingMessage } from 'node:http';

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function isLoopbackRequest(request: IncomingMessage): boolean {
  return LOOPBACK_HOST.test(request.headers.host ?? '') &&
    LOOPBACK_ADDRESSES.has(request.socket.remoteAddress ?? '');
}

export function isSameOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return false;
  const host = request.headers.host;
  return origin === `http://${host}` || origin === `https://${host}`;
}

/** Local privileged APIs accept requests from the workspace's own browser origin. */
export function isWorkspaceRequest(request: IncomingMessage, service?: string): boolean {
  return isLoopbackRequest(request) &&
    request.headers['sec-fetch-site'] === 'same-origin' &&
    (!request.headers.origin || isSameOrigin(request)) &&
    (service === undefined || request.headers['x-swe-workspace'] === service);
}

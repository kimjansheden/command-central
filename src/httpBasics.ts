import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { CentralRequestSchema, type CentralRequest } from './config';
import { StartRefused } from './startFolders';

/** Every response stays on its origin; snapshots and receipts are never cached. */
export function securityHeaders(response: ServerResponse): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
}

/** Returns fixed messages or allowlisted backend results, never exception bodies. */
export function json(
  response: ServerResponse,
  status: number,
  value: unknown,
): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(value));
}

/** Answers a failed request: a refused start says why, anything else gives no detail. */
export function jsonFailure(response: ServerResponse, error: unknown): void {
  if (error instanceof StartRefused)
    return json(response, 422, { error: error.message });
  json(response, 503, {
    error: 'Begäran misslyckades. Tidigare data och kvitton har bevarats.',
  });
}

/** True when the request declares a JSON body; form submissions cannot reach an action. */
export function isJson(request: IncomingMessage): boolean {
  return request.headers['content-type']?.split(';')[0] === 'application/json';
}

/** Reads a bounded raw body; null when it is larger than `maxBytes`. */
export async function readBody(
  request: IncomingMessage,
  maxBytes: number,
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += part.length;
    if (size > maxBytes) return null;
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

/** Parses JSON text; null when it is not JSON. */
export function parseJson(body: Buffer | null): unknown {
  if (body === null) return null;
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

/** Reads a bounded JSON body; null when it is too large or not JSON. */
export async function readJson(
  request: IncomingMessage,
  maxBytes: number,
): Promise<unknown> {
  return parseJson(await readBody(request, maxBytes));
}

/** The largest command body accepted (1 MiB: bulk chat actions carry many chat keys). */
export const MAX_ACTION_BYTES = 1024 * 1024;

/** Parses one command; malformed commands cannot invoke an action. */
export function parseAction(value: unknown): CentralRequest | null {
  const parsed = CentralRequestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The largest command the local dashboard may send (32 MiB): a register import
 * carries the whole inventory and its sources. The phone keeps MAX_ACTION_BYTES.
 */
export const MAX_LOCAL_ACTION_BYTES = 32 * 1024 * 1024;

/** Reads one local command; malformed or oversized commands cannot invoke an action. */
export async function readAction(
  request: IncomingMessage,
): Promise<CentralRequest | null> {
  return parseAction(await readJson(request, MAX_LOCAL_ACTION_BYTES));
}

/**
 * Accepts only requests addressed to `origin`: the Host must match, a browser
 * Origin must equal it, and POST must carry it. DNS rebinding and cross-site
 * forms are refused.
 */
export function originAllowed(
  request: IncomingMessage,
  origin: string,
): boolean {
  return (
    addressedTo(request, origin) &&
    (request.method !== 'POST' || request.headers.origin === origin)
  );
}

/**
 * The Host matches `origin`, a browser Origin, if any, equals it, and the
 * request is not cross-site. Writes may still lack an Origin; callers that
 * accept that must authenticate the request another way.
 */
export function addressedTo(request: IncomingMessage, origin: string): boolean {
  if (request.headers.host !== new URL(origin).host) return false;
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  const declared = request.headers.origin;
  return declared === undefined || declared === origin;
}

/** Serves only files present in the startup asset map, independently of API routing. */
export function serveAsset(
  pathname: string,
  response: ServerResponse,
  files: ReadonlyMap<string, Buffer>,
): void {
  const contents = files.get(pathname);
  if (!contents) return json(response, 404, { error: 'Not found' });
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  };
  const mime =
    pathname === '/'
      ? 'text/html'
      : (types[path.extname(pathname)] ?? 'application/octet-stream');
  response.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8` });
  response.end(contents);
}

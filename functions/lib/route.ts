/** Tiny zero-dependency router: ordered routes, named params, explicit methods. */
import type { Env } from './types';
import { notFound } from './http';

export interface Ctx {
  request: Request;
  env: Env;
  params: Record<string, string>;
  url: URL;
  /** cookies the handler wants to set on the response */
  cookies: string[];
}

export type Handler = (ctx: Ctx) => Promise<Response> | Response;

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  pattern: string;
  handler: Handler;
}

export interface Compiled extends Route {
  parts: string[];
}

export const routes: Compiled[] = [];

export function route(method: Route['method'], pattern: string, handler: Handler): void {
  // Patterns are written with the /api prefix for readability; the dispatcher
  // works on the path *after* /api, so drop it here once and for all.
  const parts = pattern.split('/').filter(Boolean);
  if (parts[0] === 'api') parts.shift();
  routes.push({ method, pattern, handler, parts });
}

/** Register a group of handlers with a shared prefix. */
export function group(prefix: string, defs: [Route['method'], string, Handler][]): void {
  for (const [method, path, handler] of defs) route(method, prefix + path, handler);
}

function matches(parts: string[], pathParts: string[]): Record<string, string> | null {
  if (parts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const v = pathParts[i]!;
    if (p.startsWith(':')) {
      if (!v) return null;
      params[p.slice(1)] = decodeURIComponent(v);
    } else if (p !== v) {
      return null;
    }
  }
  return params;
}

export async function dispatch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathParts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const method = request.method.toUpperCase();

  let pathMatched = false;
  for (const r of routes) {
    const params = matches(r.parts, pathParts);
    if (!params) continue;
    pathMatched = true;
    if (r.method !== method) continue;
    const ctx: Ctx = { request, env, params, url, cookies: [] };
    const res = await r.handler(ctx);
    for (const c of ctx.cookies) res.headers.append('set-cookie', c);
    return res;
  }

  if (pathMatched) throw notFound('Wrong method for that endpoint.');
  throw notFound('No such API endpoint.');
}

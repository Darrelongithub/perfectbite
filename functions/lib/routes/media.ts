/**
 * GET /api/media/:id — owner-uploaded product photos served straight from D1.
 * Immutable content (content-addressed id), so it is cached hard at the edge.
 */
import { notFound } from '../http';
import { group, type Handler } from '../route';

const getMedia: Handler = async ({ env, params }) => {
  const id = String(params.id ?? '');
  if (!/^[a-f0-9]{8,32}$/.test(id)) throw notFound('No such image.');
  const row = await env.DB.prepare('SELECT mime, bytes FROM media WHERE id = ?')
    .bind(id)
    .first<{ mime: string; bytes: ArrayBuffer }>();
  if (!row) throw notFound('No such image.');
  return new Response(row.bytes, {
    headers: {
      'content-type': row.mime,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff'
    }
  });
};

group('/api', [['GET', '/media/:id', getMedia]]);

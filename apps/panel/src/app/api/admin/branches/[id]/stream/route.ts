import type { NextRequest } from 'next/server';
import { proxyAdminStream } from './stream-proxy';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(request: NextRequest): Promise<Response> {
  return proxyAdminStream(request);
}

/**
 * Next answers HEAD with the GET handler by default, which would open (and hold) an upstream
 * stream for a response with no body. The API refuses HEAD on the stream too (405).
 */
export function HEAD(): Response {
  return new Response(null, {
    status: 405,
    headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
  });
}

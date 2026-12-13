import serverless from 'serverless-http';
import { app, finalizeServerlessRequest, prepareServerlessRequest } from '../../server.ts';

const expressHandler = serverless(app);

interface NetlifyEvent {
  path?: string;
  rawUrl?: string;
  httpMethod?: string;
  [key: string]: unknown;
}

function normalizeApiPath(rawPath: string): string {
  let p = String(rawPath || '/');
  if (p.startsWith('/.netlify/functions/api')) {
    p = p.slice('/.netlify/functions/api'.length) || '/';
  }
  if (!p.startsWith('/api/') && p !== '/api') {
    p = `/api${p.startsWith('/') ? p : `/${p}`}`;
  }
  return p;
}

export const handler = async (event: NetlifyEvent, context: Record<string, unknown>) => {
  await prepareServerlessRequest();

  const normalizedEvent: NetlifyEvent = {
    ...event,
    path: normalizeApiPath(String(event.path || '/')),
  };

  const response = await expressHandler(normalizedEvent as never, context as never);
  await finalizeServerlessRequest(String(event.httpMethod || 'GET'));
  return response;
};

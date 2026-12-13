// The phone writes its profile here; the worker behind it owns the record.
const WORKER = 'https://quran-rooms-profile.ahmedghonim0007.workers.dev';

export async function onRequest(context) {
  const { request } = context;
  if (request.method !== 'POST') return new Response('method', { status: 405 });
  const body = await request.text();
  return fetch(`${WORKER}/api/publish`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

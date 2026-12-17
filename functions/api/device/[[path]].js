// الحساب بلا جوجل: the session a phone trades its own profile secret for.
//
// Reached on the app's own domain like every other call; the worker behind it
// verifies the secret and signs the session, so this only forwards.
const WORKER = 'https://quran-rooms-profile.ahmedghonim0007.workers.dev';

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const target = WORKER + url.pathname + url.search;

  const res = await fetch(target, {
    method: request.method,
    headers: request.headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
}

// The call-minute pool, reached on the app's own domain.
//
// The counter itself is a Durable Object on the profile worker; the phone only
// ever talks to ghonim-dml.pages.dev, the one host the app already depends on.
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

// The app's own domain, in front of the worker.
//
// The worker behind it verifies the Google ID token and decides who may enter
// a call; this only forwards, so the phone keeps talking to the one host it
// already depends on and never learns where the calls really run.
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

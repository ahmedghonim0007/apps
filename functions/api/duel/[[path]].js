// The duel rooms, reached on the app's own domain.
//
// The room itself is a Durable Object on the profile worker, but the phone
// talks to ghonim-dml.pages.dev and nothing else: that is the one host the app
// already depends on everywhere, and a duel must not add a second one.
const WORKER = 'https://quran-rooms-profile.ahmedghonim0007.workers.dev';

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const target = WORKER + url.pathname + url.search;

  if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
    // The upgrade only survives when the original request is handed over
    // whole; a fresh init would drop it.
    const res = await fetch(new Request(target, request));
    return new Response(null, { status: 101, webSocket: res.webSocket });
  }

  const res = await fetch(target, {
    method: request.method,
    headers: request.headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
}

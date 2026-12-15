// The duel rooms, reached on the app's own domain.
//
// The room itself is a Durable Object on the profile worker, but the phone
// talks to ghonim-dml.pages.dev and nothing else: that is the one host the app
// already depends on everywhere, and a duel must not add a second one. This
// passes the request through, including the websocket upgrade, so the socket
// is still the room's own.
const WORKER = 'https://quran-rooms-profile.ahmedghonim0007.workers.dev';

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const target = WORKER + url.pathname + url.search;

  // A websocket upgrade has to keep its headers exactly as they came.
  const headers = new Headers(request.headers);
  const init = {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
  };
  const res = await fetch(target, init);
  return new Response(res.body, {
    status: res.status,
    headers: res.headers,
    webSocket: res.webSocket,
  });
}

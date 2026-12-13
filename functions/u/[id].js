// /u/<id> on the store's own domain. Every link this app hands out lives on
// ghonim-dml.pages.dev, so a shared profile page lives there too; the page
// itself is built by the profile worker, which owns the data.
const WORKER = 'https://quran-rooms-profile.ahmedghonim0007.workers.dev';

export async function onRequest(context) {
  const { params, request } = context;
  const id = Array.isArray(params.id) ? params.id.join('/') : params.id;
  const origin = new URL(request.url).origin;
  const res = await fetch(`${WORKER}/u/${encodeURIComponent(id)}`, {
    headers: { 'x-public-origin': origin },
  });
  const type = res.headers.get('content-type') || '';
  if (!type.includes('text/html')) return res;
  // Absolute URLs inside the page point at the worker; on this domain they
  // must point here, or a shared preview would show a different host.
  const html = (await res.text()).split(WORKER).join(origin);
  return new Response(html, {
    status: res.status,
    headers: {
      'content-type': type,
      'cache-control': res.headers.get('cache-control') || 'public, max-age=60',
    },
  });
}

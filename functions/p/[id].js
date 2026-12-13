const WORKER = 'https://quran-rooms-profile.ahmedghonim0007.workers.dev';

export async function onRequest(context) {
  const { params } = context;
  const id = Array.isArray(params.id) ? params.id.join('/') : params.id;
  return fetch(`${WORKER}/p/${encodeURIComponent(id)}`);
}

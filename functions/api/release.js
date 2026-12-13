// صفحة التطبيق بتاخد بيانات آخر إصدار من هنا بدل ما تقراها من جيت هاب بنفسها.
// السبب: ملف update.json (اللي فيه حجم الباتش) بيتحمّل من لينك إصدار، وجيت هاب
// مابيرجّعش CORS على اللينك ده، فالمتصفح مايقدرش يقراه. السيرفر بيقراه هنا
// وبيرجّع الأرقام اللي الصفحة محتاجها بس.
const OWNER = 'ahmedghonim0007';

function json(body, status, maxAge) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=' + (maxAge || 300),
    },
  });
}

function newestFirst(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] || 0) - (pa[i] || 0);
    if (d) return d;
  }
  return 0;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const repo = (url.searchParams.get('repo') || 'quran-rooms-app').replace(/[^A-Za-z0-9._-]/g, '');
  const api = await fetch(`https://api.github.com/repos/${OWNER}/${repo}/releases/latest`, {
    headers: { 'user-agent': 'apps-site', accept: 'application/vnd.github+json' },
  });
  if (!api.ok) {
    const detail = await api.text();
    return json({ error: 'release', status: api.status, detail: detail.slice(0, 300) }, 502, 0);
  }
  const m = await api.json();
  const assets = m.assets || [];
  const apk = assets.find((a) => /\.apk$/i.test(a.name || '')) || assets[0];
  const version = String(m.tag_name || '').replace(/^v/i, '').trim();
  if (!version) return json({ error: 'version' }, 502, 0);

  let patch = null;
  const man = assets.find((a) => /^update\.json$/i.test(a.name || ''));
  if (man && man.browser_download_url) {
    try {
      const r = await fetch(man.browser_download_url, { headers: { 'user-agent': 'apps-site' } });
      if (r.ok) {
        const u = await r.json();
        const patches = (u && u.patches) || {};
        const olds = Object.keys(patches).filter((k) => k !== version).sort(newestFirst);
        const from = olds[0];
        if (from && patches[from] && Number(patches[from].size) > 0) {
          patch = { from, size: Number(patches[from].size) };
        }
      }
    } catch (e) {
      patch = null;
    }
  }

  return json({
    version,
    apkSize: Number(apk && apk.size) || 0,
    apkUrl: (apk && apk.browser_download_url) || '',
    patch,
  });
}

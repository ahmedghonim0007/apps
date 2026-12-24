// Public profile pages for سكون.
//
// One fixed link per person: /u/<id>. It opens in any browser, with no app and
// no sign-in, and shows only what the person chose to publish: name, country,
// picture. The phone writes its own record with a secret it keeps locally, so
// nobody else can change it, and nobody can read anything that was not
// published here.
//
//   GET  /u/<id>        the page (Arabic, RTL, ready to be previewed in a chat)
//   GET  /p/<id>        the same record as JSON
//   GET  /a/<id>        the picture
//   POST /api/publish   the phone's write: {id, secret, name, country, cc, bio, photo, photoType}

import { findBlocked } from './moderation.js';

const CORS = {
  'access-control-allow-origin': '*',
  // A browser sends the token in a header, and a preflight that does not name
  // it blocks every call from the web build.
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

const MAX_PHOTO = 700 * 1024; // base64 characters, about 500 KB of picture
const APP_PAGE = 'https://ghonim-dml.pages.dev/app?a=quran-rooms';

/// POST /api/account/forget {id, secret} — the profile takes itself off the
/// server: the record, the picture and its place in the directory. The secret
/// it was published with is the whole proof, and a wrong one answers exactly
/// like an unknown id.
/// إشعارات الشات: this browser's push subscription, filed under the account
/// whose Google token signed the request. One row per person, and a person may
/// have more than one browser.
async function pushSubscribe(req, env, remove) {
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const auth = String(req.headers.get('authorization') || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const claims = token ? await verifyIdToken(token, env) : null;
  const uid = claims && claims.sub ? String(claims.sub) : '';
  if (!uid) return json({ error: 'no_token' }, 401);
  const key = 'push:' + uid;
  let list = [];
  try {
    list = (await env.PROFILES.get(key, { type: 'json' })) || [];
  } catch (e) {
    list = [];
  }
  if (!Array.isArray(list)) list = [];
  const sub = body.sub || null;
  const endpoint = String((sub && sub.endpoint) || body.endpoint || '');
  if (!endpoint) return json({ error: 'no_endpoint' }, 400);
  if (remove) {
    list = list.filter((x) => x && x.endpoint !== endpoint);
  } else {
    list = list.filter((x) => x && x.endpoint !== endpoint);
    list.push({
      endpoint,
      keys: (sub && sub.keys) || null,
      kind: String(body.kind || 'web'),
      at: Date.now(),
    });
    if (list.length > 8) list = list.slice(-8);
  }
  await env.PROFILES.put(key, JSON.stringify(list));
  return json({ ok: true, count: list.length });
}

async function accountForget(req, env) {  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const id = String(body.id || '').trim().toLowerCase();
  const secret = String(body.secret || '');
  if (!/^[a-z0-9]{6,16}$/.test(id) || secret.length < 16) {
    return json({ error: 'forbidden' }, 403);
  }
  let rec = null;
  try {
    rec = await env.PROFILES.get('p:' + id, { type: 'json' });
  } catch (e) {
    rec = null;
  }
  if (!rec || rec.secret !== secret) return json({ error: 'forbidden' }, 403);
  try {
    await env.PROFILES.delete('p:' + id);
    await idxDel(env, 'p:', 'p:' + id);
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, id });
}

/// ── المخزن ─────────────────────────────────────────────────────────────────
///
/// Everything the app keeps — a profile, a post, a comment, a line of chat, a
/// picture — used to live in Cloudflare's KV, and that was fine until the reels
/// catalogue filled the account's free write allowance (a thousand writes a
/// day, shared by the whole account). The day it filled up, every write here
/// answered 503 and nothing saved: no message, no post, no comment, no picture.
///
/// So the social data now lives in one Durable Object, whose own storage has
/// its own allowance and does not care what the catalogue does. The object
/// speaks the same four calls the rest of this file already uses — get, put,
/// delete, list — so nothing above this line had to change. A key that is still
/// only in KV answers through the read-through below and moves over on the way.
const STORE_VALUE_MAX = 1800000; // a picture or a recording too big for one row

export class Store {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(req) {
    const url = new URL(req.url);
    const op = url.pathname.replace(/^\/+/, '');
    let body = {};
    try {
      body = await req.json();
    } catch (e) {}
    const st = this.state.storage;
    if (op === 'get') {
      const v = await st.get(String(body.k || ''));
      return json({ v: v === undefined ? null : v });
    }
    if (op === 'getmany') {
      const list = Array.isArray(body.k) ? body.k.map((x) => String(x)) : [];
      const out = {};
      if (!list.length) return json({ v: out });
      let got = null;
      try {
        got = await st.get(list);
      } catch (e) {
        got = null;
      }
      for (const k of list) {
        const v = got && typeof got.get === 'function' ? got.get(k) : undefined;
        out[k] = v === undefined ? null : v;
      }
      return json({ v: out });
    }
    if (op === 'put') {
      const k = String(body.k || '');
      if (!k) return json({ error: 'bad key' }, 400);
      await st.put(k, String(body.v === undefined ? '' : body.v));
      return json({ ok: true });
    }
    if (op === 'delete') {
      await st.delete(String(body.k || ''));
      return json({ ok: true });
    }
    if (op === 'list') {
      const prefix = String(body.prefix || '');
      const limit = Math.max(1, Math.min(10000, Number(body.limit) || 1000));
      const found = await st.list({ prefix, limit });
      const keys = [];
      for (const k of found.keys()) keys.push(k);
      return json({ keys });
    }
    if (op === 'seed') {
      // One time: everything the KV still holds moves into this object. The
      // marker is written last, so a half-done seed runs again next time.
      if (await st.get('seed:done')) return json({ ok: true, skipped: true });
      let moved = 0;
      let cursor = '';
      for (let page = 0; page < 40; page++) {
        let listed = null;
        try {
          listed = await this.env.PROFILES.list({
            limit: 1000,
            cursor: cursor || undefined,
          });
        } catch (e) {
          return json({ error: 'seed_list', moved }, 503);
        }
        const keys = (listed && listed.keys) || [];
        for (const one of keys) {
          const name = one && one.name ? one.name : '';
          if (!name) continue;
          let raw = null;
          try {
            raw = await this.env.PROFILES.get(name);
          } catch (e) {
            raw = null;
          }
          if (raw === null || raw === undefined) continue;
          // Too big for one row stays in KV; the read-through still finds it.
          if (String(raw).length > STORE_VALUE_MAX) continue;
          // A key this object already answered with is newer than the copy in
          // KV, so it is never overwritten.
          const have = await st.get(name);
          if (have !== undefined) continue;
          await st.put(name, String(raw));
          moved += 1;
        }
        cursor = (listed && listed.cursor) || '';
        if (!cursor || !listed || listed.list_complete !== false) break;
      }
      await st.put('seed:done', String(Date.now()));
      return json({ ok: true, moved });
    }
    return json({ error: 'bad op' }, 404);
  }
}

/// The four calls, over the object. Anything the object does not have yet is
/// read from KV once and copied in, so no existing key is lost.
function storeFor(env) {
  const stub = env.STORE.get(env.STORE.idFromName('social'));
  const call = async (op, payload) => {
    const r = await stub.fetch('https://store/' + op, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
    if (!r.ok) {
      let why = '';
      try {
        why = (await r.text()).slice(0, 240);
      } catch (e) {
        why = '';
      }
      throw new Error('store ' + op + ' ' + r.status + ' ' + why);
    }
    return r.json();
  };
  const decode = (raw, opts) => {
    if (raw === null || raw === undefined) return null;
    if (opts && opts.type === 'json') {
      try {
        return JSON.parse(raw);
      } catch (e) {
        return null;
      }
    }
    return raw;
  };
  return {
    async get(k, opts) {
      let raw = null;
      try {
        raw = (await call('get', { k })).v;
      } catch (e) {
        raw = null;
      }
      if (raw === null || raw === undefined) {
        try {
          raw = await env.PROFILES.get(k);
        } catch (e) {
          raw = null;
        }
        if (raw === null || raw === undefined) return null;
        if (String(raw).length <= STORE_VALUE_MAX) {
          try {
            await call('put', { k, v: raw });
          } catch (e) {
            // A copy that failed only costs one more KV read next time.
          }
        }
      }
      return decode(raw, opts);
    },
    async getMany(keys, opts) {
      const list = (keys || []).map((k) => String(k));
      const out = {};
      if (!list.length) return out;
      let got = null;
      try {
        got = (await call('getmany', { k: list })).v || {};
      } catch (e) {
        got = null;
      }
      const missing = [];
      for (const k of list) {
        const raw = got ? got[k] : null;
        if (raw === null || raw === undefined) missing.push(k);
        else out[k] = decode(raw, opts);
      }
      for (const k of missing) {
        let raw = null;
        try {
          raw = await env.PROFILES.get(k);
        } catch (e) {
          raw = null;
        }
        if (raw === null || raw === undefined) continue;
        out[k] = decode(raw, opts);
        if (String(raw).length <= STORE_VALUE_MAX) {
          try {
            await call('put', { k, v: raw });
          } catch (e) {
            // A copy that failed only costs one more KV read next time.
          }
        }
      }
      return out;
    },
    async put(k, v) {
      const str = typeof v === 'string' ? v : String(v);
      if (str.length > STORE_VALUE_MAX) {
        // Too big for one row: a picture or a video stays where KV can hold it.
        await env.PROFILES.put(k, str);
        return;
      }
      await call('put', { k, v: str });
    },
    async delete(k) {
      try {
        await call('delete', { k });
      } catch (e) {}
      try {
        await env.PROFILES.delete(k);
      } catch (e) {}
    },
    async list(opts) {
      const prefix = (opts && opts.prefix) || '';
      const limit = (opts && opts.limit) || 1000;
      const { keys } = await call('list', { prefix, limit });
      return { keys: (keys || []).map((name) => ({ name })), list_complete: true };
    },
  };
}

/// نفس الواجهة الأربعة، بس على D1: الجدول kv بديل مباشر لمفاتيح الـKV، وحصته
/// المجانية أوسع بكتير من الأوبجكت (٥ مليون صف قراءة و١٠٠ ألف كتابة في اليوم).
function d1For(env) {
  const db = env.DB;
  const kv = env.PROFILES;
  let ready = false;
  const ensure = async () => {
    if (ready) return;
    await db
      .prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, at INTEGER)')
      .run();
    ready = true;
  };
  const decode = (raw, opts) => {
    if (raw === null || raw === undefined) return null;
    if (opts && opts.type === 'json') {
      try {
        return JSON.parse(raw);
      } catch (e) {
        return null;
      }
    }
    return raw;
  };
  const kvFallback = async (k) => {
    try {
      return await kv.get(k);
    } catch (e) {
      return null;
    }
  };
  return {
    async get(k, opts) {
      const key = String(k);
      await ensure();
      const row = await db.prepare('SELECT v FROM kv WHERE k = ?1').bind(key).first();
      if (row && row.v !== null && row.v !== undefined) return decode(row.v, opts);
      const raw = await kvFallback(key);
      if (raw === null || raw === undefined) return null;
      if (String(raw).length <= STORE_VALUE_MAX) {
        try {
          await this.put(key, raw);
        } catch (e) {}
      }
      return decode(raw, opts);
    },
    async getMany(keys, opts) {
      const list = (keys || []).map((k) => String(k));
      const out = {};
      if (!list.length) return out;
      await ensure();
      for (let i = 0; i < list.length; i += 40) {
        const chunk = list.slice(i, i + 40);
        const marks = chunk.map((_, n) => '?' + (n + 1)).join(',');
        let rows = [];
        try {
          const r = await db
            .prepare('SELECT k, v FROM kv WHERE k IN (' + marks + ')')
            .bind(...chunk)
            .all();
          rows = r.results || [];
        } catch (e) {
          rows = [];
        }
        const got = {};
        for (const row of rows) got[row.k] = row.v;
        for (const k of chunk) {
          if (got[k] !== undefined && got[k] !== null) out[k] = decode(got[k], opts);
        }
      }
      for (const k of list) {
        if (out[k] !== undefined) continue;
        const raw = await kvFallback(k);
        if (raw === null || raw === undefined) continue;
        out[k] = decode(raw, opts);
        if (String(raw).length <= STORE_VALUE_MAX) {
          try {
            await this.put(k, raw);
          } catch (e) {}
        }
      }
      return out;
    },
    async put(k, v) {
      const key = String(k);
      const str = typeof v === 'string' ? v : String(v);
      if (str.length > STORE_VALUE_MAX) {
        await kv.put(key, str);
        return;
      }
      await ensure();
      await db
        .prepare(
          'INSERT INTO kv (k, v, at) VALUES (?1, ?2, ?3) ' +
            'ON CONFLICT(k) DO UPDATE SET v = ?2, at = ?3',
        )
        .bind(key, str, Date.now())
        .run();
    },
    async delete(k) {
      const key = String(k);
      await ensure();
      try {
        await db.prepare('DELETE FROM kv WHERE k = ?1').bind(key).run();
      } catch (e) {}
      try {
        await kv.delete(key);
      } catch (e) {}
    },
    async list(opts) {
      const prefix = (opts && opts.prefix) || '';
      const limit = Math.max(1, Math.min(5000, (opts && opts.limit) || 1000));
      await ensure();
      const r = await db
        .prepare('SELECT k FROM kv WHERE k LIKE ?1 ORDER BY k LIMIT ?2')
        .bind(prefix.replace(/[%_]/g, (c) => '\\' + c) + '%', limit)
        .all();
      return {
        keys: (r.results || []).map((x) => ({ name: x.k })),
        list_complete: true,
      };
    },
  };
}

/// نفس الواجهة، بس على سوبابيز: جدول kv في قاعدة بيانات مجانية حصتها بالحجم مش
/// بعدد الطلبات، فالحيطة والشات ما يقفوش لما رقم الطلبات يعدّي.
function supabaseFor(env) {
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '') + '/rest/v1/kv';
  const key = String(env.SUPABASE_KEY || '');
  const kv = env.PROFILES;
  const heads = { apikey: key, authorization: 'Bearer ' + key };
  const decode = (raw, opts) => {
    if (raw === null || raw === undefined) return null;
    if (opts && opts.type === 'json') {
      try {
        return JSON.parse(raw);
      } catch (e) {
        return null;
      }
    }
    return raw;
  };
  const q = (s) => encodeURIComponent(String(s));
  const kvFallback = async (k) => {
    try {
      return await kv.get(k);
    } catch (e) {
      return null;
    }
  };
  const self = {
    async get(k, opts) {
      const key0 = String(k);
      const r = await fetch(base + '?k=eq.' + q(key0) + '&select=v', { headers: heads });
      if (!r.ok) throw new Error('supabase get ' + r.status);
      const rows = await r.json();
      if (rows && rows.length && rows[0].v !== null) return decode(rows[0].v, opts);
      const raw = await kvFallback(key0);
      if (raw === null || raw === undefined) return null;
      if (String(raw).length <= STORE_VALUE_MAX) {
        try {
          await self.put(key0, raw);
        } catch (e) {}
      }
      return decode(raw, opts);
    },
    async getMany(keys, opts) {
      const list = (keys || []).map((k) => String(k));
      const out = {};
      if (!list.length) return out;
      for (let i = 0; i < list.length; i += 60) {
        const chunk = list.slice(i, i + 60);
        const inside = chunk.map((k) => '"' + k.replace(/"/g, '\\"') + '"').join(',');
        const r = await fetch(base + '?k=in.(' + q(inside) + ')&select=k,v', { headers: heads });
        if (!r.ok) throw new Error('supabase getmany ' + r.status);
        const rows = (await r.json()) || [];
        for (const row of rows) {
          if (row && row.v !== null && row.v !== undefined) out[row.k] = decode(row.v, opts);
        }
      }
      for (const k of list) {
        if (out[k] !== undefined) continue;
        const raw = await kvFallback(k);
        if (raw === null || raw === undefined) continue;
        out[k] = decode(raw, opts);
        if (String(raw).length <= STORE_VALUE_MAX) {
          try {
            await self.put(k, raw);
          } catch (e) {}
        }
      }
      return out;
    },
    async put(k, v) {
      const key0 = String(k);
      const str = typeof v === 'string' ? v : String(v);
      if (str.length > STORE_VALUE_MAX) {
        await kv.put(key0, str);
        return;
      }
      const r = await fetch(base, {
        method: 'POST',
        headers: {
          ...heads,
          'content-type': 'application/json',
          prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify([{ k: key0, v: str, at: Date.now() }]),
      });
      if (!r.ok) throw new Error('supabase put ' + r.status);
    },
    async putMany(entries) {
      const rows = [];
      const now = Date.now();
      for (const pair of entries) {
        const k = String(pair[0]);
        const v = typeof pair[1] === 'string' ? pair[1] : String(pair[1]);
        if (v.length > STORE_VALUE_MAX) {
          await kv.put(k, v);
          continue;
        }
        rows.push({ k, v, at: now });
      }
      if (!rows.length) return 0;
      const r = await fetch(base, {
        method: 'POST',
        headers: {
          ...heads,
          'content-type': 'application/json',
          prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(rows),
      });
      if (!r.ok) throw new Error('supabase putmany ' + r.status);
      return rows.length;
    },
    async delete(k) {
      const key0 = String(k);
      try {
        const r = await fetch(base + '?k=eq.' + q(key0), { method: 'DELETE', headers: heads });
        if (!r.ok) throw new Error('supabase delete ' + r.status);
      } catch (e) {}
      try {
        await kv.delete(key0);
      } catch (e) {}
    },
    async list(opts) {
      const prefix = (opts && opts.prefix) || '';
      const limit = Math.max(1, Math.min(5000, (opts && opts.limit) || 1000));
      const pat = prefix.replace(/[%_]/g, (c) => '\\' + c) + '%';
      const r = await fetch(
        base + '?k=like.' + q(pat) + '&select=k&limit=' + limit + '&order=k.asc',
        { headers: heads },
      );
      if (!r.ok) throw new Error('supabase list ' + r.status);
      const rows = (await r.json()) || [];
      return { keys: rows.map((x) => ({ name: x.k })), list_complete: true };
    },
  };
  return self;
}

/// السوشيال على سوبابيز بس لما المفتاح يتحول: SOCIAL_BACKEND=supabase. لحد ما
/// الدليل يكمّل، الحيطة والشات على الأوبجكت زي ما هم.
function socialFor(env) {
  if (String(env.SOCIAL_BACKEND || '') === 'supabase' && env.SUPABASE_URL && env.SUPABASE_KEY) {
    return supabaseFor(env);
  }
  return env.DB ? d1For(env) : storeFor(env);
}

/// The first request in a fresh isolate moves whatever KV still holds into the
/// object, once. The object remembers it with its own marker, so a restart
/// costs one round trip and nothing else.
let seedTried = false;
async function ensureSeed(env) {
  // البذرة اتعملت خلاص، وكل مفتاح ناقص في الأوبجكت بيتقرا من الـKV أول مرة
  // لوحده (storeFor.get). فالسطر ده كان بيكلم الأوبجكت في كل isolate من غير داعي.
  return;
}

/// الحساب لوحده على KV: طلب الكود وتسجيل الدخول ما يقفوش لو حصة الأوبجكت خلصت.
/// الباقي — البروفايل والحيطة والشات — على الأوبجكت زي ما هو.
const KV_ONLY = ['a:', 'rl:', 'wc:'];
const isKvKey = (k) => KV_ONLY.some((p) => String(k).startsWith(p));

/// The environment the handlers see, with the store standing in for KV, except
/// for the account keys.
function withStore(env) {
  if (!env || !env.STORE || env.__withStore) return env;
  const kv = env.PROFILES;
  const store = socialFor(env);
  const shim = Object.create(env);
  shim.PROFILES = {
    get: (k, o) => (isKvKey(k) ? kv.get(k, o) : store.get(k, o)),
    getMany: async (ks, o) => {
      const keys = (ks || []).map((k) => String(k));
      const out = {};
      const social = keys.filter((k) => !isKvKey(k));
      if (social.length) Object.assign(out, await store.getMany(social, o));
      for (const k of keys.filter(isKvKey)) {
        const v = await kv.get(k, o);
        if (v !== null && v !== undefined) out[k] = v;
      }
      return out;
    },
    put: (k, v, o) => (isKvKey(k) ? kv.put(k, v, o) : store.put(k, v, o)),
    delete: (k) => (isKvKey(k) ? kv.delete(k) : store.delete(k)),
    list: (o) => store.list(o),
  };
  shim.__withStore = true;
  return shim;
}

export default {
  async fetch(req, env) {
    env = withStore(env);
    await ensureSeed(env);
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    // مرة واحدة: كل اللي في الأوبجكت يتنقل سوبابيز.
    if (url.pathname === '/api/admin/social-to-supabase') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      let b = {};
      try {
        b = await req.json();
      } catch (e) {}
      const tok = String(b.token || '');
      const okTok =
        (env.SESSION_SECRET && tok === String(env.SESSION_SECRET)) ||
        (env.MAIL_CLIENT_SECRET && tok === String(env.MAIL_CLIENT_SECRET));
      if (!okTok) return json({ error: 'forbidden' }, 403);
      if (!env.SUPABASE_URL || !env.SUPABASE_KEY) return json({ error: 'no_supabase' }, 503);
      const object = storeFor(env);
      const supa = supabaseFor(env);
      let seen = 0;
      let moved = 0;
      let skipped = 0;
      let failed = 0;
      let firstError = '';
      const skip = Math.max(0, Number(b.skip) || 0);
      const take = Math.max(1, Math.min(200, Number(b.take) || 200));
      try {
        const res = await object.list({ prefix: '', limit: 10000 });
        const all = (res.keys || []).map((x) => (x && x.name ? x.name : x));
        const keys = all.slice(skip, skip + take);
        seen = keys.length;
        // دفععة واحدة: قراءة واحدة من الأوبجكت وكتابة واحدة لسوبابيز، عشان حدود
        // الطلبات الفرعية في الـWorker المجاني.
        for (let i = 0; i < keys.length; i += 25) {
          const chunk = keys.slice(i, i + 25);
          let got = {};
          try {
            got = await object.getMany(chunk);
          } catch (e) {
            got = {};
          }
          const pairs = [];
          for (const k of chunk) {
            const v = got[k];
            if (v === null || v === undefined) {
              skipped++;
              continue;
            }
            pairs.push([k, v]);
          }
          try {
            moved += await supa.putMany(pairs);
          } catch (e) {
            failed += pairs.length;
            if (!firstError) firstError = String(e).slice(0, 120);
          }
        }
      } catch (e) {
        return json(
          { error: 'store_unavailable', why: String(e).slice(0, 160), seen, moved, skipped, failed },
          503,
        );
      }
      return json({ ok: true, seen, moved, skipped, failed, firstError });
    }

    // مرة واحدة: كل اللي في الأوبجكت يتنقل D1.
    if (url.pathname === '/api/admin/social-to-d1') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      let b = {};
      try {
        b = await req.json();
      } catch (e) {}
      const tok = String(b.token || '');
      const okTok =
        (env.SESSION_SECRET && tok === String(env.SESSION_SECRET)) ||
        (env.MAIL_CLIENT_SECRET && tok === String(env.MAIL_CLIENT_SECRET));
      if (!okTok) return json({ error: 'forbidden' }, 403);
      if (!env.DB) return json({ error: 'no_d1' }, 503);
      const object = storeFor(env);
      const d1 = d1For(env);
      let seen = 0;
      let moved = 0;
      let skipped = 0;
      let failed = 0;
      try {
        const res = await object.list({ prefix: '', limit: 10000 });
        for (const item of res.keys || []) {
          const name = item && item.name ? item.name : item;
          seen++;
          if (isKvKey(name)) {
            skipped++;
            continue;
          }
          try {
            const raw = await object.get(name);
            if (raw === null || raw === undefined) {
              skipped++;
              continue;
            }
            await d1.put(name, raw);
            moved++;
          } catch (e) {
            failed++;
          }
        }
      } catch (e) {
        return json(
          { error: 'store_unavailable', why: String(e).slice(0, 160), seen, moved, skipped, failed },
          503,
        );
      }
      return json({ ok: true, seen, moved, skipped, failed });
    }

    // مسح حساب تجريبي عشان الإيميل يفضل حر للتسجيل الحقيقي.
    if (url.pathname === '/api/admin/account-delete') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      let b = {};
      try {
        b = await req.json();
      } catch (e) {}
      const tok = String(b.token || '');
      const okTok =
        (env.SESSION_SECRET && tok === String(env.SESSION_SECRET)) ||
        (env.MAIL_CLIENT_SECRET && tok === String(env.MAIL_CLIENT_SECRET));
      if (!okTok) return json({ error: 'forbidden' }, 403);
      const email = normEmail(b.email);
      if (!email) return json({ error: 'bad email' }, 400);
      const store = storeFor(env);
      const had = await env.PROFILES.get('a:' + email);
      await env.PROFILES.delete('a:' + email);
      try {
        await store.delete('a:' + email);
      } catch (e) {}
      const still = await env.PROFILES.get('a:' + email);
      return json({ ok: !still, had: had !== null && had !== undefined, free: !still });
    }

    // فحص سريع: الأوبجكت بيرد ولا الحصة لسه خالصة؟
    if (url.pathname === '/api/admin/store-check') {
      const tok = url.searchParams.get('token') || '';
      const okTok =
        (env.SESSION_SECRET && tok === String(env.SESSION_SECRET)) ||
        (env.MAIL_CLIENT_SECRET && tok === String(env.MAIL_CLIENT_SECRET));
      if (!okTok) return json({ error: 'forbidden' }, 403);
      const started = Date.now();
      try {
        const store = storeFor(env);
        await store.get('probe:none');
        return json({ ok: true, ms: Date.now() - started });
      } catch (e) {
        return json({ ok: false, why: String(e).slice(0, 200), ms: Date.now() - started }, 503);
      }
    }

    if (url.pathname === '/health') return new Response('ok');

    // مرة واحدة: الحسابات اللي اتكتبت في الأوبجكت ترجع KV، عشان تسجيل الدخول
    // وطلب الكود ما يقعوش مع السوشيال.
    if (url.pathname === '/api/admin/accounts-to-kv') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      let b = {};
      try {
        b = await req.json();
      } catch (e) {}
      const tok = String(b.token || '');
      const okTok =
        (env.SESSION_SECRET && tok === String(env.SESSION_SECRET)) ||
        (env.MAIL_CLIENT_SECRET && tok === String(env.MAIL_CLIENT_SECRET));
      if (!okTok) return json({ error: 'forbidden' }, 403);
      const store = storeFor(env);
      let seen = 0;
      let moved = 0;
      let failed = 0;
      try {
        const res = await store.list({ prefix: 'a:', limit: 1000 });
        for (const item of res.keys || []) {
          const name = item && item.name ? item.name : item;
          seen++;
          try {
            const raw = await store.get(name);
            if (raw === null || raw === undefined) continue;
            await env.PROFILES.put(name, raw);
            moved++;
          } catch (e) {
            failed++;
          }
        }
      } catch (e) {
        return json(
          { error: 'store_unavailable', why: String(e).slice(0, 160), seen, moved, failed },
          503,
        );
      }
      return json({ ok: true, seen, moved, failed });
    }

    if (url.pathname === '/api/publish') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return publish(req, env);
    }

    // The duel rooms. A room is a Durable Object keyed by its code: it holds
    // the questions, who is seated and both scores, and it is the clock.
    if (url.pathname === '/api/duel/new') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return newRoom(req, env);
    }
    // The call-minute pool: one counter for the whole app.
    if (
      url.pathname === '/api/cards/pool' ||
      url.pathname === '/api/cards/issue' ||
      url.pathname === '/api/cards/redeem'
    ) {
      // Who is asking is settled here, where the token lives, and handed to
      // the card object as a header: the object only has to trust this one.
      const who = await caller(req, env);
      const fwd = new Request(req.url, req);
      if (who && who.id) fwd.headers.set('x-uid', who.id);
      return env.CARDS.get(env.CARDS.idFromName('pool')).fetch(fwd);
    }

    // الدردشات: the directory and the people in it. Both need a Google ID
    // token, and both answer only with the caller's own gender. The rule is
    // decided here, never on the phone.
    // A profile deleting itself: the secret it was written with is the proof.
    // Where the request comes from, as Cloudflare already knows it: the country
    // code of the caller's address, and nothing else. The phone asks for it to
    // compare against the country its own location says, and to name a person's
    // country when no picker asks for one.
    if (url.pathname === '/api/geo') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return json({ cc: String(req.headers.get('cf-ipcountry') || '').toUpperCase() });
    }
    if (url.pathname === '/api/push/subscribe' || url.pathname === '/api/push/unsubscribe') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return pushSubscribe(req, env, url.pathname.endsWith('unsubscribe'));
    }

    if (url.pathname === '/api/account/forget') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return accountForget(req, env);
    }
    if (url.pathname === '/api/account/gender') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return bindGender(req, env);
    }
    if (url.pathname === '/api/account/me') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return accountMe(req, env);
    }
    if (url.pathname === '/api/account/lastseen') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return setLastSeen(req, env);
    }
    if (url.pathname === '/api/chat/people') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return chatPeople(req, env);
    }
    const cp = url.pathname.match(/^\/api\/chat\/person\/([a-z0-9]{6,16})$/);
    if (cp) {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return chatPerson(req, env, cp[1]);
    }
    // One conversation: the lines, and the write that puts one there. Both go
    // through the same gender check as the directory.
    if (url.pathname === '/api/chat/thread') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return chatThread(req, env);
    }
    if (url.pathname === '/api/chat/send') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return chatSend(req, env);
    }
    // المكالمات: a room the owner makes, the friends he adds to it, and the
    // token that lets one of them in. Nothing here says who the calls run on.
    if (url.pathname === '/api/calls/new') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return callNew(req, env);
    }
    if (url.pathname === '/api/calls/add') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return callAdd(req, env);
    }
    if (url.pathname === '/api/calls/answer') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return callAnswer(req, env);
    }
    if (url.pathname === '/api/calls/mine') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return callMine(req, env);
    }
    if (url.pathname === '/api/calls/token') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return callToken(req, env);
    }
    if (url.pathname === '/api/calls/end') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return callEnd(req, env);
    }

    // الحساب بالبريد: sign up, the code, sign in, and a fresh code.
    if (url.pathname === '/api/account/signup') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return accountSignup(req, env);
    }
    if (url.pathname === '/api/account/verify') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return accountVerify(req, env);
    }
    if (url.pathname === '/api/account/login') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return accountLogin(req, env);
    }
    if (url.pathname === '/api/account/resend') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return accountResend(req, env);
    }

    // الحساب بلا جوجل: a phone that never signed in still owns the profile it
    // published, and this trades that profile's own secret for a signed
    // session so the same APIs answer it.
    if (url.pathname === '/api/device/session') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return deviceSession(req, env);
    }

    // الأصدقاء: a request, an answer, and the two lists.
    if (url.pathname === '/api/friends/ask') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return friendAsk(req, env);
    }
    if (url.pathname === '/api/friends/answer') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return friendAnswer(req, env);
    }
    if (url.pathname === '/api/friends/list') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return friendList(req, env);
    }
    // المنشورات: the wall, one post at a time, its media, and the reactions.
    if (url.pathname === '/api/posts/new') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postNew(req, env);
    }
    if (url.pathname === '/api/posts/wall') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return postWall(req, env);
    }
    if (url.pathname === '/api/posts/share') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postShare(req, env);
    }
    if (url.pathname === '/api/posts/comment') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postComment(req, env);
    }
    if (url.pathname === '/api/posts/comments') {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return postComments(req, env);
    }
    if (url.pathname === '/api/posts/cdelete') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postCommentDelete(req, env);
    }
    if (url.pathname === '/api/posts/clike') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postCommentLike(req, env);
    }
    if (url.pathname === '/api/posts/react') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postReact(req, env);
    }
    if (url.pathname === '/api/posts/delete') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postDelete(req, env);
    }
    if (url.pathname === '/api/posts/edit') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postEdit(req, env);
    }
    if (url.pathname === '/api/posts/privacy') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      return postPrivacy(req, env);
    }
    const cmm = url.pathname.match(/^\/api\/posts\/cmedia\/([0-9]{13}-[a-z0-9]{5})$/);
    if (cmm) {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return commentMedia(req, env, cmm[1]);
    }
    const pmm = url.pathname.match(/^\/api\/posts\/media\/([0-9]{13}-[a-z0-9]{5})$/);
    if (pmm) {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return postMedia(req, env, pmm[1]);
    }
    const dm = url.pathname.match(/^\/api\/duel\/([0-9A-Z]{6})(\/ws)?$/);
    if (dm) {
      const code = dm[1];
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      if (dm[2]) return stub.fetch(req);
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      return stub.fetch(new Request('https://room/state', { method: 'GET' }));
    }

    const m = url.pathname.match(/^\/(u|p|a)\/([a-z0-9]{6,16})$/);
    if (!m) return notFound();
    const kind = m[1];
    const id = m[2];

    let rec = null;
    try {
      rec = await env.PROFILES.get('p:' + id, { type: 'json' });
    } catch (e) {
      return new Response('storage unavailable', { status: 503, headers: CORS });
    }
    if (!rec) return notFound();

    if (kind === 'p') return json(publicFields(id, rec));
    if (kind === 'a') return avatar(rec);
    return new Response(page(url.origin, id, rec), {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' },
    });
  },
};

function publicFields(id, rec) {
  return {
    id,
    name: rec.name || '',
    country: rec.country || '',
    cc: rec.cc || '',
    bio: rec.bio || '',
    photo: !!rec.photo,
    updated: rec.updated || 0,
  };
}

async function publish(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const id = String(body.id || '').trim().toLowerCase();
  const secret = String(body.secret || '');
  const name = String(body.name || '').trim();
  const country = String(body.country || '').trim();
  const cc = String(body.cc || '').trim().toUpperCase();
  const bio = String(body.bio || '').trim();

  // Who is writing, if the phone sent a Google ID token. The gender a record
  // carries comes from this binding, never from the body alone.
  let sub = '';
  let bound = '';
  if (typeof body.token === 'string' && body.token) {
    const claims = await verifyIdToken(body.token, env);
    if (claims) {
      sub = claims.sub;
      let b = null;
      try {
        b = await env.PROFILES.get('g:' + sub, { type: 'json' });
      } catch (e) {
        b = null;
      }
      if (b && b.gender) bound = b.gender;
    }
  }
  let gender = normGender(body.gender) || bound;
  if (bound && normGender(body.gender) && normGender(body.gender) !== bound) {
    return json({ error: 'gender_locked' }, 409);
  }
  // A string replaces the picture, null clears it, and leaving it out keeps the
  // one already there.
  const clearPhoto = body.photo === null;
  let photo = typeof body.photo === 'string' ? body.photo : '';
  let photoType = String(body.photoType || 'jpeg').toLowerCase();

  if (!/^[a-z0-9]{6,16}$/.test(id)) return json({ error: 'bad id' }, 400);
  if (secret.length < 16 || secret.length > 64) return json({ error: 'bad secret' }, 400);
  if (!name || name.length > 40) return json({ error: 'bad name' }, 400);
  if (country.length > 40) return json({ error: 'bad country' }, 400);
  if (cc && !/^[A-Z]{2}$/.test(cc)) return json({ error: 'bad cc' }, 400);
  if (bio.length > 200) return json({ error: 'bad bio' }, 400);
  // The age the profile was registered with. It is shown on the chat's card,
  // so it is stored with the rest; anything outside the app's own range is
  // dropped rather than trusted.
  const ageNum = Number.parseInt(String(body.age ?? ''), 10);
  const age = Number.isFinite(ageNum) && ageNum >= 7 && ageNum <= 110 ? ageNum : 0;
  if (photo.length > MAX_PHOTO) return json({ error: 'photo too big' }, 413);
  if (photo && !/^[A-Za-z0-9+/=]+$/.test(photo.slice(0, 200))) return json({ error: 'bad photo' }, 400);
  if (photoType !== 'png') photoType = 'jpeg';

  const key = 'p:' + id;
  let existing = null;
  try {
    existing = await env.PROFILES.get(key, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (existing && existing.secret !== secret) return json({ error: 'forbidden' }, 403);

  if (gender && existing && existing.gender && existing.gender !== gender) {
    return json({ error: 'gender_locked' }, 409);
  }
  const rec = {
    secret,
    sub: sub || (existing && existing.sub) || '',
    gender: gender || (existing && existing.gender) || '',
    age: age || (existing && existing.age) || 0,
    name,
    country,
    cc,
    bio,
    photo: clearPhoto ? '' : (photo || (existing && existing.photo) || ''),
    photoType: clearPhoto ? 'jpeg' : (photo ? photoType : (existing && existing.photoType) || 'jpeg'),
    updated: Date.now(),
    created: (existing && existing.created) || Date.now(),
  };
  try {
    await env.PROFILES.put(key, JSON.stringify(rec));
    await idxAdd(env, 'p:', key);
  } catch (e) {
    return json({ error: 'storage unavailable', why: String((e && e.message) || e).slice(0, 240) }, 503);
  }
  if (sub && rec.gender) {
    try {
      await env.PROFILES.put('g:' + sub, JSON.stringify({ gender: rec.gender, id, at: Date.now() }));
    } catch (e) {
      // The record is already written; the binding is repaired on the next publish.
    }
  }
  return json({ ok: true, id, url: `/u/${id}`, created: !existing, gender: rec.gender });
}

function avatar(rec) {
  if (!rec || !rec.photo) return new Response('', { status: 404, headers: CORS });
  const bytes = Uint8Array.from(atob(rec.photo), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    headers: {
      'content-type': rec.photoType === 'png' ? 'image/png' : 'image/jpeg',
      'cache-control': 'public, max-age=300',
      ...CORS,
    },
  });
}

// A country's flag as a picture, not an emoji: emoji flags are blank on most
// desktop browsers, and this page is opened from chat apps on every kind of
// machine. flagcdn serves them free and public domain.
function flagImg(cc) {
  if (!/^[A-Z]{2}$/.test(cc || '')) return '';
  const code = cc.toLowerCase();
  return `<img class="flag" src="https://flagcdn.com/w40/${code}.png" alt="" width="20" height="15" loading="lazy">`;
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function notFound() {
  return new Response(
    `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>الصفحة غير موجودة — سكون</title>
<style>html,body{margin:0;height:100%;background:#070d16;color:#e9eef7;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;display:flex;align-items:center;justify-content:center;text-align:center}div{padding:24px}p{color:#93a2b8;font-size:14px}</style>
</head><body><div><h1 style="font-size:20px">الصفحة غير موجودة</h1><p>يمكن اللينك قديم أو ناقص.</p></div></body></html>`,
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}

function initials(name) {
  const t = String(name || '').trim();
  if (!t) return '؟';
  return t.split(/\s+/).slice(0, 2).map((w) => w[0]).join('');
}

function page(origin, id, rec) {
  const name = rec.name || 'بدون اسم';
  const country = rec.country || '';
  const fl = flagImg(rec.cc);
  const hasPhoto = !!rec.photo;
  const img = `${origin}/a/${id}`;
  const title = `${name}${country ? ' — ' + country : ''}`;
  const desc = country ? `${name} على سكون — ${country}` : `${name} على سكون`;
  const avatarBox = hasPhoto
    ? `<img class="ph" src="${esc(img)}" alt="${esc(name)}">`
    : `<div class="in">${esc(initials(name))}</div>`;
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — سكون</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="profile">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:site_name" content="سكون">
${hasPhoto ? `<meta property="og:image" content="${esc(img)}">\n<meta name="twitter:card" content="summary">` : '<meta name="twitter:card" content="summary">'}
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; }
  body {
    background: radial-gradient(120% 90% at 50% 0%, #10243c 0%, #070d16 60%) fixed, #070d16;
    color: #e9eef7;
    font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif;
    display: flex; align-items: center; justify-content: center;
    padding: 24px 18px; min-height: 100vh;
  }
  .card {
    width: 100%; max-width: 420px;
    background: linear-gradient(180deg, rgba(22,38,60,.92), rgba(11,20,33,.96));
    border: 1px solid rgba(198,166,100,.28);
    border-radius: 26px;
    padding: 30px 22px 24px;
    text-align: center;
    box-shadow: 0 24px 60px rgba(0,0,0,.45);
  }
  .brand { font-size: 12px; letter-spacing: .5px; color: #c6a664; font-weight: 700; }
  .ph, .in {
    width: 112px; height: 112px; border-radius: 50%; object-fit: cover;
    margin: 18px auto 14px; display: block;
    border: 2px solid rgba(198,166,100,.45);
  }
  .in {
    display: flex; align-items: center; justify-content: center;
    background: linear-gradient(160deg, #1d3452, #0f1b2c);
    color: #e7d3a3; font-size: 38px; font-weight: 800;
  }
  h1 { font-size: 22px; margin: 0 0 6px; font-weight: 800; }
  .country { font-size: 14px; color: #9fb0c6; margin: 0; }
  .country b { color: #dfe8f4; font-weight: 600; }
  .country .flag { vertical-align: -2px; margin-left: 6px; border-radius: 3px; }
  .bio { font-size: 13.5px; line-height: 1.9; color: #93a2b8; margin: 14px 0 0; }
  .btn {
    display: block; margin: 22px auto 0; padding: 13px 18px;
    background: linear-gradient(180deg, #d8bd7d, #b9954c);
    color: #12180f; font-weight: 800; font-size: 14px;
    border-radius: 14px; text-decoration: none;
  }
  .foot { margin: 14px 0 0; font-size: 11px; color: #64748b; }
</style>
</head>
<body>
  <main class="card">
    <div class="brand">سكون</div>
    ${avatarBox}
    <h1>${esc(name)}</h1>
    ${country ? `<p class="country">${fl}<b>${esc(country)}</b></p>` : ''}
    ${rec.bio ? `<p class="bio">${esc(rec.bio)}</p>` : ''}
    <a class="btn" href="${APP_PAGE}">افتح تطبيق سكون</a>
    <p class="foot">هذه صفحة عامة على سكون</p>
  </main>
</body>
</html>`;
}


// ── the duel ────────────────────────────────────────────────────────────────

const KINDS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_QUESTIONS = 20;

function newCode() {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return Array.from(b, (n) => KINDS[n % KINDS.length]).join('');
}

async function newRoom(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'json' }, 400);
  }
  const qs = Array.isArray(body.qs) ? body.qs.slice(0, MAX_QUESTIONS) : [];
  if (!qs.length) return json({ error: 'no questions' }, 400);
  for (const q of qs) {
    if (!q || typeof q.q !== 'string' || !Array.isArray(q.answers) || typeof q.right !== 'number') {
      return json({ error: 'bad question' }, 400);
    }
  }
  // The second player's own ten, when the host sends one.
  const qsGuest = Array.isArray(body.qsGuest) ? body.qsGuest.slice(0, MAX_QUESTIONS) : [];
  for (const q of qsGuest) {
    if (!q || typeof q.q !== 'string' || !Array.isArray(q.answers) || typeof q.right !== 'number') {
      return json({ error: 'bad question' }, 400);
    }
  }
  const code = newCode();
  const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
  const made = await stub.fetch(new Request('https://room/new', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      code,
      cat: String(body.cat || ''),
      qs,
      qsGuest: qsGuest.length ? qsGuest : undefined,
      host: { name: String(body.name || '').slice(0, 40), photo: String(body.photo || '').slice(0, 400) },
    }),
  }));
  if (!made.ok) return made;
  return json({ code });
}

// One object per room. Sockets are accepted by the object so an idle room costs
// nothing while it waits: it is woken by a message, not held open by polling.
/// Whether both players get the same ten questions. The room owns the question
/// each player is on either way; flipping this is the only line that changes
/// when he decides they should each have their own.
const SAME_QUESTIONS = false;

/// How long a waiting room keeps its seat. The app shows this same five
/// minutes counting down on the room screen; the two are read from here.
const ROOM_WAIT_MS = 5 * 60 * 1000;

export class DuelRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.seats = { host: null, guest: null };
  }

  async load() {
    if (!this.room) this.room = (await this.state.storage.get('room')) || null;
    return this.room;
  }

  async save() {
    await this.state.storage.put('room', this.room);
  }

  json(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' },
    });
  }

  async fetch(req) {
    const url = new URL(req.url);
    const room = await this.load();

    // The worker forwards the caller's own request, so the path still carries
    // /api/duel/<code> in front of the part this object answers.
    if (url.pathname.endsWith('/new')) {
      const body = await req.json();
      this.room = {
        code: body.code,
        cat: body.cat,
        qs: body.qs,
        qsGuest: SAME_QUESTIONS ? body.qs : (body.qsGuest || body.qs),
        cur: { host: -1, guest: -1 },
        due: { host: 0, guest: 0 },
        finish: {},
        host: { ...body.host, score: 0, done: 0 },
        guest: null,
        state: 'waiting',
        createdAt: Date.now(),
        startAt: 0,
        expiresAt: Date.now() + ROOM_WAIT_MS,
      };
      await this.save();
      await this.state.storage.setAlarm(this.room.expiresAt);
      return this.json({ code: this.room.code });
    }

    if (url.pathname.endsWith('/state')) {
      if (!room) return this.json({ error: 'gone' }, 404);
      return this.json({
        code: room.code,
        cat: room.cat,
        state: room.state,
        startAt: room.startAt,
        now: Date.now(),
        cur: room.cur || { host: -1, guest: -1 },
        expiresAt: room.expiresAt || 0,
        host: room.host && { name: room.host.name, photo: room.host.photo, score: room.host.score },
        guest: room.guest && { name: room.guest.name, photo: room.guest.photo, score: room.guest.score },
      });
    }

    if (url.pathname.endsWith('/ws')) {
      if (!room) return new Response('gone', { status: 404 });
      const role = url.searchParams.get('role') === 'guest' ? 'guest' : 'host';
      const name = (url.searchParams.get('name') || '').slice(0, 40);
      const photo = (url.searchParams.get('photo') || '').slice(0, 400);

      if (room.state === 'done') return new Response('done', { status: 409 });

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.state.acceptWebSocket(server);
      // Kept on the socket itself so it survives hibernation.
      server.serializeAttachment({ role });

      if (role === 'host') {
        room.host.name = room.host.name || name;
        room.host.photo = room.host.photo || photo;
      } else {
        room.guest = { name, photo, score: 0, done: 0 };
        // Both are in: the round starts three seconds from now, on both
        // phones, off this one number.
        room.state = 'playing';
        room.startAt = Date.now() + 3000;
        room.cur = { host: -1, guest: -1 };
        room.due = { host: room.startAt, guest: room.startAt };
        room.finish = {};
        await this.save();
        // The room opens each player's first question itself, on its own clock.
        await this.state.storage.setAlarm(room.startAt);
      }
      if (role === 'host') await this.save();

      server.send(JSON.stringify({
        t: 'hello',
        role,
        code: room.code,
        cat: room.cat,
        state: room.state,
        startAt: room.startAt,
        // The room's own clock, so a phone with a wrong clock still works out
        // the same start time as everybody else.
        now: Date.now(),
        expiresAt: room.expiresAt || 0,
        // Each player gets his own ten; the room holds both lists.
        qs: this.listFor(room, role),
        host: { name: room.host.name, photo: room.host.photo },
        guest: room.guest ? { name: room.guest.name, photo: room.guest.photo } : null,
      }));
      if (room.state === 'playing') {
        this.broadcast({ t: 'start', at: room.startAt, now: Date.now() });
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('not found', { status: 404 });
  }

  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.send(s);
      } catch (e) {}
    }
  }

  async webSocketMessage(ws, raw) {
    const room = await this.load();
    if (!room) return;
    let m;
    try {
      m = JSON.parse(raw);
    } catch (e) {
      return;
    }
    if (m.t !== 'ans' || room.state !== 'playing') return;
    const att = ws.deserializeAttachment() || {};
    const who = att.role === 'guest' ? 'guest' : 'host';
    if (room.finish[who]) return;
    const i = Number(m.i);
    const c = Number(m.c);
    // Only the question the room says this player is on counts. Anything else
    // is refused, and the player is told so the screen can say the time went.
    if (i !== (room.cur[who] ?? -1)) {
      try {
        ws.send(JSON.stringify({ t: 'late', i, cur: room.cur[who] ?? -1 }));
      } catch (e) {}
      return;
    }
    const seat = room[who];
    const list = this.listFor(room, who);
    const q = list[i];
    if (!seat || !q) return;
    seat.seen = seat.seen || {};
    // One answer per question per player: a retry or a reconnect must not pay
    // twice.
    if (!seat.seen[i]) {
      seat.seen[i] = 1;
      seat.done = (seat.done || 0) + 1;
      if (c === q.right) seat.score = (seat.score || 0) + 30;
    }
    await this.save();
    this.broadcast({
      t: 'score',
      host: room.host.score || 0,
      guest: room.guest ? room.guest.score || 0 : 0,
      who,
      i,
      ok: c === q.right,
    });
    // Answering is what opens the next question for this player.
    await this.openNext(room, who, Date.now());
    await this.save();
    await this.arm(room);
  }

  listFor(room, who) {
    return who === 'guest' && room.qsGuest ? room.qsGuest : room.qs;
  }

  sendTo(who, msg) {
    const s = JSON.stringify(msg);
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      const role = att.role === 'guest' ? 'guest' : 'host';
      if (role !== who) continue;
      try {
        ws.send(s);
      } catch (e) {}
    }
  }

  /// Opens this player's next question and starts his ten seconds. When he has
  /// had them all, his finishing time is recorded, which is what settles a tie.
  async openNext(room, who, at) {
    const list = this.listFor(room, who);
    const next = (room.cur[who] ?? -1) + 1;
    if (next >= list.length) {
      room.finish[who] = at;
      this.sendTo(who, { t: 'done', who, at });
      return;
    }
    room.cur[who] = next;
    room.due[who] = at + 10000;
    this.sendTo(who, {
      t: 'q',
      i: next,
      at,
      left: 10000,
      total: list.length,
      now: Date.now(),
    });
  }

  /// One alarm at a time, always for the nearest thing that is due: a player's
  /// ten seconds running out, or the end of the round.
  async arm(room) {
    if (room.state !== 'playing') return;
    // Nobody waits for anybody: the first player to finish his ten ends it.
    if (room.finish.host || room.finish.guest) {
      await this.finishRound(room);
      return;
    }
    let soonest = 0;
    for (const who of ['host', 'guest']) {
      if (room.finish[who]) continue;
      const d = room.due[who] || 0;
      if (d && (!soonest || d < soonest)) soonest = d;
    }
    await this.state.storage.setAlarm(soonest || Date.now() + 1000);
  }

  async finishRound(room, timedOut = []) {
    room.state = 'done';
    const hs = room.host.score || 0;
    const gs = room.guest ? room.guest.score || 0 : 0;
    const hf = room.finish.host || 0;
    const gf = room.finish.guest || 0;
    // Most points wins; level on points, whoever got through his ten wins, and
    // if both got through, the faster one.
    const doneH = !!room.finish.host;
    const doneG = !!room.finish.guest;
    let winner = 'draw';
    if (hs !== gs) winner = hs > gs ? 'host' : 'guest';
    else if (timedOut.length === 1) winner = timedOut[0] === 'host' ? 'guest' : 'host';
    else if (doneH && !doneG) winner = 'host';
    else if (doneG && !doneH) winner = 'guest';
    else if (hf && gf && hf !== gf) winner = hf < gf ? 'host' : 'guest';
    await this.save();
    this.broadcast({
      t: 'end',
      winner,
      why: timedOut.length ? 'timeout' : 'finished',
      timedOut,
      host: { name: room.host.name, photo: room.host.photo, score: hs, at: hf, right: Math.round(hs / 30) },
      guest: room.guest
        ? { name: room.guest.name, photo: room.guest.photo, score: gs, at: gf, right: Math.round(gs / 30) }
        : null,
    });
    await this.state.storage.setAlarm(Date.now() + 60 * 1000);
  }

  async webSocketClose(ws) {
    // Nobody waits for anybody: a phone that drops just stops sending answers,
    // and the clock ends the round for both.
    try {
      ws.close();
    } catch (e) {}
  }

  async alarm() {
    const room = await this.load();
    if (!room) return;
    if (room.state === 'waiting') {
      this.broadcast({ t: 'closed' });
      this.room = null;
      await this.state.storage.deleteAll();
      return;
    }
    if (room.state === 'playing') {
      const now = Date.now();
      // Ten seconds run out on a question: the duel stops there. It does not
      // move on to the next one, for either player.
      // The alarm that lands on the start time opens the first question; any
      // later one means a player's ten seconds have run out.
      for (const who of ['host', 'guest']) {
        if (room.finish[who]) continue;
        if ((room.cur[who] ?? -1) < 0) await this.openNext(room, who, now);
      }
      const out = [];
      for (const who of ['host', 'guest']) {
        if (room.finish[who]) continue;
        if ((room.due[who] || 0) <= now) out.push(who);
      }
      if (out.length) {
        await this.finishRound(room, out);
        return;
      }
      await this.save();
      await this.arm(room);
      return;
    }
    this.room = null;
    await this.state.storage.deleteAll();
  }
}

// ── the call-minute pool ────────────────────────────────────────────────────
//
// Every call card sold draws from one pool of minutes: the monthly allowance
// the call provider gives the app. It is a counter on the server, not a number
// on a phone, so a hundred phones cannot each sell the same allowance. It
// resets on the first day of each calendar month, and the reset date the app
// shows comes from the same clock this counter uses.

/// The provider's free allowance: 5,000 participant-minutes a month. One place,
/// so a change of plan is one line.
const POOL_MINUTES_PER_MONTH = 5000;

/// The allowance is counted per participant, not per call: five minutes on the
/// phone with a friend is ten participant-minutes. A call card is a two-person
/// call, so a card of N minutes takes N × this from the pool. The call screen
/// (LiveKit, in the chat app) must charge the same way: minutes × however many
/// people are on the call.
const PARTICIPANTS_PER_CALL = 2;

/// The month the counter belongs to, in UTC: 2026-12.
function monthKey(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/// When the pool next resets: the first instant of the next month, UTC.
function renewsAt(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}

export class CardPool {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  json(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' },
    });
  }

  /// The counter for this month, made fresh when the month turns over.
  async load() {
    const key = monthKey();
    const rec = await this.state.storage.get('pool');
    if (rec && rec.month === key) return rec;
    const fresh = { month: key, total: POOL_MINUTES_PER_MONTH, used: 0 };
    await this.state.storage.put('pool', fresh);
    return fresh;
  }

  async fetch(req) {
    const url = new URL(req.url);
    const pool = await this.load();
    const left = Math.max(0, pool.total - pool.used);
    const view = {
      month: pool.month,
      total: pool.total,
      used: pool.used,
      left,
      participants: PARTICIPANTS_PER_CALL,
      renewsAt: renewsAt(),
    };
    if (url.pathname.endsWith('/pool')) return this.json(view);

    // The minutes a person has: kept here, next to the cards, because this is
    // the one place that is read right after it is written. KV lags behind by
    // up to a minute, and a call that follows a card must not wait for it.
    if (url.pathname.endsWith('/balance')) {
      const who = String(url.searchParams.get('id') || '');
      const all = (await this.state.storage.get('min')) || {};
      return this.json({ left: Math.max(0, Number(all[who]) || 0) });
    }
    if (url.pathname.endsWith('/spend') && req.method === 'POST') {
      let body = {};
      try {
        body = await req.json();
      } catch (e) {}
      const who = String(body.id || '');
      const n = Math.max(0, Math.round(Number(body.minutes) || 0));
      const all = (await this.state.storage.get('min')) || {};
      const left = Math.max(0, (Number(all[who]) || 0) - n);
      all[who] = left;
      await this.state.storage.put('min', all);
      return this.json({ left, spent: n });
    }

    if (url.pathname.endsWith('/redeem')) {
      // يستخدم الكود مرة واحدة بس: أول واحد يدخله ياخد الدقايق، وأي حد بعده
      // بياخد رسالة إنه مستخدم. الكود نفسه هو اللي شايل عدد الدقايق.
      if (req.method !== 'POST') return this.json({ error: 'method' }, 405);
      let body = {};
      try {
        body = await req.json();
      } catch (e) {
        return this.json({ error: 'json' }, 400);
      }
      const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length < 6) return this.json({ error: 'code' }, 400);
      const issued = (await this.state.storage.get('codes')) || {};
      // الكود بيتخزن بحروف وشُرَط، فبنقارن من غيرهم.
      const key = Object.keys(issued).find((k) => k.replace(/[^A-Z0-9]/g, '') === code);
      if (!key) return this.json({ error: 'unknown' }, 404);
      const card = issued[key];
      if (card.usedAt) return this.json({ error: 'used', minutes: card.minutes }, 409);
      card.usedAt = Date.now();
      card.usedBy = String(body.by || '');
      issued[key] = card;
      await this.state.storage.put('codes', issued);
      // The card is the only source of call minutes: whoever redeems it gets
      // them on the server, where callNew looks.
      let who = String(req.headers.get('x-uid') || '');
      if (!who) who = card.usedBy;
      if (who) {
        const all = (await this.state.storage.get('min')) || {};
        all[who] = Math.max(0, Number(all[who]) || 0) + Number(card.minutes || 0);
        await this.state.storage.put('min', all);
      }
      return this.json({ ok: true, minutes: card.minutes, code: key });
    }

    if (url.pathname.endsWith('/issue')) {
      if (req.method !== 'POST') return this.json({ error: 'method' }, 405);
      let body = {};
      try {
        body = await req.json();
      } catch (e) {
        return this.json({ error: 'json' }, 400);
      }
      const minutes = Number(body.minutes);
      if (!Number.isFinite(minutes) || minutes <= 0) return this.json({ error: 'minutes' }, 400);
      // A card is a call with one other person: the pool pays for both.
      const cost = minutes * PARTICIPANTS_PER_CALL;
      if (left < cost) {
        // Not enough left in the pool: no card, and the app says wait.
        return this.json({ ...view, error: 'pool', issued: null }, 409);
      }
      pool.used += cost;
      await this.state.storage.put('pool', pool);
      const code = newCardCode();
      // The codes handed out this month, so a code can be checked later.
      const issued = (await this.state.storage.get('codes')) || {};
      issued[code] = { minutes, cost, at: Date.now() };
      await this.state.storage.put('codes', issued);
      return this.json({
        month: pool.month,
        total: pool.total,
        used: pool.used,
        left: Math.max(0, pool.total - pool.used),
        participants: PARTICIPANTS_PER_CALL,
        renewsAt: renewsAt(),
        issued: { code, minutes, cost },
      });
    }
    return this.json({ error: 'not found' }, 404);
  }
}

/// A card code: eight letters in two groups. No 0/O/1/I, because it is read off
/// a screen and typed by hand.
const CARD_CODE_LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function newCardCode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += CARD_CODE_LETTERS[b % CARD_CODE_LETTERS.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

// ---------------------------------------------------------------- الدردشات
//
// The one rule that must not leak: a male sees and reaches only males, a female
// only females. It is decided here, from a Google ID token the worker verifies
// itself, and from a gender bound to that verified account. The phone is never
// trusted for either.

// The app's own web client id. An ID token minted for it is the only one this
// worker accepts, so a token from some other Google app is worthless here.
const GOOGLE_AUD = '329144194054-n1v52j43ho4mvn19tjdb0u2sef9g44ov.apps.googleusercontent.com';
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';

/// Google's signing keys, kept for an hour. They rotate slowly, and a stale
/// copy only means a token minted with a brand-new key is checked again.
let certCache = { at: 0, keys: [] };

function b64uBytes(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const pad = t.length % 4 ? '='.repeat(4 - (t.length % 4)) : '';
  const bin = atob(t + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function googleKeys() {
  const now = Date.now();
  if (certCache.keys.length && now - certCache.at < 3600 * 1000) return certCache.keys;
  const res = await fetch(GOOGLE_CERTS, { cf: { cacheTtl: 3600 } });
  if (!res.ok) return certCache.keys;
  const body = await res.json();
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (keys.length) certCache = { at: now, keys };
  return certCache.keys;
}

/// A verified Google ID token, or null. Signature, audience, issuer and expiry
/// are all checked; nothing about the caller is taken from the token without
/// those checks passing.
async function verifyIdToken(token, env) {
  try {
    const parts = String(token).split('.');
    if (parts.length !== 3) return null;
    const head = JSON.parse(new TextDecoder().decode(b64uBytes(parts[0])));
    if (head.alg !== 'RS256') return null;
    const keys = await googleKeys();
    const jwk = keys.find((k) => k.kid === head.kid) || keys[0];
    if (!jwk) return null;
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      b64uBytes(parts[2]),
      new TextEncoder().encode(parts[0] + '.' + parts[1]),
    );
    if (!ok) return null;
    const claims = JSON.parse(new TextDecoder().decode(b64uBytes(parts[1])));
    const now = Math.floor(Date.now() / 1000);
    if (!claims || typeof claims.sub !== 'string' || !claims.sub) return null;
    if (!(Number(claims.exp) > now)) {
      try { await env.PROFILES.put('gtok:last', JSON.stringify({ at: Date.now(), why: 'expired', exp: Number(claims.exp) || 0 })); } catch (e) {}
      return null;
    }
    if (claims.aud !== GOOGLE_AUD) {
      // A token from another account has to be readable when it is refused:
      // the audience and issuer say which client it came from.
      try {
        await env.PROFILES.put('gtok:last', JSON.stringify({
          at: Date.now(), aud: String(claims.aud || ''), iss: String(claims.iss || ''),
          exp: Number(claims.exp) || 0, sub: String(claims.sub || '').slice(0, 8),
        }));
      } catch (e) {}
      return null;
    }
    if (claims.iss !== 'accounts.google.com' && claims.iss !== 'https://accounts.google.com') return null;
    return claims;
  } catch (e) {
    return null;
  }
}

/// The two genders, as one word each, whatever the phone sent.
function normGender(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'male' || s === 'm' || s === 'ذكر' || s === 'رجل') return 'male';
  if (s === 'female' || s === 'f' || s === 'أنثى' || s === 'انثى') return 'female';
  return '';
}

/// KV's list() is capped at a thousand calls a day for the whole account, and
/// every wall, people, thread, friend and comment read used one, so the cap ran
/// out and every one of those screens answered 503. Each prefix now keeps its
/// own index under `idx:<prefix>`: the first read of a prefix builds it with a
/// single list, and every write after that appends to it, so a day costs one
/// list per prefix instead of one per request.
async function idxRead(env, prefix) {
  try {
    const v = await env.PROFILES.get('idx:' + prefix, { type: 'json' });
    if (v && Array.isArray(v.keys)) return v.keys;
  } catch (e) {
    // A broken index is rebuilt from the prefix below.
  }
  try {
    const l = await env.PROFILES.list({ prefix, limit: 1000 });
    const keys = ((l && l.keys) || []).map((k) => k.name);
    try {
      await env.PROFILES.put(
        'idx:' + prefix,
        JSON.stringify({ keys, at: Date.now() }),
      );
    } catch (e) {
      // Writing the index is an optimisation; the list already answered.
    }
    return keys;
  } catch (e) {
    return null;
  }
}

/// Keeps an index in step with a write. With no index yet it does nothing: the
/// next read builds one from the prefix and that write is already in it.
async function idxDel(env, prefix, key) {
  try {
    const v = await env.PROFILES.get('idx:' + prefix, { type: 'json' });
    if (!v || !Array.isArray(v.keys)) return;
    const next = v.keys.filter((k) => k !== key);
    if (next.length === v.keys.length) return;
    await env.PROFILES.put(
      'idx:' + prefix,
      JSON.stringify({ keys: next, at: Date.now() }),
    );
  } catch (e) {
    // A stale entry only costs one read: the record is gone either way.
  }
}

async function idxAdd(env, prefix, key) {
  try {
    const v = await env.PROFILES.get('idx:' + prefix, { type: 'json' });
    if (!v || !Array.isArray(v.keys)) return;
    if (v.keys.includes(key)) return;
    v.keys.push(key);
    await env.PROFILES.put(
      'idx:' + prefix,
      JSON.stringify({ keys: v.keys.slice(-2000), at: Date.now() }),
    );
  } catch (e) {
    // An index that fell behind is rebuilt by the next read.
  }
}

/// Who is asking, as far as this worker can prove: the verified account and the
/// gender bound to it. Null when the token is missing or bad.
async function caller(req, env) {
  const h = req.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const bearer = m[1].trim();
  const claims = await verifyIdToken(bearer, env);
  if (!claims) {
    // Not a Google token: it may be a session this worker signed for a phone
    // that never signed in. It names a profile this server already holds, and
    // the profile's own gender is what every answer is filtered by.
    const sess = await readSession(env, bearer);
    if (!sess) return null;
    let rec = null;
    try {
      rec = await env.PROFILES.get('p:' + sess.id, { type: 'json' });
    } catch (e) {
      return null;
    }
    if (!rec || !rec.secret) return null;
    const now = Date.now();
    if (!rec.at || now - rec.at > 600000) {
      try {
        await env.PROFILES.put('p:' + sess.id, JSON.stringify({ ...rec, at: now }));
      } catch (e) {}
      rec = { ...rec, at: now };
    }
    return {
      sub: 'dev:' + sess.id,
      email: '',
      gender: rec.gender || sess.g || '',
      id: sess.id,
      hide: !!rec.hide,
      at: rec.at || 0,
    };
  }
  let bind = null;
  try {
    bind = await env.PROFILES.get('g:' + claims.sub, { type: 'json' });
  } catch (e) {
    return null;
  }
  // Being here at all is what "online" means. The mark is written at most once
  // a minute, so a page that refreshes does not write on every request.
  const now = Date.now();
  if (bind && (!bind.at || now - bind.at > 60000)) {
    try {
      await env.PROFILES.put(
        'g:' + claims.sub,
        JSON.stringify({ ...bind, at: now }),
      );
      bind = { ...bind, at: now };
    } catch (e) {
      // Presence is a nicety; a failed write must never fail the request.
    }
  }
  return {
    sub: claims.sub,
    email: claims.email || '',
    gender: (bind && bind.gender) || '',
    id: (bind && bind.id) || '',
    hide: !!(bind && bind.hide),
    at: (bind && bind.at) || 0,
  };
}

/// The caller, with his profile id. A binding written before the id was kept
/// holds the gender and no id, and then every write is refused. The phone knows
/// its own id, so it is taken from the body, but only once the record is proved
/// to belong to the same verified account, and the binding is healed.
async function withId(env, me, body) {
  if (!me) return null;
  if (me.id) return me;
  const id = String((body && body.id) || '').trim().toLowerCase();
  if (!/^[a-z0-9]{6,16}$/.test(id)) return me;
  let rec = null;
  try {
    rec = await env.PROFILES.get('p:' + id, { type: 'json' });
  } catch (e) {
    return me;
  }
  if (!rec || !rec.sub || rec.sub !== me.sub) return me;
  try {
    const bind = await env.PROFILES.get('g:' + me.sub, { type: 'json' });
    await env.PROFILES.put(
      'g:' + me.sub,
      JSON.stringify({
        ...(bind || {}),
        gender: (bind && bind.gender) || me.gender,
        id,
        at: (bind && bind.at) || Date.now(),
      }),
    );
  } catch (e) {
    // Healing is a courtesy; the request goes on either way.
  }
  return { ...me, id };
}

/// How long after the last request a person still counts as online.
const ONLINE_WINDOW_MS = 120000;

/// What another person is allowed to know about this one. When he hides his
/// last seen, nothing at all leaves: no dot, no time.
function presenceOf(bind) {
  if (!bind) return { hidden: false, online: false, lastSeen: 0 };
  if (bind.hide) return { hidden: true, online: false, lastSeen: 0 };
  const at = Number(bind.at) || 0;
  const online = at > 0 && Date.now() - at < ONLINE_WINDOW_MS;
  return { hidden: false, online, lastSeen: at };
}

/// GET /api/account/me — what the phone needs to draw its own settings.
async function accountMe(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  return json({ gender: me.gender, hide: me.hide, id: me.id });
}

/// POST /api/account/lastseen {token, hide} — the switch in his own settings.
/// It is stored here, so hiding is honoured for everyone who asks about him.
async function setLastSeen(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const token = typeof body.token === 'string' ? body.token : '';
  const claims = await verifyIdToken(token, env);
  if (!claims) return json({ error: 'bad token' }, 401);
  const hide = body.hide === true;
  let bind = null;
  try {
    bind = await env.PROFILES.get('g:' + claims.sub, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  const rec = { ...(bind || {}), hide, at: Date.now() };
  try {
    await env.PROFILES.put('g:' + claims.sub, JSON.stringify(rec));
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, hide });
}

/// POST /api/account/gender {token, gender}
/// The gender is set once, from the profile's own choice at sign-up. After
/// that the server refuses to change it, so nobody can flip sides to reach the
/// other half of the app.
async function bindGender(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const token = typeof body.token === 'string' ? body.token : '';
  const claims = await verifyIdToken(token, env);
  if (!claims) return json({ error: 'bad token' }, 401);
  const gender = normGender(body.gender);
  if (!gender) return json({ error: 'bad gender' }, 400);

  let existing = null;
  try {
    existing = await env.PROFILES.get('g:' + claims.sub, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (existing && existing.gender && existing.gender !== gender) {
    return json({ error: 'gender_locked', gender: existing.gender }, 409);
  }
  const rec = {
    gender,
    id: (existing && existing.id) || String(body.id || '').trim().toLowerCase(),
    at: (existing && existing.at) || Date.now(),
  };
  try {
    await env.PROFILES.put('g:' + claims.sub, JSON.stringify(rec));
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, gender });
}

/// The card the chat shows for one person. The gender itself is never sent: the
/// caller already knows it is their own.
function personCard(id, rec, presence) {
  const pr = presence || { hidden: false, online: false, lastSeen: 0 };
  return {
    id,
    name: rec.name || '',
    country: rec.country || '',
    cc: rec.cc || '',
    bio: rec.bio || '',
    age: rec.age || 0,
    photo: !!rec.photo,
    updated: rec.updated || 0,
    hidden: pr.hidden,
    online: pr.online,
    lastSeen: pr.lastSeen,
  };
}

/// The presence of the person behind a record, read from the binding that
/// carries their verified account.
async function presenceFor(env, rec) {
  if (!rec || !rec.sub) return { hidden: false, online: false, lastSeen: 0 };
  let bind = null;
  try {
    bind = await env.PROFILES.get('g:' + rec.sub, { type: 'json' });
  } catch (e) {
    return { hidden: false, online: false, lastSeen: 0 };
  }
  return presenceOf(bind);
}

/// GET /api/chat/people — everyone registered in the chat, own gender only.
async function chatPeople(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);

  const keys = await idxRead(env, 'p:');
  if (!keys) return json({ error: 'storage unavailable', why: 'index' }, 503);
  let recs = {};
  try {
    recs = await env.PROFILES.getMany(keys, { type: 'json' });
  } catch (e) {
    recs = {};
  }
  const people = [];
  for (const name of keys) {
    const id = String(name || '').slice(2);
    if (!id) continue;
    if (me.id && id === me.id) continue;
    const rec = recs[name];
    if (!rec || !rec.name) continue;
    // The gender check is the whole point: a record of the other gender is
    // never put in the answer.
    if (rec.gender !== me.gender) continue;
    if (rec.sub && rec.sub === me.sub) continue;
    people.push(personCard(id, rec, await presenceFor(env, rec)));
  }
  people.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  return json({ gender: me.gender, count: people.length, people });
}

/// GET /api/chat/person/<id> — one person, same rule, and a miss when the
/// genders differ so an id alone gets nobody anywhere.
async function chatPerson(req, env, id) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  let rec = null;
  try {
    rec = await env.PROFILES.get('p:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || !rec.name || rec.gender !== me.gender) return json({ error: 'not found' }, 404);
  return json(personCard(id, rec, await presenceFor(env, rec)));
}

// ── the conversation between two people ────────────────────────────────────
//
// A conversation has one key whatever side asks: the two ids sorted, so both
// phones write to and read from the same place. Each line sits under its own
// key, oldest first by its own timestamp, so a thread is a prefix list.

const MAX_TEXT = 1000;      // characters in one line
const THREAD_PAGE = 200;    // the newest lines a thread opens with
const SEND_WINDOW_MS = 60000;
const SEND_PER_WINDOW = 30; // lines one account can write in a minute

function talkPrefix(a, b) {
  const pair = [a, b].sort();
  return 't:' + pair[0] + '~' + pair[1] + '/';
}

function newLineId(at) {
  const b = new Uint8Array(5);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += '23456789abcdefghjkmnpqrstuvwxyz'[x % 31];
  return String(at).padStart(13, '0') + '-' + s;
}

/// The other person, if this caller is allowed to reach them at all. Null means
/// no: not registered, the other gender, or asking about himself.
async function reachable(env, me, to) {
  if (!/^[a-z0-9]{6,16}$/.test(to)) return null;
  if (!me.id || to === me.id) return null;
  let rec = null;
  try {
    rec = await env.PROFILES.get('p:' + to, { type: 'json' });
  } catch (e) {
    return null;
  }
  if (!rec || !rec.name || rec.gender !== me.gender) return null;
  return rec;
}

/// GET /api/chat/thread?with=<id>[&since=<ms>] — the lines, oldest first.
/// `since` returns only what arrived after that stamp, which is how the open
/// screen asks for new lines without re-reading the conversation.
async function chatThread(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);
  const url = new URL(req.url);
  const to = String(url.searchParams.get('with') || '').trim().toLowerCase();
  const rec = await reachable(env, me, to);
  if (!rec) return json({ error: 'not found' }, 404);

  const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
  const keys = await idxRead(env, talkPrefix(me.id, to));
  if (!keys) return json({ error: 'storage unavailable', why: 'index' }, 503);
  // The newest page, so a long conversation opens at its end instead of at its
  // beginning. The key prefix is the stamp, so the index is already in order.
  const page = keys.slice(-THREAD_PAGE);
  let got = {};
  try {
    got = await env.PROFILES.getMany(page, { type: 'json' });
  } catch (e) {
    got = {};
  }
  const messages = [];
  for (const name of page) {
    const m = got[name];
    if (!m || typeof m.text !== 'string' || typeof m.from !== 'string') continue;
    const at = Number(m.at) || 0;
    if (since && at <= since) continue;
    messages.push({
      id: name.slice(name.lastIndexOf('/') + 1),
      from: m.from,
      mine: m.from === me.id,
      text: m.text,
      at,
    });
  }
  return json({
    with: to,
    gender: me.gender,
    count: messages.length,
    messages,
    peer: personCard(to, rec, await presenceFor(env, rec)),
  });
}

/// POST /api/chat/send {to, text} — one line into the conversation. The gender
/// rule is enforced here, at the write, so a male cannot reach a female profile
/// by any request even if the phone asked for it.
async function chatSend(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await withId(env, await caller(req, env), body);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);

  const to = String(body.to || '').trim().toLowerCase();
  const rec = await reachable(env, me, to);
  if (!rec) return json({ error: 'not found' }, 404);

  const text = String(body.text || '').replace(/[ \t]+$/gm, '').replace(/^\s+/, '');
  if (!text) return json({ error: 'empty' }, 400);
  if (text.length > MAX_TEXT) return json({ error: 'too_long', max: MAX_TEXT }, 413);

  const now = Date.now();
  const rlKey = 'rl:' + me.sub;
  let rl = null;
  try {
    rl = await env.PROFILES.get(rlKey, { type: 'json' });
  } catch (e) {
    rl = null;
  }
  const win = rl && now - (Number(rl.at) || 0) < SEND_WINDOW_MS ? rl : { at: now, n: 0 };
  if ((Number(win.n) || 0) >= SEND_PER_WINDOW) return json({ error: 'slow_down' }, 429);
  try {
    await env.PROFILES.put(rlKey, JSON.stringify({ at: win.at, n: (Number(win.n) || 0) + 1 }));
  } catch (e) {
    // The ceiling is a courtesy; a failed counter must not block the message.
  }

  const id = newLineId(now);
  try {
    await env.PROFILES.put(talkPrefix(me.id, to) + id, JSON.stringify({ from: me.id, text, at: now }));
    await idxAdd(env, talkPrefix(me.id, to), talkPrefix(me.id, to) + id);
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  // إشعار للطرف التاني لو مسجّل اشتراك ويب بوش. ما بيوقّفش الإرسال لو فشل.
  try {
    await notifyPeer(env, to, me, text);
  } catch (e) {}
  return json({ ok: true, id, at: now, to, text });
}

/// One push to every browser the recipient filed, carrying who wrote and what.
/// The bot service seals it (VAPID + aes128gcm); the worker only hands it over.
async function notifyPeer(env, toId, me, text) {
  const subs = (await env.PROFILES.get('push:' + toId, { type: 'json' })) || [];
  if (!Array.isArray(subs) || !subs.length) return;
  const base = env.NOTIFY_URL || 'https://sokoon-bot.onrender.com';
  const secret = env.NOTIFY_SECRET || 'sk9Qm2vT7xR4bL8nW3zP6yK1';
  const payload = {
    name: me.name || 'سكون',
    body: String(text).slice(0, 140),
    from: me.id || '',
    icon: me.photo ? 'https://ghonim-dml.pages.dev/api/photo/' + me.id : '',
    tag: 'chat-' + (me.id || ''),
  };
  await Promise.all(
    subs.slice(0, 8).map((s) =>
      fetch(base + '/notify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-secret': secret },
        body: JSON.stringify({ sub: { endpoint: s.endpoint, keys: s.keys }, payload }),
      }).catch(() => null)
    )
  );
}

// ── المنشورات ───────────────────────────────────────────────────────────────
//
// One wall for everyone, own gender only, newest first. A post is checked
// before it is stored: the words are run through the list in moderation.js, and
// a post that carries one is refused with a plain reason. Pictures and videos
// are not read by anything here, and this comment is the honest version of that.

const POST_TEXT_MAX = 1000;
const POST_IMAGE_MAX = 1300000; // base64 characters, about 950 KB of picture
// 32 kbps mono is what the app records: about 240 KB a minute, so a five-minute
// note is about 1.2 MB, and 1.7 M of base64 is the ceiling here.
const POST_VOICE_MAX = 1700000;
// فيديو الريلز: دقيقة واحدة من كاميرا الموبايل. ١٦ مليون حرف بيس٦٤ حواليها
// ١٢ ميجا فيديو، وده اللي الـKV الواحد بيستحمله بأمان.
const POST_VIDEO_MAX = 16000000; // about 12 MB of video
const WALL_PAGE = 40;
const REACTION_IDS = ['like', 'love', 'heart', 'laugh', 'sad', 'angry'];

/// One comment's reactions, as the comment itself keeps them: a face per
/// person, so nothing here can touch the post's own reactions. Comments written
/// before reactions existed kept a plain list of likers; that list is read as
/// «like» and is rewritten in the new shape the first time anyone reacts.
function commentReactions(c, me) {
  const rx = c && c.rx && typeof c.rx === 'object' ? c.rx : {};
  const out = {};
  for (const s of Object.keys(rx)) {
    const v = rx[s];
    if (REACTION_IDS.includes(v) && !out[s]) out[s] = v;
  }
  if (c && Array.isArray(c.likers)) {
    for (const s of c.likers) if (s && !out[s]) out[s] = 'like';
  }
  const counts = {};
  for (const id of REACTION_IDS) counts[id] = 0;
  for (const v of Object.values(out)) counts[v] += 1;
  const mine = me && me.sub ? out[me.sub] || '' : '';
  return {
    rx: out,
    counts,
    mine,
    total: Object.keys(out).length,
    likers: Object.keys(out).filter((s) => out[s] === 'like'),
  };
}

function postId(at) {
  const b = new Uint8Array(5);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += '23456789abcdefghjkmnpqrstuvwxyz'[x % 31];
  return String(at).padStart(13, '0') + '-' + s;
}

/// The post as the wall draws it: no sub, no secret, nothing about the reader
/// except the face he chose.
/// Who may see a post. The wall is already one gender's, so that check stays
/// where it is; this decides the post's own audience on top of it:
///   all   — everyone on that wall (the default, and what every old post is)
///   me    — the writer alone
///   only  — the writer, and the people he ticked in [to], and nobody else
/// Whether this caller wrote this post: by the profile id it carries, or by the
/// Google account behind it when the post was written before ids were kept.
function isWriter(me, rec) {
  if (!me || !rec) return false;
  if (rec.author && me.id && rec.author === me.id) return true;
  if (rec.sub && me.sub && rec.sub === me.sub) return true;
  return false;
}

function canSee(rec, me) {
  if (!rec || !me) return false;
  if (rec.sub && me.sub && rec.sub === me.sub) return true;
  if (rec.author && me.id && rec.author === me.id) return true;
  const vis = rec.vis || 'all';
  if (vis === 'me') return false;
  if (vis === 'only') {
    return Array.isArray(rec.to) && rec.to.includes(me.id);
  }
  return true;
}

function postCard(rec, me, myReaction) {
  return {
    id: rec.id,
    name: rec.name || '',
    author: rec.author || '',
    country: rec.country || '',
    cc: rec.cc || '',
    age: rec.age || 0,
    gender: rec.gender || '',
    text: rec.text || '',
    kind: rec.kind || 'text',
    seconds: rec.seconds || 0,
    media:
      rec.kind === 'image' || rec.kind === 'video' || rec.kind === 'voice'
        ? '/api/posts/media/' + rec.id
        : '',
    at: rec.at || 0,
    // His own post is his by the profile id it carries: a phone that signs in
    // with its own session has no Google sub, and its posts are still its own.
    mine: !!(me && ((rec.author && me.id && rec.author === me.id) || (rec.sub && me.sub && rec.sub === me.sub))),
    mentions: rec.mentions || [],
    commentCount: rec.cm || 0,
    reactors: rec.reactors || [],
    shares: rec.shares || 0,
    shared: rec.shared || null,
    reactions: rec.reactions || {},
    myReaction: myReaction || '',
    vis: rec.vis || 'all',
    // The list is the writer's business: nobody else is told who was ticked.
    to: me && rec.sub && rec.sub === me.sub ? rec.to || [] : [],
    edited: rec.edited || 0,
  };
}

/// POST /api/posts/new {kind, text, media, seconds}
async function postNew(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await withId(env, await caller(req, env), body);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);

  const kind = ['text', 'image', 'video', 'voice'].includes(body.kind)
    ? body.kind
    : 'text';
  const text = String(body.text || '').trim();
  const media = typeof body.media === 'string' ? body.media : '';
  const seconds = Math.max(0, Math.min(600, Number(body.seconds) || 0));
  // Who the post names. Same gender only, and only people who are really here:
  // a mention of an id that is not there is dropped, not stored.
  const mentions = [];
  if (Array.isArray(body.mentions)) {
    for (const raw of body.mentions.slice(0, 10)) {
      const id = String(raw || '').trim().toLowerCase();
      if (!/^[a-z0-9]{6,16}$/.test(id) || id === me.id) continue;
      if (mentions.some((m) => m.id === id)) continue;
      let other = null;
      try {
        other = await env.PROFILES.get('p:' + id, { type: 'json' });
      } catch (e) {
        continue;
      }
      if (!other || !other.name || other.gender !== me.gender) continue;
      mentions.push({ id, name: other.name });
    }
  }

  if (!text && !media) return json({ error: 'empty' }, 400);
  if (text.length > POST_TEXT_MAX) return json({ error: 'too_long' }, 413);
  if (kind !== 'text' && !media) return json({ error: 'no_media' }, 400);
  if (media) {
    const cap =
      kind === 'image'
        ? POST_IMAGE_MAX
        : kind === 'voice'
          ? POST_VOICE_MAX
          : POST_VIDEO_MAX;
    if (media.length > cap) return json({ error: 'too_big', max: cap }, 413);
  }

  // The check, before anything is written.
  const hit = findBlocked(text);
  if (hit) return json({ error: 'blocked', why: 'word' }, 422);

  let rec = null;
  try {
    rec = await env.PROFILES.get('p:' + me.id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || !rec.name) return json({ error: 'no_profile' }, 403);

  const at = Date.now();
  const id = postId(at);
  const vis = ['all', 'me', 'only'].includes(body.vis) ? body.vis : 'all';
  const to = [];
  if (vis === 'only' && Array.isArray(body.to)) {
    for (const raw of body.to.slice(0, 50)) {
      const id2 = String(raw || '').trim().toLowerCase();
      if (!/^[a-z0-9]{6,16}$/.test(id2) || id2 === me.id) continue;
      if (to.includes(id2)) continue;
      to.push(id2);
    }
  }
  if (vis === 'only' && !to.length) return json({ error: 'no_audience' }, 400);

  const post = {
    id,
    sub: me.sub,
    author: me.id,
    name: rec.name,
    country: rec.country || '',
    cc: rec.cc || '',
    age: rec.age || 0,
    gender: rec.gender,
    text,
    kind,
    seconds,
    at,
    mentions,
    vis,
    to,
    edited: 0,
    reactions: { like: 0, love: 0, heart: 0, laugh: 0, sad: 0, angry: 0 },
  };
  try {
    if (media) {
      await env.PROFILES.put('pm:' + id, JSON.stringify({ kind, data: media }));
    }
    await env.PROFILES.put('post:' + id, JSON.stringify(post));
    await idxAdd(env, 'post:', 'post:' + id);
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, post: postCard(post, me, '') });
}

/// GET /api/posts/wall[?since=<ms>] — the newest posts of the caller's own
/// gender, newest first.
async function postWall(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  const url = new URL(req.url);
  const since = Math.max(0, Number(url.searchParams.get('since')) || 0);

  // الحيطة الكاملة بتتحفظ في KV لدقيقتين ونص: كل اللي فاتح التطبيق بيسأل كل
  // دقيقة، والرد بيبقى من غير أي طلب للأوبجكت. الطلب اللي بيجيب الجديد بس
  // (since) بيمر على الأوبجكت زي ما هو.
  const wallKey = 'wc:' + me.gender;
  if (!since) {
    try {
      const hit = await env.PROFILES.get(wallKey);
      if (hit) {
        return new Response(hit, {
          headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' },
        });
      }
    } catch (e) {}
  }

  const keys = await idxRead(env, 'post:');
  if (!keys) return json({ error: 'storage unavailable', why: 'index' }, 503);
  const page = keys.slice(-WALL_PAGE);
  let recs = {};
  try {
    recs = await env.PROFILES.getMany(page, { type: 'json' });
  } catch (e) {
    recs = {};
  }
  const posts = [];
  const visible = [];
  for (const name of page) {
    const rec = recs[name];
    if (!rec || rec.gender !== me.gender) continue;
    if (!canSee(rec, me)) continue;
    if (since && (rec.at || 0) <= since) continue;
    visible.push(rec);
  }
  // رد فعل كل بوست يتقرا مع بعضه في طلب واحد بدل طلب لكل بوست: الحيطة كانت
  // بتاكل من حصة الأوبجكت بعدد المنشورات في كل قراءة.
  let mine = {};
  if (visible.length) {
    const prKeys = visible.map((rec) => 'pr:' + rec.id + ':' + me.sub);
    try {
      mine = await env.PROFILES.getMany(prKeys);
    } catch (e) {
      mine = {};
    }
  }
  for (const rec of visible) {
    const my = mine['pr:' + rec.id + ':' + me.sub] || '';
    posts.push(postCard(rec, me, my));
  }
  posts.reverse();
  const body = JSON.stringify({ gender: me.gender, count: posts.length, posts });
  if (!since) {
    try {
      await env.PROFILES.put(wallKey, body, { expirationTtl: 150 });
    } catch (e) {}
  }
  return new Response(body, {
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' },
  });
}

/// POST /api/posts/delete {post} — his own post, taken off the wall. The
/// record and its media go, and the index forgets the key so the wall stops
/// reading it. Nobody else can delete it: the writer's id is checked here.
async function postDelete(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec) return json({ ok: true, gone: true });
  if (!isWriter(me, rec)) return json({ error: 'not yours' }, 403);
  try {
    await env.PROFILES.delete('post:' + id);
    await idxDel(env, 'post:', 'post:' + id);
    await env.PROFILES.delete('pm:' + id);
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true });
}

/// POST /api/posts/edit {post, text} — his own words, corrected. The post keeps
/// the time it was written and carries the time it was changed, so the wall can
/// say «تم التعديل».
async function postEdit(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  const text = String(body.text || '').trim();
  if (text.length > POST_TEXT_MAX) return json({ error: 'too_long' }, 413);
  if (findBlocked(text)) return json({ error: 'blocked', why: 'word' }, 422);
  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec) return json({ error: 'not found' }, 404);
  if (!isWriter(me, rec)) return json({ error: 'not yours' }, 403);
  if (!text && !(rec.kind && rec.kind !== 'text')) {
    return json({ error: 'empty' }, 400);
  }
  const edited = Date.now();
  const next = { ...rec, text, edited };
  try {
    await env.PROFILES.put('post:' + id, JSON.stringify(next));
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, post: postCard(next, me, '') });
}

/// POST /api/posts/privacy {post, vis, to} — who sees it: everyone on the wall,
/// him alone, or only the people he ticks.
async function postPrivacy(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  const vis = ['all', 'me', 'only'].includes(body.vis) ? body.vis : '';
  if (!vis) return json({ error: 'bad vis' }, 400);
  const to = [];
  if (vis === 'only') {
    if (!Array.isArray(body.to)) return json({ error: 'no_audience' }, 400);
    for (const raw of body.to.slice(0, 50)) {
      const one = String(raw || '').trim().toLowerCase();
      if (!/^[a-z0-9]{6,16}$/.test(one) || one === me.id) continue;
      if (to.includes(one)) continue;
      to.push(one);
    }
    if (!to.length) return json({ error: 'no_audience' }, 400);
  }
  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec) return json({ error: 'not found' }, 404);
  if (!isWriter(me, rec)) return json({ error: 'not yours' }, 403);
  const next = { ...rec, vis, to };
  try {
    await env.PROFILES.put('post:' + id, JSON.stringify(next));
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, vis, to });
}

/// POST /api/posts/react {post, reaction} — the same face again takes it off,
/// another one moves it.
async function postReact(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  const want = String(body.reaction || '');
  if (!REACTION_IDS.includes(want)) return json({ error: 'bad reaction' }, 400);

  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  // Same rule as everywhere else: a post of the other gender does not exist,
  // and neither does one whose audience does not include him.
  if (!rec || rec.gender !== me.gender || !canSee(rec, me)) {
    return json({ error: 'not found' }, 404);
  }

  const key = 'pr:' + id + ':' + me.sub;
  let had = '';
  try {
    had = (await env.PROFILES.get(key)) || '';
  } catch (e) {
    had = '';
  }
  const counts = { like: 0, love: 0, heart: 0, laugh: 0, sad: 0, angry: 0, ...(rec.reactions || {}) };
  let now = want;
  if (had === want) {
    counts[want] = Math.max(0, (counts[want] || 0) - 1);
    now = '';
    try {
      await env.PROFILES.delete(key);
    } catch (e) {}
  } else {
    if (had && counts[had]) counts[had] = Math.max(0, counts[had] - 1);
    counts[want] = (counts[want] || 0) + 1;
    try {
      await env.PROFILES.put(key, want);
    } catch (e) {
      return json({ error: 'storage unavailable' }, 503);
    }
  }
  // The last three who reacted, kept on the post itself so the wall can say
  // «تم التفاعل بواسطة …» without a read per post.
  let reactors = Array.isArray(rec.reactors) ? rec.reactors : [];
  if (now) {
    let mineRec = null;
    try {
      mineRec = await env.PROFILES.get('p:' + me.id, { type: 'json' });
    } catch (e) {
      mineRec = null;
    }
    reactors = [
      { id: me.id, name: (mineRec && mineRec.name) || '' },
      ...reactors.filter((r) => r && r.id !== me.id),
    ].slice(0, 3);
  } else {
    reactors = reactors.filter((r) => r && r.id !== me.id);
  }
  try {
    await env.PROFILES.put(
      'post:' + id,
      JSON.stringify({ ...rec, reactions: counts, reactors }),
    );
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, myReaction: now, reactions: counts, reactors });
}

/// GET /api/posts/media/<id> — the picture, video or voice note itself, for the
/// same gender only, straight out of the store.
async function postMedia(req, env, id) {
  // The player and the recorder cannot carry a header, so this one endpoint
  // also takes the same ID token in the query. It is the same check: the token
  // is verified and the gender bound to it decides.
  const url = new URL(req.url);
  const q = url.searchParams.get('t') || '';
  let me = await caller(req, env);
  if (!me && q) {
    const claims = await verifyIdToken(q, env);
    if (!claims) {
      // Not a Google token: a session this worker signed, read exactly as
      // caller() reads it. A phone that never signed in with Google still has
      // to see the pictures of its own wall.
      const sess = await readSession(env, q);
      if (sess) {
        let sessRec = null;
        try {
          sessRec = await env.PROFILES.get('p:' + sess.id, { type: 'json' });
        } catch (e) {
          sessRec = null;
        }
        if (sessRec && sessRec.secret) {
          me = { sub: '', gender: sessRec.gender || '', id: sess.id };
        }
      }
    }
    if (claims) {
      let bind = null;
      try {
        bind = await env.PROFILES.get('g:' + claims.sub, { type: 'json' });
      } catch (e) {
        bind = null;
      }
      me = {
        sub: claims.sub,
        gender: (bind && bind.gender) || '',
        id: (bind && bind.id) || '',
      };
    }
  }
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || rec.gender !== me.gender) return json({ error: 'not found' }, 404);
  let m = null;
  try {
    m = await env.PROFILES.get('pm:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!m || !m.data) return json({ error: 'not found' }, 404);
  const type =
    m.kind === 'image'
      ? 'image/jpeg'
      : m.kind === 'voice'
        ? 'audio/mp4'
        : 'video/mp4';
  const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': type,
      'cache-control': 'private, max-age=86400',
      ...CORS,
    },
  });
}

// ── الأصدقاء ────────────────────────────────────────────────────────────────
//
// A request is one key, `fr:<who receives>:<who asked>`. Accepting writes the
// friendship both ways and deletes the request. A refusal deletes the request
// and nothing else: the one who asked is never told, and never sees a trace.

/// A friendship is one key on each side, so either list finds it with its own
/// prefix and nobody has to know how the pair was sorted.
function friendKeys(a, b) {
  return ['fd:' + a + ':' + b, 'fd:' + b + ':' + a];
}

/// POST /api/friends/ask {to} — ask, or accept when they already asked you.
async function friendAsk(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);
  const to = String(body.to || '').trim().toLowerCase();
  const rec = await reachable(env, me, to);
  if (!rec) return json({ error: 'not found' }, 404);

  const key = 'fd:' + me.id + ':' + to;
  let already = null;
  try {
    already = await env.PROFILES.get(key, { type: 'json' });
  } catch (e) {
    already = null;
  }
  if (already) return json({ ok: true, state: 'friends' });

  // They asked first: this is the answer, and it is a yes.
  let theirs = null;
  try {
    theirs = await env.PROFILES.get('fr:' + me.id + ':' + to, { type: 'json' });
  } catch (e) {
    theirs = null;
  }
  try {
    if (theirs) {
      for (const k of friendKeys(me.id, to)) {
        await env.PROFILES.put(k, JSON.stringify({ at: Date.now() }));
      }
      await idxAdd(env, 'fd:' + me.id + ':', 'fd:' + me.id + ':' + to);
      await idxAdd(env, 'fd:' + to + ':', 'fd:' + to + ':' + me.id);
      await env.PROFILES.delete('fr:' + me.id + ':' + to);
      return json({ ok: true, state: 'friends' });
    }
    let mine = null;
    try {
      mine = await env.PROFILES.get('p:' + me.id, { type: 'json' });
    } catch (e) {
      mine = null;
    }
    await idxAdd(env, 'fr:' + to + ':', 'fr:' + to + ':' + me.id);
    await env.PROFILES.put(
      'fr:' + to + ':' + me.id,
      JSON.stringify({
        from: me.id,
        name: (mine && mine.name) || '',
        cc: (mine && mine.cc) || '',
        country: (mine && mine.country) || '',
        age: (mine && mine.age) || 0,
        at: Date.now(),
      }),
    );
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, state: 'asked' });
}

/// POST /api/friends/answer {from, accept}
async function friendAnswer(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);
  const from = String(body.from || '').trim().toLowerCase();
  if (!/^[a-z0-9]{6,16}$/.test(from)) return json({ error: 'not found' }, 404);
  const key = 'fr:' + me.id + ':' + from;
  let req0 = null;
  try {
    req0 = await env.PROFILES.get(key, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!req0) return json({ error: 'not found' }, 404);
  try {
    if (body.accept === true) {
      for (const k of friendKeys(me.id, from)) {
        await env.PROFILES.put(k, JSON.stringify({ at: Date.now() }));
      }
      await env.PROFILES.delete(key);
      return json({ ok: true, state: 'friends' });
    }
    // A no is only ever told to the person who said it.
    await env.PROFILES.delete(key);
    return json({ ok: true, state: 'declined' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
}

/// GET /api/friends/list — his friends, and the requests waiting on him.
async function friendList(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);

  const friends = [];
  const requests = [];
  try {
    const fdKeys = (await idxRead(env, 'fd:' + me.id + ':')) || [];
    for (const name of fdKeys) {
      const other = String(name).slice(('fd:' + me.id + ':').length);
      if (!other) continue;
      let rec = null;
      try {
        rec = await env.PROFILES.get('p:' + other, { type: 'json' });
      } catch (e) {
        continue;
      }
      if (!rec || !rec.name || rec.gender !== me.gender) continue;
      friends.push(personCard(other, rec, await presenceFor(env, rec)));
    }
    const frKeys = (await idxRead(env, 'fr:' + me.id + ':')) || [];
    for (const name of frKeys) {
      let r = null;
      try {
        r = await env.PROFILES.get(name, { type: 'json' });
      } catch (e) {
        continue;
      }
      if (!r || !r.from) continue;
      let rec = null;
      try {
        rec = await env.PROFILES.get('p:' + r.from, { type: 'json' });
      } catch (e) {
        continue;
      }
      if (!rec || !rec.name || rec.gender !== me.gender) continue;
      requests.push(personCard(r.from, rec, await presenceFor(env, rec)));
    }
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ count: friends.length, friends, requests });
}

// ── تعليقات المنشور ────────────────────────────────────────────────────────
//
// Comments are read when the post is opened, not with the wall: forty posts
// would otherwise mean forty reads for something nobody asked to see yet.

const COMMENT_MAX = 500;

/// POST /api/posts/comment {post, text}
async function postComment(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await withId(env, await caller(req, env), body);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  const text = String(body.text || '').trim();
  const media = typeof body.media === 'string' ? body.media : '';
  const seconds = Math.max(0, Math.min(600, Number(body.seconds) || 0));
  const replyTo = String(body.reply || '');
  if (replyTo && !/^[0-9]{13}-[a-z0-9]{5}$/.test(replyTo)) {
    return json({ error: 'not found' }, 404);
  }
  if (!text && !media) return json({ error: 'empty' }, 400);
  if (text.length > COMMENT_MAX) return json({ error: 'too_long' }, 413);
  if (media.length > POST_VOICE_MAX) return json({ error: 'too_big' }, 413);
  if (findBlocked(text)) return json({ error: 'blocked', why: 'word' }, 422);

  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || rec.gender !== me.gender || !canSee(rec, me)) {
    return json({ error: 'not found' }, 404);
  }

  // A reply points at a comment on the same post, or it does not exist.
  if (replyTo) {
    let parent = null;
    try {
      parent = await env.PROFILES.get('pc:' + id + ':' + replyTo, { type: 'json' });
    } catch (e) {
      parent = null;
    }
    if (!parent) return json({ error: 'not found' }, 404);
  }

  let mine = null;
  try {
    mine = await env.PROFILES.get('p:' + me.id, { type: 'json' });
  } catch (e) {
    mine = null;
  }
  const at = Date.now();
  const cid = postId(at);
  const comment = {
    id: cid,
    sub: me.sub,
    author: me.id,
    name: (mine && mine.name) || '',
    text,
    seconds,
    kind: media ? 'voice' : 'text',
    at,
    reply: replyTo,
    rx: {},
    likers: [],
  };
  try {
    if (media) {
      await env.PROFILES.put('pcm:' + cid, JSON.stringify({ data: media }));
    }
    await env.PROFILES.put('pc:' + id + ':' + cid, JSON.stringify(comment));
    await idxAdd(env, 'pc:' + id + ':', 'pc:' + id + ':' + cid);
    await env.PROFILES.put(
      'post:' + id,
      JSON.stringify({ ...rec, cm: (rec.cm || 0) + 1 }),
    );
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({
    ok: true,
    comment: {
      id: cid,
      name: comment.name,
      author: me.id,
      text,
      at,
      seconds,
      kind: comment.kind,
      media: media ? '/api/posts/cmedia/' + cid : '',
      mine: true,
      reply: replyTo,
      likes: 0,
      myLike: false,
    },
    count: (rec.cm || 0) + 1,
  });
}

/// GET /api/posts/comments?post=<id> — the comments, oldest first.
async function postComments(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  const url = new URL(req.url);
  const id = String(url.searchParams.get('post') || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || rec.gender !== me.gender || !canSee(rec, me)) {
    return json({ error: 'not found' }, 404);
  }
  const cmKeys = await idxRead(env, 'pc:' + id + ':');
  if (!cmKeys) return json({ error: 'storage unavailable', why: 'index' }, 503);
  const out = [];
  for (const name of cmKeys.slice(-100)) {
    let c = null;
    try {
      c = await env.PROFILES.get(name, { type: 'json' });
    } catch (e) {
      continue;
    }
    if (!c || (!c.text && c.kind !== 'voice')) continue;
    const seen = commentReactions(c, me);
    out.push({
      id: c.id,
      name: c.name || '',
      author: c.author || '',
      text: c.text || '',
      at: c.at || 0,
      seconds: c.seconds || 0,
      kind: c.kind || 'text',
      media: c.kind === 'voice' ? '/api/posts/cmedia/' + c.id : '',
      mine: !!(me.sub && c.sub === me.sub),
      reply: c.reply || '',
      likes: seen.total,
      myLike: seen.mine === 'like',
      reactions: seen.counts,
      myReaction: seen.mine,
    });
  }
  return json({ count: out.length, comments: out });
}

/// POST /api/posts/cdelete {post, comment} — one comment taken off a post.
/// Two people may do it: the one who wrote the comment, and the one who wrote
/// the post it sits on.
async function postCommentDelete(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.sub) return json({ error: 'no_id' }, 403);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  const cid = String(body.comment || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(cid)) return json({ error: 'not found' }, 404);

  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || rec.gender !== me.gender || !canSee(rec, me)) {
    return json({ error: 'not found' }, 404);
  }

  const key = 'pc:' + id + ':' + cid;
  let c = null;
  try {
    c = await env.PROFILES.get(key, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  // Already gone is the answer he wanted.
  if (!c) return json({ ok: true, gone: true });

  const writer = !!(c.sub && c.sub === me.sub);
  const owner = !!(rec.sub && rec.sub === me.sub);
  if (!writer && !owner) return json({ error: 'not yours' }, 403);

  try {
    await env.PROFILES.delete(key);
    await idxDel(env, 'pc:' + id + ':', key);
    await env.PROFILES.delete('pcm:' + cid);
    await env.PROFILES.put(
      'post:' + id,
      JSON.stringify({ ...rec, cm: Math.max(0, (rec.cm || 0) - 1) }),
    );
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, count: Math.max(0, (rec.cm || 0) - 1) });
}

/// POST /api/posts/clike {post, comment, reaction} — a reaction on one comment,
/// and the same face again takes it back. Kept on the comment itself, never on
/// the post: the post's own reactions are a different record and this handler
/// does not touch them. The list still costs no extra read per comment.
async function postCommentLike(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.sub) return json({ error: 'no_id' }, 403);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  const cid = String(body.comment || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(cid)) return json({ error: 'not found' }, 404);
  // Which face, if the app sent one. An older app sends none, and a like is
  // what its own button meant.
  const want = body.reaction ? String(body.reaction) : 'like';
  if (!REACTION_IDS.includes(want)) return json({ error: 'bad reaction' }, 400);

  let rec = null;
  try {
    rec = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || rec.gender !== me.gender || !canSee(rec, me)) {
    return json({ error: 'not found' }, 404);
  }

  const key = 'pc:' + id + ':' + cid;
  let c = null;
  try {
    c = await env.PROFILES.get(key, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!c) return json({ error: 'not found' }, 404);

  const seen = commentReactions(c, me);
  const rx = { ...seen.rx };
  if (rx[me.sub] === want) delete rx[me.sub];
  else rx[me.sub] = want;
  const counts = {};
  for (const id of REACTION_IDS) counts[id] = 0;
  for (const v of Object.values(rx)) counts[v] += 1;
  const likers = Object.keys(rx).filter((s) => rx[s] === 'like');
  const total = Object.keys(rx).length;
  try {
    await env.PROFILES.put(key, JSON.stringify({ ...c, rx, likers }));
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  const mine = rx[me.sub] || '';
  return json({
    ok: true,
    likes: total,
    myLike: mine === 'like',
    reactions: counts,
    myReaction: mine,
  });
}

/// POST /api/posts/share {post, text} — someone else's post, put on his own
/// page. The share is a post of its own: his words, and inside it the original
/// writer's name and the original post, kept as a copy so it still reads right
/// even if the first post is gone.
async function postShare(req, env) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad json' }, 400);
  }
  const me = await withId(env, await caller(req, env), body);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);
  if (!me.id) return json({ error: 'no_id' }, 403);
  const id = String(body.post || '');
  if (!/^[0-9]{13}-[a-z0-9]{5}$/.test(id)) return json({ error: 'not found' }, 404);
  const text = String(body.text || '').trim();
  if (text.length > POST_TEXT_MAX) return json({ error: 'too_long' }, 413);
  if (findBlocked(text)) return json({ error: 'blocked', why: 'word' }, 422);

  let src = null;
  try {
    src = await env.PROFILES.get('post:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  // Same rule as everywhere else: a post of the other gender does not exist,
  // and neither does one he is not allowed to see.
  if (!src || src.gender !== me.gender || !canSee(src, me)) {
    return json({ error: 'not found' }, 404);
  }

  let mine = null;
  try {
    mine = await env.PROFILES.get('p:' + me.id, { type: 'json' });
  } catch (e) {
    mine = null;
  }
  if (!mine || !mine.name) return json({ error: 'no_profile' }, 403);

  const at = Date.now();
  const nid = postId(at);
  const post = {
    id: nid,
    sub: me.sub,
    author: me.id,
    name: mine.name,
    country: mine.country || '',
    cc: mine.cc || '',
    age: mine.age || 0,
    gender: me.gender,
    text,
    kind: 'share',
    seconds: 0,
    at,
    mentions: [],
    reactions: { like: 0, love: 0, heart: 0, laugh: 0, sad: 0, angry: 0 },
    shared: {
      id: src.id,
      name: src.name || '',
      author: src.author || '',
      at: src.at || 0,
      text: src.text || '',
      kind: src.kind || 'text',
      seconds: src.seconds || 0,
      media: src.kind && src.kind !== 'text' ? '/api/posts/media/' + src.id : '',
    },
  };
  try {
    await env.PROFILES.put('post:' + nid, JSON.stringify(post));
    await idxAdd(env, 'post:', 'post:' + nid);
    await env.PROFILES.put(
      'post:' + src.id,
      JSON.stringify({ ...src, shares: (src.shares || 0) + 1 }),
    );
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  return json({ ok: true, post: postCard(post, me, '') });
}

/// GET /api/posts/cmedia/<commentId> — the voice note inside a comment. The
/// same rule as a post's media: the token in the query, and the post's gender.
async function commentMedia(req, env, cid) {
  const url = new URL(req.url);
  const q = url.searchParams.get('t') || '';
  let me = await caller(req, env);
  if (!me && q) {
    const claims = await verifyIdToken(q, env);
    if (!claims) {
      // Not a Google token: a session this worker signed, read exactly as
      // caller() reads it. A phone that never signed in with Google still has
      // to see the pictures of its own wall.
      const sess = await readSession(env, q);
      if (sess) {
        let sessRec = null;
        try {
          sessRec = await env.PROFILES.get('p:' + sess.id, { type: 'json' });
        } catch (e) {
          sessRec = null;
        }
        if (sessRec && sessRec.secret) {
          me = { sub: '', gender: sessRec.gender || '', id: sess.id };
        }
      }
    }
    if (claims) {
      let bind = null;
      try {
        bind = await env.PROFILES.get('g:' + claims.sub, { type: 'json' });
      } catch (e) {
        bind = null;
      }
      me = {
        sub: claims.sub,
        gender: (bind && bind.gender) || '',
        id: (bind && bind.id) || '',
      };
    }
  }
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.gender) return json({ error: 'no_gender' }, 403);

  // Which post the comment belongs to is the gender check's business: walk the
  // post records until one holds this comment id.
  const keys = await idxRead(env, 'post:');
  if (!keys) return json({ error: 'storage unavailable', why: 'index' }, 503);
  let gender = '';
  for (const name of keys.slice(-200)) {
    let held = null;
    try {
      held = await env.PROFILES.get('pc:' + name.slice(5) + ':' + cid);
    } catch (e) {
      held = null;
    }
    if (!held) continue;
    let rec = null;
    try {
      rec = await env.PROFILES.get(k.name, { type: 'json' });
    } catch (e) {
      rec = null;
    }
    gender = (rec && rec.gender) || '';
    break;
  }
  if (gender !== me.gender) return json({ error: 'not found' }, 404);
  let m = null;
  try {
    m = await env.PROFILES.get('pcm:' + cid, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!m || !m.data) return json({ error: 'not found' }, 404);
  const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': 'audio/mp4',
      'cache-control': 'private, max-age=86400',
      ...CORS,
    },
  });
}

// ——————————————————————————————— المكالمات
//
// A call is a room the owner makes, and only the friends he adds may enter it.
// The room lives in KV under `call:<id>`: who owns it, whether it is voice or
// video, and who is inside. The join token is signed here with the call
// service's own key, so the phone never holds a key and nobody can mint his own
// way into a room. Nothing in any answer names the service the calls run on.

const CALL_MAX = 8;

function callId() {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  const r = crypto.getRandomValues(new Uint8Array(12));
  for (const b of r) s += a[b % a.length];
  return s;
}

/// The room as it is stored, or null.
async function callGet(env, id) {
  try {
    return await env.PROFILES.get('call:' + id, { type: 'json' });
  } catch (e) {
    return null;
  }
}

async function callPut(env, id, rec) {
  await env.PROFILES.put('call:' + id, JSON.stringify(rec), {
    expirationTtl: 60 * 60 * 12,
  });
}

async function callNew(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.id) return json({ error: 'no_id' }, 403);
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const kind = body.kind === 'video' ? 'video' : 'voice';
  // No card, no call: the minutes live on the server, so a phone that skips the
  // code screen still cannot open a room.
  const left = await minLeft(env, me.id);
  // A trace of every attempt, so a call that never reaches the room can be
  // read back instead of guessed at.
  try {
    await env.PROFILES.put('try:' + me.id, JSON.stringify({ at: Date.now(), left, kind }));
  } catch (e) {}
  if (left <= 0) return json({ error: 'no_minutes' }, 402);
  const id = callId();
  const rec = { owner: me.id, kind, members: [me.id], at: Date.now() };
  await callPut(env, id, rec);
  return json({ id, kind, members: rec.members });
}

async function callAdd(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.id) return json({ error: 'no_id' }, 403);
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const id = String(body.id || '');
  const person = String(body.person || '');
  if (!id || !person) return json({ error: 'bad request' }, 400);
  const rec = await callGet(env, id);
  if (!rec) return json({ error: 'no_call' }, 404);
  // Only the owner adds anyone, and only a friend of his.
  if (rec.owner !== me.id) return json({ error: 'not_owner' }, 403);
  const fd = (await idxRead(env, 'fd:' + me.id + ':')) || [];
  const isFriend = fd.some((k) => String(k) === 'fd:' + me.id + ':' + person);
  if (!isFriend) return json({ error: 'not_friend' }, 403);
  // Adding someone is an invitation, not a seat: he is in the call only when
  // he says yes, and the owner is told when he says no.
  if (!rec.members.includes(person)) {
    if (rec.members.length >= CALL_MAX) return json({ error: 'full' }, 409);
    rec.invites = rec.invites || {};
    rec.invites[person] = 'pending';
    await callPut(env, id, rec);
  }
  return json({ id, kind: rec.kind, members: rec.members, invites: rec.invites || {} });
}

/// base64url of bytes, the way a JWT wants them.
function b64u(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/// ── الحساب بالبريد: sign up, the code, sign in ─────────────────────────────
/// The account is the email address. One record per address holds the password
/// as a slow hash with its own salt, whether the address was confirmed, and the
/// profile it owns. Google is the other door to the same record: a Google token
/// whose address matches opens the same account.
const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_TRIES = 6;
const SIGNUP_PER_HOUR = 5;

function normEmail(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s.length < 6 || s.length > 120) return '';
  if (!/^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(s)) return '';
  return s;
}

function hex(bytes) {
  let out = '';
  for (const b of new Uint8Array(bytes)) out += b.toString(16).padStart(2, '0');
  return out;
}

/// PBKDF2-SHA256 over a per-account salt and a server pepper. The round count is
/// what a free Worker will actually finish inside its CPU budget: a bigger count
/// threw «1101» on every sign-up, which is worse than a smaller one that runs.
/// The pepper is the worker's own secret, so a stolen copy of the store alone is
/// not enough to start guessing.
const PBKDF2_ROUNDS = 2000;
async function hashPassword(password, salt, env) {
  const enc = new TextEncoder();
  const pepper = (env && env.SESSION_SECRET) || '';
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(password + '|' + pepper),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ROUNDS, hash: 'SHA-256' },
    key,
    256,
  );
  return hex(bits);
}

function codeSix() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(n).padStart(6, '0');
}

async function accountGet(env, email) {
  try {
    return await env.PROFILES.get('a:' + email, { type: 'json' });
  } catch (e) {
    return null;
  }
}

async function accountPut(env, email, rec) {
  await env.PROFILES.put('a:' + email, JSON.stringify(rec));
}

/// One send, one provider. The free tier is the point: Brevo first, Mailjet if
/// that is what is configured. No provider configured means the code cannot be
/// delivered, and the caller is told so plainly instead of being left waiting.
/// Base64 of a UTF-8 string. The old escape/unescape trick is not available in
/// the worker runtime, so the bytes are built by hand.
function b64utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function sendCodeMail(env, to, code) {
  const from = env.MAIL_FROM || '';
  const fromName = env.MAIL_FROM_NAME || 'سكون';
  const provider = String(env.MAIL_PROVIDER || '').toLowerCase();
  if (!from || !provider) return { ok: false, why: 'mail_off' };
  // The switch. Sending a code from his own address puts his name on mail that
  // goes to strangers who install the app, so it stays off until he says yes:
  // the switch is separate from the credentials on purpose.
  if (String(env.MAIL_SEND_ENABLED || '') !== 'true') return { ok: false, why: 'mail_off' };
  const subject = 'كود تأكيد سكون: ' + code;
  const text =
    'كود تأكيد بريدك في سكون هو: ' + code + '\n\n' +
    'الكود صالح ١٥ دقيقة. لو مش إنت اللي طلبت التسجيل، اتجاهل الرسالة دي.\n\nسكون';
  const html =
    '<div style="font-family:Tahoma,Arial,sans-serif;direction:rtl;text-align:right;padding:18px">' +
    '<p style="font-size:16px;margin:0 0 12px">كود تأكيد بريدك في سكون:</p>' +
    '<p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:0 0 16px">' + code + '</p>' +
    '<p style="font-size:13px;color:#555;margin:0">الكود صالح ١٥ دقيقة. لو مش إنت اللي طلبت التسجيل، اتجاهل الرسالة دي.</p>' +
    '<p style="font-size:13px;color:#555;margin:14px 0 0">سكون</p></div>';
  try {
    let res;
    if (provider === 'brevo') {
      res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': env.MAIL_API_KEY || '',
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: { email: from, name: fromName },
          to: [{ email: to }],
          subject,
          htmlContent: html,
          textContent: text,
        }),
      });
    } else if (provider === 'mailjet') {
      const auth = btoa((env.MAIL_API_KEY || '') + ':' + (env.MAIL_API_SECRET || ''));
      res = await fetch('https://api.mailjet.com/v3.1/send', {
        method: 'POST',
        headers: { authorization: 'Basic ' + auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          Messages: [
            {
              From: { Email: from, Name: fromName },
              To: [{ Email: to }],
              Subject: subject,
              TextPart: text,
              HTMLPart: html,
            },
          ],
        }),
      });
    } else if (provider === 'gmail') {
      // Send through his own Gmail with a refresh token kept as a worker
      // secret. One access token per send; the message is a plain RFC 822 mail.
      const tok = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: env.MAIL_CLIENT_ID || '',
          client_secret: env.MAIL_CLIENT_SECRET || '',
          refresh_token: env.MAIL_REFRESH_TOKEN || '',
          grant_type: 'refresh_token',
        }).toString(),
      });
      if (!tok.ok) {
        console.log('gmail token failed', tok.status);
        return { ok: false, why: 'mail_failed' };
      }
      const access = (await tok.json()).access_token || '';
      if (!access) return { ok: false, why: 'mail_failed' };
      const boundary = 'sokoon' + Date.now();
      const fromHeader = fromName
        ? '=?UTF-8?B?' + b64utf8(fromName) + '?= <' + from + '>'
        : from;
      const raw =
        'From: ' + fromHeader + '\r\n' +
        'To: ' + to + '\r\n' +
        'Subject: =?UTF-8?B?' + b64utf8(subject) + '?=\r\n' +
        'MIME-Version: 1.0\r\n' +
        'Content-Type: multipart/alternative; boundary="' + boundary + '"\r\n\r\n' +
        '--' + boundary + '\r\n' +
        'Content-Type: text/plain; charset="UTF-8"\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        b64utf8(text) + '\r\n' +
        '--' + boundary + '\r\n' +
        'Content-Type: text/html; charset="UTF-8"\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        b64utf8(html) + '\r\n' +
        '--' + boundary + '--';
      const rawB64 = b64utf8(raw)
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + access, 'content-type': 'application/json' },
        body: JSON.stringify({ raw: rawB64 }),
      });
    } else {
      return { ok: false, why: 'mail_off' };
    }
    if (!res.ok) {
      let why = '';
      try {
        why = (await res.text()).slice(0, 200);
      } catch (e) {}
      console.log('mail failed', res.status, why);
      return { ok: false, why: 'mail_failed' };
    }
    return { ok: true };
  } catch (e) {
    console.log('mail threw', String(e).slice(0, 200));
    return { ok: false, why: 'mail_failed' };
  }
}

async function sendCode(env, email, rec) {
  const code = codeSix();
  rec.code = await hashPassword(code, email, env);
  rec.codeExp = Date.now() + CODE_TTL_MS;
  rec.tries = 0;
  rec.sent = (rec.sent || 0) + 1;
  await accountPut(env, email, rec);
  return await sendCodeMail(env, email, code);
}

/// POST /api/account/signup {email, password}
async function accountSignup(req, env) {
  try {
    return await accountSignupInner(req, env);
  } catch (e) {
    // عشان السبب يبان في الرد بدل صفحة ١١٠١ الصامتة.
    return json({ error: 'signup_threw', why: String(e).slice(0, 200) }, 500);
  }
}

async function accountSignupInner(req, env) {
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const email = normEmail(body.email);
  const password = String(body.password || '');
  if (!email) return json({ error: 'bad email' }, 400);
  if (password.length < 8 || password.length > 128) return json({ error: 'bad password' }, 400);
  // One address, a handful of codes an hour: enough for a mistake, not enough
  // to use the app as a mail relay.
  const rlKey = 'rl:' + email;
  let rl = null;
  try {
    rl = await env.PROFILES.get(rlKey, { type: 'json' });
  } catch (e) {}
  const hourAgo = Date.now() - 60 * 60 * 1000;
  const recent = ((rl && rl.at) || []).filter((t) => t > hourAgo);
  if (recent.length >= SIGNUP_PER_HOUR) return json({ error: 'too many' }, 429);
  let rec = await accountGet(env, email);
  if (rec && rec.verified) return json({ error: 'exists' }, 409);
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  rec = {
    email,
    salt,
    hash: await hashPassword(password, salt, env),
    verified: false,
    created: (rec && rec.created) || Date.now(),
    profileId: (rec && rec.profileId) || '',
    sub: (rec && rec.sub) || '',
  };
  const sent = await sendCode(env, email, rec);
  recent.push(Date.now());
  try {
    await env.PROFILES.put(rlKey, JSON.stringify({ at: recent }), { expirationTtl: 3600 });
  } catch (e) {}
  if (!sent.ok) return json({ error: sent.why || 'mail_failed' }, 503);
  return json({ ok: true, sent: true });
}

/// POST /api/account/resend {email}
async function accountResend(req, env) {
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const email = normEmail(body.email);
  if (!email) return json({ error: 'bad email' }, 400);
  const rec = await accountGet(env, email);
  // Same answer whether or not the address is here: this endpoint never says
  // which addresses exist.
  if (!rec || rec.verified) return json({ ok: true });
  if ((rec.sent || 0) >= SIGNUP_PER_HOUR * 2) return json({ error: 'too many' }, 429);
  const sent = await sendCode(env, email, rec);
  if (!sent.ok) return json({ error: sent.why || 'mail_failed' }, 503);
  return json({ ok: true });
}

/// POST /api/account/verify {email, code, id, secret}
/// The code is what makes the account real. The phone then hands over the
/// profile it made for itself (its own id and secret), and that profile becomes
/// the account's face in the app.
async function accountVerify(req, env) {
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const email = normEmail(body.email);
  const code = String(body.code || '').trim();
  if (!email || !/^[0-9]{6}$/.test(code)) return json({ error: 'bad request' }, 400);
  const rec = await accountGet(env, email);
  if (!rec) return json({ error: 'bad code' }, 403);
  if (rec.verified) return json({ error: 'already' }, 409);
  if (!rec.codeExp || Date.now() > rec.codeExp) return json({ error: 'expired' }, 410);
  if ((rec.tries || 0) >= CODE_TRIES) return json({ error: 'too many' }, 429);
  const want = rec.code || '';
  const got = await hashPassword(code, email, env);
  rec.tries = (rec.tries || 0) + 1;
  if (want !== got) {
    await accountPut(env, email, rec);
    return json({ error: 'bad code' }, 403);
  }
  rec.verified = true;
  rec.code = '';
  rec.codeExp = 0;
  rec.tries = 0;
  const id = String(body.id || '').trim().toLowerCase();
  const secret = String(body.secret || '');
  if (/^[a-z0-9]{6,16}$/.test(id) && secret.length >= 16) {
    rec.profileId = id;
    // The profile the phone publishes next carries this same secret, so the two
    // are the same person from here on.
    let prof = null;
    try {
      prof = await env.PROFILES.get('p:' + id, { type: 'json' });
    } catch (e) {}
    if (prof && prof.secret && prof.secret !== secret) return json({ error: 'profile taken' }, 409);
  }
  await accountPut(env, email, rec);
  const token = await signSession(env, rec.profileId || id, email, 60 * 60 * 24 * 30);
  if (!token) return json({ error: 'sessions_off' }, 503);
  return json({ ok: true, id: rec.profileId || id, email, token });
}

/// POST /api/account/login {email, password}
async function accountLogin(req, env) {
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const email = normEmail(body.email);
  const password = String(body.password || '');
  if (!email || !password) return json({ error: 'bad request' }, 400);
  const rec = await accountGet(env, email);
  // An address that never finished signing up opens nothing, and the answer
  // does not say whether it exists.
  if (!rec || !rec.verified || !rec.hash) return json({ error: 'denied' }, 403);
  const got = await hashPassword(password, rec.salt, env);
  if (got !== rec.hash) return json({ error: 'denied' }, 403);
  if (!rec.profileId) return json({ error: 'no_profile' }, 409);
  const token = await signSession(env, rec.profileId, email, 60 * 60 * 24 * 30);
  if (!token) return json({ error: 'sessions_off' }, 503);
  return json({ ok: true, id: rec.profileId, email, token });
}

/// ── الحساب بلا جوجل ────────────────────────────────────────────────────────
/// A phone that never signed in with Google still owns the profile it wrote
/// here: the id and the secret it made on the phone. This trades that secret
/// for a short signed session token, so the rest of the API can answer a
/// person who has no Google account at all. The token names the profile, never
/// an email, and it carries no power beyond that one profile.
async function sessionKey(env) {
  const secret = env.SESSION_SECRET;
  if (!secret) return null;
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

async function signSession(env, id, email, ttl) {
  const k = await sessionKey(env);
  if (!k) return null;
  const now = Math.floor(Date.now() / 1000);
  const payload = { id, a: email || '', iat: now, exp: now + ttl };
  const body = 's1.' + b64u(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body));
  return body + '.' + b64u(sig);
}

async function readSession(env, token) {
  const k = await sessionKey(env);
  if (!k) return null;
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 's1') return null;
  const body = parts[0] + '.' + parts[1];
  let ok = false;
  try {
    ok = await crypto.subtle.verify(
      'HMAC',
      k,
      b64uBytes(parts[2]),
      new TextEncoder().encode(body),
    );
  } catch (e) {
    return null;
  }
  if (!ok) return null;
  let payload = null;
  try {
    payload = JSON.parse(new TextDecoder().decode(b64uBytes(parts[1])));
  } catch (e) {
    return null;
  }
  if (!payload || typeof payload.id !== 'string' || !/^[a-z0-9]{6,16}$/.test(payload.id)) return null;
  if (!(Number(payload.exp) > Math.floor(Date.now() / 1000))) return null;
  return payload;
}

/// POST /api/device/session {id, secret} — the profile's own secret buys a
/// session. A wrong secret is refused, and an unknown profile is refused the
/// same way, so the answer never says which ids exist.
async function deviceSession(req, env) {
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const id = String(body.id || '').trim().toLowerCase();
  const secret = String(body.secret || '');
  if (!/^[a-z0-9]{6,16}$/.test(id) || secret.length < 16) {
    return json({ error: 'forbidden' }, 403);
  }
  let rec = null;
  try {
    rec = await env.PROFILES.get('p:' + id, { type: 'json' });
  } catch (e) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!rec || !rec.secret || rec.secret !== secret) return json({ error: 'forbidden' }, 403);
  if (!rec.gender) return json({ error: 'no_gender' }, 403);
  const token = await signSession(env, id, rec.gender, 60 * 60 * 24 * 30);
  if (!token) return json({ error: 'sessions_off' }, 503);
  return json({ id, gender: rec.gender, name: rec.name || '', token });
}

/// A join token for one person in one room, signed with the call service's key.
async function callJwt(env, identity, room, name, ttl) {
  const key = env.LIVEKIT_API_KEY;
  const secret = env.LIVEKIT_API_SECRET;
  if (!key || !secret) return null;
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: key,
    sub: identity,
    nbf: now - 10,
    exp: now + ttl,
    name: name || '',
    video: {
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    },
  };
  const enc = new TextEncoder();
  const body = b64u(enc.encode(JSON.stringify(header))) + '.' + b64u(enc.encode(JSON.stringify(payload)));
  const k = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(body));
  return body + '.' + b64u(sig);
}

/// The minutes live in the card object: it is written and read in the same
/// breath when a card is redeemed, and a call that follows must see them.
async function minLeft(env, id) {
  try {
    const r = await env.CARDS.get(env.CARDS.idFromName('pool'))
      .fetch('https://cards/balance?id=' + encodeURIComponent(id));
    const j = await r.json();
    return Math.max(0, Number(j.left) || 0);
  } catch (e) {
    return minGet(env, id);
  }
}

async function minSpend(env, id, minutes) {
  try {
    const r = await env.CARDS.get(env.CARDS.idFromName('pool')).fetch('https://cards/spend', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, minutes }),
    });
    const j = await r.json();
    return Math.max(0, Number(j.left) || 0);
  } catch (e) {
    return minSet(env, id, (await minGet(env, id)) - minutes);
  }
}

/// Minutes a person has bought and not yet spent. The card is the only way in,
/// so this number is the only thing that lets a call start.
async function minGet(env, id) {
  try {
    const v = await env.PROFILES.get('min:' + id);
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch (e) {
    return 0;
  }
}

async function minSet(env, id, n) {
  await env.PROFILES.put('min:' + id, String(Math.max(0, Math.round(n))));
  return Math.max(0, Math.round(n));
}

async function callToken(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.id) return json({ error: 'no_id' }, 403);
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const id = String(body.id || '');
  const rec = await callGet(env, id);
  if (!rec) return json({ error: 'no_call' }, 404);
  if (!rec.members.includes(me.id)) return json({ error: 'not_member' }, 403);
  const token = await callJwt(env, me.id, 'c' + id, me.name || '', 60 * 60 * 3);
  if (!token) return json({ error: 'calls_off' }, 503);
  return json({ id, kind: rec.kind, token, url: env.LIVEKIT_URL || '', members: rec.members });
}

/// The owner closes the room. `seconds` is what he says the call lasted; the
/// minute book takes it from here.
async function callEnd(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.id) return json({ error: 'no_id' }, 403);
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const id = String(body.id || '');
  const rec = await callGet(env, id);
  if (!rec) return json({ error: 'no_call' }, 404);
  if (rec.owner !== me.id) return json({ error: 'not_owner' }, 403);
  const seconds = Math.max(0, Math.min(60 * 60 * 6, Math.floor(Number(body.seconds) || 0)));
  // The minutes were bought with a card, so the room spends them here: the
  // balance is what callNew reads next time, and it is the only copy.
  const spent = Math.ceil(seconds / 60);
  const left = await minSpend(env, me.id, spent);
  try {
    await env.PROFILES.delete('call:' + id);
  } catch (e) {}
  return json({ id, seconds, minutes: spent, left });
}

/// The open rooms this phone was put in, so a friend sees the call waiting for
/// him without anyone having to send him a link. Only rooms made in the last
/// three hours, and only ones he is a member of.
async function callMine(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.id) return json({ error: 'no_id' }, 403);
  const out = [];
  try {
    const list = await env.PROFILES.list({ prefix: 'call:', limit: 200 });
    for (const k of list.keys) {
      let rec = null;
      try {
        rec = await env.PROFILES.get(k.name, { type: 'json' });
      } catch (e) {
        continue;
      }
      if (!rec || !Array.isArray(rec.members)) continue;
      if (!rec.members.includes(me.id)) continue;
      if (Date.now() - (rec.at || 0) > 3 * 60 * 60 * 1000) continue;
      let ownerName = '';
      try {
        const o = await env.PROFILES.get('p:' + rec.owner, { type: 'json' });
        ownerName = (o && o.name) || '';
      } catch (e) {}
      const invites = rec.invites || {};
      const iAmInvited = invites[me.id] === 'pending';
      const iAmIn = rec.members.includes(me.id);
      const declined = Object.keys(invites)
        .filter((k) => invites[k] === 'declined')
        .map((k) => k);
      if (!iAmIn && !iAmInvited && rec.owner !== me.id) continue;
      out.push({
        id: String(k.name).slice('call:'.length),
        kind: rec.kind || 'voice',
        owner: rec.owner,
        ownerName,
        count: rec.members.length,
        mine: rec.owner === me.id,
        invited: iAmInvited,
        declined,
      });
    }
  } catch (e) {}
  return json({ calls: out });
}

/// The invited person answers: موافق puts him in the room, لا keeps him out and
/// tells the owner that he said no.
async function callAnswer(req, env) {
  const me = await caller(req, env);
  if (!me) return json({ error: 'bad token' }, 401);
  if (!me.id) return json({ error: 'no_id' }, 403);
  let body = {};
  try {
    body = await req.json();
  } catch (e) {}
  const id = String(body.id || '');
  const accept = body.accept === true;
  const rec = await callGet(env, id);
  if (!rec) return json({ error: 'no_call' }, 404);
  rec.invites = rec.invites || {};
  if (rec.invites[me.id] !== 'pending' && !rec.members.includes(me.id)) {
    return json({ error: 'not_invited' }, 403);
  }
  if (accept) {
    if (!rec.members.includes(me.id)) {
      if (rec.members.length >= CALL_MAX) return json({ error: 'full' }, 409);
      rec.members.push(me.id);
    }
    rec.invites[me.id] = 'accepted';
  } else {
    rec.invites[me.id] = 'declined';
  }
  await callPut(env, id, rec);
  return json({ id, accepted: accept, members: rec.members });
}

// خادم إشعارات «نبض الفلوجة» على Cloudflare Workers (مجاني)
//   /new      طلب دم جديد        ← إشعار لكل من ثبّت التطبيق (موضوع all)
//   /respond  متبرع في الطريق    ← إشعار لصاحب الطلب وحده
//   /done     تم توفير الدم       ← إشعار للجميع بأن الطلب لم يعد بحاجة
// السر المطلوب: FIREBASE_SERVICE_ACCOUNT (محتوى ملف مفتاح حساب الخدمة JSON كاملًا)
// المتغير PROJECT_ID في wrangler.toml

const MAX_AGE_MS = 5 * 60 * 1000;      // لا إشعار لحدث أقدم من خمس دقائق
const BROADCAST_GAP_MS = 10 * 60 * 1000; // طلب عام واحد لكل جهاز كل عشر دقائق
// سقف عام لكل الأجهزة معًا: الحساب المجهول يُنشأ بلا حد، فلا يكفي سقف الجهاز وحده لمنع إغراق المتبرعين بإشعارات وهمية.
// الطلب الزائد يبقى ظاهرًا في التطبيق، والذي يُمنع هو الإشعار العام فقط.
const GLOBAL_BROADCASTS_PER_HOUR = 20;

const HOSPITALS = { general: 'مستشفى الفلوجة العام', women: 'مستشفى النسائية والأطفال' };
const URGENCY = { now: 'فوري — حالة طارئة', hour: 'خلال ساعة', hours: 'خلال ساعات', day: 'خلال يوم', days: 'خلال أيام' };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

// ───────── أدوات التشفير ─────────
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlStr = (s) => b64url(new TextEncoder().encode(s));
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

let jwkCache = { keys: null, exp: 0 };
async function googleKeys() {
  if (jwkCache.keys && Date.now() < jwkCache.exp) return jwkCache.keys;
  const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  const data = await r.json();
  jwkCache = { keys: data.keys, exp: Date.now() + 3600 * 1000 };
  return data.keys;
}

async function verifyIdToken(token, project) {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error('bad token');
  const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
  const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
  const jwk = (await googleKeys()).find((k) => k.kid === header.kid);
  if (!jwk || header.alg !== 'RS256') throw new Error('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(s), new TextEncoder().encode(`${h}.${p}`));
  const now = Math.floor(Date.now() / 1000);
  if (!ok || payload.aud !== project || payload.iss !== `https://securetoken.google.com/${project}`
      || payload.exp < now || !payload.sub) throw new Error('invalid token');
  return payload.sub;
}

let accessCache = { token: null, exp: 0 };
async function accessToken(env) {
  if (accessCache.token && Date.now() < accessCache.exp) return accessCache.token;
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  };
  const unsigned = `${b64urlStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64urlStr(JSON.stringify(claims))}`;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${unsigned}.${b64url(sig)}`,
  });
  const data = await r.json();
  if (!data.access_token) throw new Error('token exchange failed');
  accessCache = { token: data.access_token, exp: Date.now() + (data.expires_in - 120) * 1000 };
  return data.access_token;
}

// ───────── Firestore REST ─────────
function plain(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(plain);
  if ('mapValue' in v) return fields(v.mapValue.fields || {});
  return null;
}
const fields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, plain(v)]));

function fs(env) {
  const base = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents`;
  return {
    async get(token, path) {
      const r = await fetch(`${base}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`firestore ${r.status}`);
      return fields((await r.json()).fields);
    },
    // يكتب حقولًا بسيطة (نص/طابع زمني) دون المساس ببقية الوثيقة
    async patch(token, path, values) {
      const f = {}; const mask = [];
      for (const [k, v] of Object.entries(values)) {
        mask.push(`updateMask.fieldPaths=${encodeURIComponent(k)}`);
        f[k] = v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
      }
      await fetch(`${base}/${path}?${mask.join('&')}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: f }),
      });
    },
  };
}

// ───────── الإرسال ─────────
function message(target, title, body, data) {
  return {
    message: {
      ...target,
      notification: { title, body },
      data,
      android: {
        priority: 'HIGH',
        notification: { channel_id: 'nabdh', icon: 'ic_stat_drop', color: '#D0142F', sound: 'default' },
      },
      apns: { payload: { aps: { sound: 'default' } } },
    },
  };
}

async function fcm(env, token, payload) {
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${env.PROJECT_ID}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return r;
}

// موضوع الإشعارات لكل قضاء — يطابق topicFor في src/data.js
function topicFor(gov, district) {
  let h = 0x811c9dc5;
  const str = `${gov}|${district}`;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `d${h.toString(16).padStart(8, '0')}`;
}
function placeOf(r) {
  if (r.hospital !== 'other') return { gov: 'الأنبار', district: 'الفلوجة' };
  return { gov: r.gov || '', district: r.district || r.city || '' };
}
// الإشعار العام يذهب إلى أهل قضاء المستشفى فقط
const toAll = (env, token, title, body, data, r) => {
  const p = placeOf(r);
  return fcm(env, token, message({ topic: p.gov && p.district ? topicFor(p.gov, p.district) : 'all' }, title, body, data));
};

async function toUser(env, token, db, userId, title, body, data) {
  const u = await db.get(token, `users/${userId}`);
  const tokens = (u?.tokens || []).slice(-5);
  let sent = 0;
  await Promise.all(tokens.map(async (t) => {
    const r = await fcm(env, token, message({ token: t }, title, body, data));
    if (r.ok) sent++;
  }));
  return sent;
}

const recent = (ts) => ts && Math.abs(Date.now() - (typeof ts === 'number' ? ts : Date.parse(ts))) < MAX_AGE_MS;

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    if (req.method !== 'POST') return json({ ok: true, service: 'nabdh-notify' });
    if (!env.FIREBASE_SERVICE_ACCOUNT || !env.PROJECT_ID) return json({ error: 'not configured' }, 503);

    try {
      const auth = req.headers.get('Authorization') || '';
      const uid = await verifyIdToken(auth.replace(/^Bearer\s+/i, ''), env.PROJECT_ID);
      const { requestId } = await req.json();
      if (!/^[A-Za-z0-9]{10,40}$/.test(requestId || '')) return json({ error: 'bad request id' }, 400);
      const token = await accessToken(env);
      const db = fs(env);
      const r = await db.get(token, `requests/${requestId}`);
      if (!r) return json({ error: 'no request' }, 404);
      const hosp = r.hospital === 'other'
        ? `${r.hospitalName || 'مستشفى'} (${[r.district || r.city, r.gov].filter(Boolean).join('، ')})`
        : (HOSPITALS[r.hospital] || 'مستشفى في الفلوجة');
      const data = { requestId, type: r.type || '' };

      if (url.pathname === '/new') {
        if (r.ownerUid !== uid || r.status !== 'open' || !recent(r.createdAt) || r.notifiedAt) return json({ error: 'rejected' }, 403);
        const lim = await db.get(token, `limits/${uid}`);
        if (lim?.lastBroadcast && Date.now() - Date.parse(lim.lastBroadcast) < BROADCAST_GAP_MS) return json({ error: 'too soon' }, 429);
        const hour = new Date().toISOString().slice(0, 13);
        const g = await db.get(token, 'limits/_global');
        const used = g?.hour === hour ? Number(g.count) || 0 : 0;
        if (used >= GLOBAL_BROADCASTS_PER_HOUR) return json({ error: 'busy' }, 429);
        await db.patch(token, 'limits/_global', { hour, count: used + 1 });
        await db.patch(token, `limits/${uid}`, { lastBroadcast: new Date() });
        await db.patch(token, `requests/${requestId}`, { notifiedAt: new Date() });
        const units = r.units > 1 ? ` · مطلوب ${r.units} متبرعين` : '';
        const res = await toAll(env, token, `🩸 مطلوب دم ${r.type} — ${URGENCY[r.urgency] || ''}`,
          `${hosp}${units}. اضغط إن كنت تستطيع التبرع.`, { ...data, kind: 'new' }, r);
        return json({ ok: res.ok });
      }

      if (url.pathname === '/respond') {
        const entry = r.responders?.[uid];
        if (r.status !== 'open' || !entry || !recent(entry.at)) return json({ error: 'rejected' }, 403);
        // الاسم والرقم محفوظان في المكان المحمي requests/{id}/private/{uid}
        const priv = (await db.get(token, `requests/${requestId}/private/${uid}`)) || {};
        const me = { ...entry, name: priv.name || entry.name || 'متبرع', phone: priv.phone || entry.phone || '' };
        const lim = await db.get(token, `limits/${uid}`);
        if (lim?.lastRespond && Date.now() - Date.parse(lim.lastRespond) < 30 * 1000) return json({ error: 'too soon' }, 429);
        await db.patch(token, `limits/${uid}`, { lastRespond: new Date() });
        const count = Object.keys(r.responders || {}).length;
        const units = r.units || 1;
        let sent = await toUser(env, token, db, r.ownerUid, '🚑 الدم في الطريق إليكم',
          `${me.name} (${me.type}) قادم للتبرع في ${hosp}.${me.phone ? ` رقمه: ${me.phone}` : ''}`, { ...data, kind: 'respond' });
        if (count === units) {
          sent += await toUser(env, token, db, r.ownerUid, '✅ اكتمل عدد المتبرعين',
            `استجاب ${count} من ${units}. حين يصلكم الدم اضغط «تم توفير الدم» ليعرف الجميع.`, { ...data, kind: 'full' });
        }
        return json({ ok: true, sent });
      }

      if (url.pathname === '/done') {
        if (r.ownerUid !== uid || !['done', 'cancelled'].includes(r.status) || !recent(r.doneAt) || r.doneNotifiedAt) return json({ error: 'rejected' }, 403);
        await db.patch(token, `requests/${requestId}`, { doneNotifiedAt: new Date() });
        if (r.status === 'done') {
          await toAll(env, token, `💚 تم توفير دم ${r.type}`, `طلب ${hosp} لم يعد بحاجة إلى متبرعين. جزاكم الله خيرًا.`, { ...data, kind: 'done' }, r);
        }
        // إبلاغ المتبرعين الذين كانوا في الطريق
        const ids = Object.keys(r.responders || {}).slice(0, 15);
        await Promise.all(ids.map((id) => toUser(env, token, db, id,
          r.status === 'done' ? '💚 شكرًا لك، تم توفير الدم' : 'أُلغي طلب الدم',
          r.status === 'done' ? `أهل المريض في ${hosp} أبلغوا بتوفير الدم. لا حاجة للحضور إن لم تصل بعد.` : `ألغى صاحب الطلب طلب ${r.type} في ${hosp}.`,
          { ...data, kind: 'closed' })));
        return json({ ok: true });
      }

      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: String(e.message || e) }, 401);
    }
  },
};

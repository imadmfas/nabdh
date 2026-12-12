// نبض الفلوجة — تبرع بالدم وطلبه لمستشفيات الفلوجة
import { Capacitor } from '@capacitor/core';
import { FirebaseMessaging } from '@capacitor-firebase/messaging';
import { initializeApp } from 'firebase/app';
import {
  getAuth, initializeAuth, indexedDBLocalPersistence, signInAnonymously, onAuthStateChanged, connectAuthEmulator,
  GoogleAuthProvider, signInWithPopup, signOut,
} from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentSingleTabManager, memoryLocalCache,
  doc, collection, setDoc, updateDoc, deleteDoc, onSnapshot, query, orderBy, limit, where,
  serverTimestamp, arrayUnion, deleteField, getCountFromServer, connectFirestoreEmulator, getDocs, getDoc, writeBatch,
} from 'firebase/firestore';
import { firebaseConfig, isConfigured, notifyUrl, adminEmail } from './firebase-config.js';
import {
  TYPES, canGive, donorsFor, HOSPITALS, hospitalOf, GOVS, URGENCY, urgencyById, MAX_UNITS, EXPIRE_MS,
  cleanPhone, validPhone, intlPhone,
} from './data.js';

const native = Capacitor.isNativePlatform();
const $app = document.getElementById('app');

// ───────────────────────── أدوات عامة ─────────────────────────
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bt = (t) => `<span class="bt" dir="ltr">${esc(t)}</span>`;
const timeFmt = new Intl.DateTimeFormat('ar-IQ', { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long' });
const num = (n) => new Intl.NumberFormat('ar-IQ').format(n);

function toDate(ts) {
  if (!ts) return new Date();
  if (ts.toDate) return ts.toDate();
  return new Date(ts);
}
function ago(ts) {
  const d = toDate(ts);
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (m < 1) return 'الآن';
  if (m < 60) return m === 1 ? 'قبل دقيقة' : m === 2 ? 'قبل دقيقتين' : m <= 10 ? `قبل ${num(m)} دقائق` : `قبل ${num(m)} دقيقة`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? 'قبل ساعة' : h === 2 ? 'قبل ساعتين' : h <= 10 ? `قبل ${num(h)} ساعات` : `قبل ${num(h)} ساعة`;
  return `${dayFmt.format(d)}، ${timeFmt.format(d)}`;
}

function toast(text, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, 3400);
}

// ───── التنقل: زر الرجوع في المتصفح والهاتف ─────
const sheetStack = [];
let skipPop = 0;
function pushNav(state) { try { history.pushState(state, ''); } catch (e) { /* لا شيء */ } }
function go(tab, donorType = null) {
  if (S.tab === tab && S.donorType === donorType) return;
  S.tab = tab; S.donorType = donorType;
  if (tab === 'donors' || tab === 'home') loadCounts();
  if (tab !== 'home' || donorType) pushNav({ tab, donorType });
  render(); window.scrollTo(0, 0);
}
window.addEventListener('popstate', (e) => {
  if (skipPop) { skipPop--; return; }
  const top = sheetStack[sheetStack.length - 1];
  if (top) { top.close(true); return; }
  const st = e.state || {};
  S.tab = st.tab || 'home'; S.donorType = st.donorType || null;
  if (S.donorType) openDonorType(S.donorType, false); else render();
});

function sheet(html, onMount, onClose) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="sheet" role="dialog"><div class="grip"></div><button class="x" data-close aria-label="إغلاق">✕</button>${html}</div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  let closed = false;
  pushNav({ sheet: true });
  const entry = { close: null };
  sheetStack.push(entry);
  const close = (fromBack = false) => {
    if (closed) return; closed = true;
    sheetStack.splice(sheetStack.indexOf(entry), 1);
    if (!fromBack) { skipPop++; history.back(); }
    wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 250); onClose?.();
  };
  entry.close = close;
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  onMount?.(wrap.querySelector('.sheet'), () => close());
  return close;
}

function ask(title, text, okLabel = 'نعم', danger = false) {
  return new Promise((resolve) => {
    let ok = false;
    sheet(`
      <h3>${esc(title)}</h3>
      <p class="muted">${esc(text)}</p>
      <div class="row gap">
        <button class="btn ${danger ? 'danger' : 'primary'} grow" data-ok>${esc(okLabel)}</button>
        <button class="btn ghost grow" data-close>رجوع</button>
      </div>`, (el, close) => {
      el.querySelector('[data-ok]').onclick = () => { ok = true; close(); };
    }, () => resolve(ok));
  });
}

// جسر الفلوجة الحديدي (رسم خطي بسيط) ونبض القلب
function bridgeSvg(cls = 'bridge') {
  // ثلاثة أقواس حديدية فوق الفرات، بقوائم عمودية
  const spans = 3; const w = 420; const sw = w / spans; let p = '';
  for (let i = 0; i < spans; i++) {
    const x0 = i * sw + 6; const x1 = x0 + sw - 12;
    p += `M${x0} 58 Q${(x0 + x1) / 2} 4 ${x1} 58 `;
    for (let k = 1; k < 8; k++) {
      const t = k / 8; const x = x0 + (x1 - x0) * t;
      const y = 58 - 2 * (58 - 4) * t * (1 - t) * 1.0;
      p += `M${x.toFixed(1)} 58 V${y.toFixed(1)} `;
    }
  }
  return `<svg class="${cls}" viewBox="0 0 420 70" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
    <path d="${p}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M0 58 H420" stroke="currentColor" stroke-width="3"/>
    <path d="M0 66 Q15 63 30 66 T60 66 T90 66 T120 66 T150 66 T180 66 T210 66 T240 66 T270 66 T300 66 T330 66 T360 66 T390 66 T420 66" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".7"/>
  </svg>`;
}
const pulseSvg = `<svg class="pulse-line" viewBox="0 0 300 40" aria-hidden="true"><path d="M0 22 H90 L102 22 L110 6 L120 36 L130 12 L138 22 H170 L178 16 L186 22 H300" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const dropSvg = (cls = 'drop') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2C12 2.2 4.5 10.4 4.5 15.1A7.5 7.5 0 0 0 19.5 15.1C19.5 10.4 12 2.2 12 2.2Z" fill="currentColor"/><path d="M8.6 15.4a3.4 3.4 0 0 0 3.4 3.4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".75"/></svg>`;

// ───────────────────────── الإعداد ─────────────────────────
if (!isConfigured) {
  $app.innerHTML = `
    <div class="center-screen">${dropSvg('drop xl')}
      <h1>نبض الفلوجة</h1>
      <p class="muted">لم تُضبط إعدادات Firebase بعد. ضع إعدادات المشروع في الملف <b>src/firebase-config.js</b> ثم أعد البناء.</p>
    </div>`;
  throw new Error('Firebase config missing');
}

const fbApp = initializeApp(firebaseConfig);
const auth = native ? initializeAuth(fbApp, { persistence: indexedDBLocalPersistence }) : getAuth(fbApp);
const isDemo = firebaseConfig.projectId.startsWith('demo-');
const db = initializeFirestore(fbApp, {
  localCache: isDemo ? memoryLocalCache() : persistentLocalCache({ tabManager: persistentSingleTabManager() }),
});
if (isDemo) {
  connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, 'localhost', 8080);
}

// ───────────────────────── الحالة ─────────────────────────
const S = {
  user: null,
  donor: null,         // donors/{uid}
  requests: [],        // آخر الطلبات
  counts: {},          // عدد المتبرعين لكل فصيلة
  users: null,         // عدد المستخدمين: { all, app, web }
  tab: 'home',
  filter: 'all',
  gov: null,          // تصفية الطلبات حسب المحافظة
  donorType: null,     // الفصيلة المفتوحة في تبويب المتبرعين
  donorList: [],
  contacts: {},        // أرقام مسموح لهذا المستخدم برؤيتها: requests/{id}/private/{pid}
  focus: null,         // طلب يُبرز بعد النقر على إشعار
  start: Date.now(),
  pushToken: null,
  ready: false,
};
const uid = () => S.user?.uid;
// المشرف: من دخل بحساب جوجل المعتمد في firebase-config.js (والقواعد تتحقق من ذلك على الخادم)
const isAdmin = () => !!S.user?.email && S.user.email === adminEmail && S.user.emailVerified;
const isOpen = (r) => r.status === 'open' && Date.now() - toDate(r.createdAt).getTime() < EXPIRE_MS;
const openRequests = () => S.requests.filter(isOpen)
  .sort((a, b) => urgencyById(a.urgency).rank - urgencyById(b.urgency).rank || toDate(b.createdAt) - toDate(a.createdAt));
const myRequests = () => S.requests.filter((r) => r.ownerUid === uid() && (isOpen(r) || Date.now() - toDate(r.createdAt).getTime() < EXPIRE_MS));
const respCount = (r) => Object.keys(r.responders || {}).length;
const iResponded = (r) => !!r.responders?.[uid()];

// ───────────────────────── الدخول (تلقائي دون حساب) ─────────────────────────
onAuthStateChanged(auth, (user) => {
  // عند تبدّل الحساب (دخول المشرف أو خروجه) نعيد تحميل التطبيق ليرتبط كل شيء بالحساب الجديد
  if (started && user && S.user && user.uid !== S.user.uid) { location.reload(); return; }
  S.user = user;
  if (!user) {
    renderSplash();
    signInAnonymously(auth).catch((e) => {
      console.error(e);
      $app.innerHTML = `<div class="center-screen">${dropSvg('drop xl')}<h2>تعذّر الاتصال</h2><p class="muted">تأكّد من الإنترنت ثم أعد فتح التطبيق.</p><button class="btn primary" onclick="location.reload()">إعادة المحاولة</button></div>`;
    });
    return;
  }
  start();
});

let started = false;
function start() {
  if (started) return; started = true;
  renderSplash();
  onSnapshot(doc(db, 'donors', uid()), (s) => {
    S.donor = s.exists() ? s.data() : null;
    if (S.donor) mirrorDonor(S.donor);
    render();
  }, () => {});
  onSnapshot(query(collection(db, 'requests'), orderBy('createdAt', 'desc'), limit(80)), (s) => {
    s.docChanges().forEach((ch) => {
      const r = { id: ch.doc.id, ...ch.doc.data({ serverTimestamps: 'estimate' }) };
      if (ch.doc.metadata.hasPendingWrites || !S.ready) return;
      if (ch.type === 'added' && r.ownerUid !== uid() && toDate(r.createdAt).getTime() > S.start) {
        toast(`🩸 مطلوب دم ${r.type} — ${hospitalOf(r).short}`, 'err');
      }
      if (ch.type === 'modified') {
        const old = S.requests.find((x) => x.id === r.id);
        if (old && r.ownerUid === uid() && respCount(r) > respCount(old)) toast('🚑 متبرع في الطريق إليك', 'ok');
        if (old && old.status === 'open' && r.status === 'done' && r.ownerUid !== uid()) toast(`💚 تم توفير دم ${r.type}، شكرًا لكم`, 'ok');
      }
    });
    S.requests = s.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
    S.ready = true;
    migrateMine();
    loadContacts();
    render();
  }, (e) => { console.error(e); S.ready = true; render(); });
  registerPresence();
  loadCounts();
  setInterval(loadCounts, 3 * 60 * 1000);
  setupPush();
}

// يُسجَّل كل جهاز مرة واحدة لحساب عدد المستخدمين (المنصة فقط، بلا أي بيانات شخصية)
async function registerPresence() {
  const key = `seen:${uid()}`;
  try { if (localStorage.getItem(key)) return; } catch (e) { /* لا شيء */ }
  try {
    await setDoc(doc(db, 'presence', uid()), { platform: native ? 'android' : 'web', at: serverTimestamp() });
  } catch (e) { /* مسجّل من قبل */ }
  try { localStorage.setItem(key, '1'); } catch (e) { /* لا شيء */ }
  loadUsers();
}

async function loadUsers() {
  try {
    const col = collection(db, 'presence');
    const [all, app] = await Promise.all([
      getCountFromServer(col),
      getCountFromServer(query(col, where('platform', '==', 'android'))),
    ]);
    const a = all.data().count; const n = app.data().count;
    S.users = { all: a, app: n, web: a - n };
    render();
  } catch (e) { console.warn('users', e); }
}

async function loadCounts() {
  loadUsers();
  try {
    const res = await Promise.all(TYPES.map((t) => getCountFromServer(query(collection(db, 'donorsPublic'), where('type', '==', t), where('available', '==', true)))));
    TYPES.forEach((t, i) => { S.counts[t] = res[i].data().count; });
    render();
  } catch (e) { console.warn('counts', e); }
}

// ───────────────────────── الإشعارات ─────────────────────────
async function ping(path, body) {
  if (!notifyUrl || !S.user) return;
  try {
    const idToken = await S.user.getIdToken();
    await fetch(`${notifyUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) { console.warn('notify', e); }
}

async function saveToken(t) {
  S.pushToken = t;
  try { await setDoc(doc(db, 'users', uid()), { tokens: arrayUnion(t), updatedAt: serverTimestamp() }, { merge: true }); } catch (e) { console.warn(e); }
}

async function setupPush() {
  if (!native) return;
  try {
    let perm = await FirebaseMessaging.checkPermissions();
    if (perm.receive !== 'granted') perm = await FirebaseMessaging.requestPermissions();
    if (perm.receive !== 'granted') return;
    try {
      await FirebaseMessaging.createChannel({ id: 'nabdh', name: 'طلبات الدم', description: 'طلبات التبرع بالدم في الفلوجة', importance: 5, vibration: true });
    } catch (e) { /* القناة موجودة */ }
    const { token } = await FirebaseMessaging.getToken();
    await saveToken(token);
    await FirebaseMessaging.subscribeToTopic({ topic: 'all' });
    FirebaseMessaging.addListener('tokenReceived', ({ token: t }) => saveToken(t));
    FirebaseMessaging.addListener('notificationActionPerformed', (ev) => {
      const id = ev?.notification?.data?.requestId;
      S.focus = id || null; go('requests'); render();
    });
  } catch (e) { console.error('push', e); }
}

// ───────────────────────── العمليات ─────────────────────────
async function saveDonor({ type, name, phone }) {
  const b = writeBatch(db);
  b.set(doc(db, 'donors', uid()), { type, name, phone, available: true, consent: true, updatedAt: serverTimestamp() });
  b.set(doc(db, 'donorsPublic', uid()), { type, available: true, updatedAt: serverTimestamp() });
  await b.commit();
  loadCounts();
}

async function setAvailable(v) {
  const b = writeBatch(db);
  b.update(doc(db, 'donors', uid()), { available: v, updatedAt: serverTimestamp() });
  b.set(doc(db, 'donorsPublic', uid()), { type: S.donor.type, available: v, updatedAt: serverTimestamp() });
  await b.commit();
  loadCounts();
}

// الوجه العام للمتبرع (الفصيلة والإتاحة فقط) يُنسخ مرة لكل جهاز، لمن سجّل قبل هذا التحديث
async function mirrorDonor(d) {
  const key = `mirror:${uid()}:${d.type}:${d.available}`;
  try { if (localStorage.getItem(key)) return; } catch (e) { /* لا شيء */ }
  try {
    await setDoc(doc(db, 'donorsPublic', uid()), { type: d.type, available: d.available, updatedAt: serverTimestamp() });
    try { localStorage.setItem(key, '1'); } catch (e) { /* لا شيء */ }
  } catch (e) { console.warn('mirror', e); }
}

// الطلبات القديمة كانت تحمل رقم ولي الأمر ظاهرًا للجميع: ننقله إلى المكان المحمي
async function migrateMine() {
  for (const r of S.requests) {
    if (r.ownerUid !== uid() || !r.phone) continue;
    try {
      const b = writeBatch(db);
      b.set(doc(db, 'requests', r.id, 'private', 'owner'), { phone: r.phone });
      b.update(doc(db, 'requests', r.id), { phone: deleteField() });
      await b.commit();
    } catch (e) { console.warn('migrate', e); }
  }
}

// يجلب الأرقام التي يحق لهذا المستخدم رؤيتها فقط
async function loadContacts() {
  const want = [];
  for (const r of S.requests) {
    if (!isOpen(r)) continue;
    if (r.ownerUid === uid()) Object.keys(r.responders || {}).forEach((id) => want.push([r.id, id]));
    else if (iResponded(r)) want.push([r.id, 'owner']);
  }
  const todo = want.filter(([rid, pid]) => !S.contacts[`${rid}/${pid}`]);
  if (!todo.length) return;
  await Promise.all(todo.map(async ([rid, pid]) => {
    try {
      const s = await getDoc(doc(db, 'requests', rid, 'private', pid));
      if (s.exists()) S.contacts[`${rid}/${pid}`] = s.data();
    } catch (e) { /* لا صلاحية بعد */ }
  }));
  render();
}
const contact = (rid, pid) => S.contacts[`${rid}/${pid}`] || null;

async function removeDonor() {
  if (!(await ask('حذف بطاقة المتبرع', 'سيُحذف اسمك ورقمك من قائمة المتبرعين نهائيًّا.', 'حذف', true))) return;
  const b = writeBatch(db);
  b.delete(doc(db, 'donors', uid()));
  b.delete(doc(db, 'donorsPublic', uid()));
  await b.commit();
  loadCounts();
  toast('حُذفت بطاقتك من قائمة المتبرعين');
}

async function createRequest({ phone, ...data }) {
  const ref = doc(collection(db, 'requests'));
  const b = writeBatch(db);
  b.set(ref, { ...data, ownerUid: uid(), status: 'open', responders: {}, createdAt: serverTimestamp() });
  b.set(doc(db, 'requests', ref.id, 'private', 'owner'), { phone });
  await b.commit();
  ping('/new', { requestId: ref.id });
  return ref.id;
}

async function respond(r, { name, phone, type }) {
  const b = writeBatch(db);
  b.update(doc(db, 'requests', r.id), { [`responders.${uid()}`]: { type, at: Date.now() } });
  b.set(doc(db, 'requests', r.id, 'private', uid()), { name, phone });
  await b.commit();
  ping('/respond', { requestId: r.id });
  try {
    const s = await getDoc(doc(db, 'requests', r.id, 'private', 'owner'));
    if (s.exists()) { S.contacts[`${r.id}/owner`] = s.data(); render(); }
  } catch (e) { console.warn(e); }
}

async function withdraw(r) {
  if (!(await ask('إلغاء استجابتك', 'سيُبلّغ صاحب الطلب بأنك لن تأتي. هل تريد الإلغاء؟', 'نعم، ألغِ', true))) return;
  await updateDoc(doc(db, 'requests', r.id), { [`responders.${uid()}`]: deleteField() });
  try { await deleteDoc(doc(db, 'requests', r.id, 'private', uid())); } catch (e) { /* لا شيء */ }
  delete S.contacts[`${r.id}/owner`];
}

// ───── أدوات المشرف ─────
async function adminLogin() {
  if (native) { toast('دخول المشرف من نسخة الويب فقط', 'err'); return; }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ login_hint: adminEmail, prompt: 'select_account' });
  try {
    const res = await signInWithPopup(auth, provider);
    if (res.user.email !== adminEmail) { toast('هذا الحساب ليس حساب المشرف', 'err'); await signOut(auth); location.reload(); }
  } catch (e) { console.error(e); toast('تعذّر الدخول بحساب جوجل', 'err'); }
}

async function adminLogout() {
  await signOut(auth);
  location.reload();
}

async function adminDelete(r) {
  const h = hospitalOf(r);
  if (!(await ask('حذف الطلب نهائيًّا', `طلب ${r.type} في ${h.name} (${h.place}). سيختفي من التطبيق عند الجميع.`, '🗑 حذف', true))) return;
  try { await deleteRequestFully(r.id); toast('حُذف الطلب'); } catch (e) { console.error(e); toast('تعذّر الحذف', 'err'); }
}

async function deleteRequestFully(id) {
  const priv = await getDocs(collection(db, 'requests', id, 'private'));
  const b = writeBatch(db);
  priv.docs.forEach((d) => b.delete(d.ref));
  b.delete(doc(db, 'requests', id));
  await b.commit();
}

// المشرف: ينسخ الوجه العام (الفصيلة والإتاحة) لكل متبرع سجّل قبل التحديث، ليصحّ العدّاد
async function adminSyncDonors() {
  try {
    const s = await getDocs(collection(db, 'donors'));
    let n = 0;
    for (let i = 0; i < s.docs.length; i += 400) {
      const b = writeBatch(db);
      s.docs.slice(i, i + 400).forEach((d) => {
        const x = d.data();
        b.set(doc(db, 'donorsPublic', d.id), { type: x.type, available: !!x.available, updatedAt: serverTimestamp() });
        n++;
      });
      await b.commit();
    }
    loadCounts();
    toast(`حُدِّث عدّاد ${num(n)} متبرعًا`, 'ok');
  } catch (e) { console.error(e); toast('تعذّرت المزامنة', 'err'); }
}

async function adminCleanup() {
  const old = S.requests.filter((r) => !isOpen(r));
  if (!old.length) { toast('لا توجد طلبات منتهية'); return; }
  if (!(await ask('تنظيف الطلبات المنتهية', `سيُحذف ${num(old.length)} طلبًا: ما تم توفيره، وما أُلغي، وما مضى عليه أكثر من ثلاثة أيام.`, '🧹 حذف الكل', true))) return;
  let n = 0;
  for (const r of old) { try { await deleteRequestFully(r.id); n++; } catch (e) { console.warn(e); } }
  toast(`حُذف ${num(n)} طلبًا`, 'ok');
}

async function closeRequest(r, status) {
  const done = status === 'done';
  const ok = await ask(done ? 'تم توفير الدم؟' : 'إلغاء الطلب',
    done ? 'سيصل إشعار لكل مستخدمي التطبيق بأن الطلب لم يعد بحاجة إلى متبرعين.' : 'سيُخفى الطلب من القائمة، ويُبلّغ المتبرعون الذين استجابوا.',
    done ? '✅ نعم، تم توفيره' : 'إلغاء الطلب', !done);
  if (!ok) return;
  await updateDoc(doc(db, 'requests', r.id), { status, doneAt: serverTimestamp() });
  ping('/done', { requestId: r.id });
  toast(done ? 'الحمد لله على السلامة 💚' : 'أُلغي الطلب', 'ok');
}

// ───────────────────────── الرسم ─────────────────────────
function renderSplash() {
  $app.innerHTML = `<div class="center-screen splash">${dropSvg('drop xl beat')}<h1>نبض الفلوجة</h1><p class="muted">قطرة منك… حياة لغيرك</p></div>`;
}

const TABS = [
  { id: 'home', name: 'الرئيسية', icon: '<path d="M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>' },
  { id: 'requests', name: 'الطلبات', icon: '<path d="M12 2.5S5 10 5 14.5a7 7 0 0 0 14 0C19 10 12 2.5 12 2.5Z"/>' },
  { id: 'donors', name: 'المتبرعون', icon: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17.5" cy="9" r="2.7"/><path d="M16 14.2c3.2-.4 5.5 1.7 5.5 5"/>' },
  { id: 'me', name: 'بطاقتي', icon: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="11" r="2.3"/><path d="M5.8 16.5c.6-1.6 1.8-2.4 3.2-2.4s2.6.8 3.2 2.4M14.5 10h4M14.5 13.5h3"/>' },
];

function render() {
  if (!S.user) return;
  const open = openRequests();
  const mine = myRequests().filter(isOpen);
  const scroll = document.querySelector('.content')?.scrollTop || 0;
  const sameTab = document.querySelector(".content")?.dataset.view === S.tab;
  let body = '';
  if (S.tab === 'home') body = homeView(open, mine);
  else if (S.tab === 'requests') body = requestsView(open);
  else if (S.tab === 'donors') body = donorsView();
  else body = meView();

  $app.innerHTML = `
    <main class="content" data-view="${S.tab}">${body}</main>
    <nav class="tabbar">
      ${TABS.map((t) => `<button class="tab ${S.tab === t.id ? 'on' : ''}" data-tab="${t.id}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${t.icon}</svg>
        <span>${t.name}</span>${t.id === 'requests' && open.length ? `<i class="badge">${num(open.length)}</i>` : ''}</button>`).join('')}
    </nav>`;
  const c = document.querySelector('.content');
  if (sameTab) c.scrollTop = scroll;
  bind();
  if (S.focus) {
    const el = document.querySelector(`[data-req="${S.focus}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); S.focus = null; }
  }
}

function usersChip() {
  if (!S.users) return '';
  const u = S.users;
  return `<div class="users-chip" title="عدد المستخدمين">
    <span>👥 <b>${num(u.all)}</b> مستخدم</span><i></i>
    <span>📱 <b>${num(u.app)}</b> تطبيق</span><i></i>
    <span>🌐 <b>${num(u.web)}</b> ويب</span></div>`;
}

function header(title, sub = '', back = 'home') {
  const btn = back === 'types'
    ? '<button class="nav-btn" data-back aria-label="رجوع">→</button>'
    : '<button class="nav-btn" data-tab="home" aria-label="الرئيسية"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg></button>';
  return `<header class="top small-top">${usersChip() ? `<div class="top-in">${usersChip()}</div>` : ''}<div class="top-in row gap">${btn}<div class="grow"><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div></div>${bridgeSvg()}</header>`;
}

function homeView(open, mine) {
  const donors = Object.values(S.counts).reduce((a, b) => a + b, 0);
  const urgent = open.filter((r) => r.ownerUid !== uid()).slice(0, 3);
  return `
    <header class="top hero">
      <div class="top-in">
        ${usersChip()}
        <div class="brand">${dropSvg('drop beat')}<div><h1>نبض الفلوجة</h1><p>قطرة منك… حياة لغيرك</p></div></div>
        ${pulseSvg}
        <div class="stats">
          <div><b>${num(open.length)}</b><span>طلب مفتوح</span></div>
          <div><b>${num(donors)}</b><span>متبرع متاح</span></div>
          <div><b>${num(new Set(S.requests.filter(isOpen).map((r) => hospitalOf(r).gov)).size)}</b><span>محافظة تطلب</span></div>
        </div>
      </div>
      ${bridgeSvg()}
    </header>
    <section class="pad">
      <div class="actions">
        <button class="big give" data-go="give">
          <span class="ic">${dropSvg()}</span>
          <b>أتبرّع بالدم</b><small>${S.donor ? `أنت مسجّل ${bt(S.donor.type)}` : 'سجّل فصيلتك مرة واحدة'}</small>
        </button>
        <button class="big need" data-go="need">
          <span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span>
          <b>أطلب دمًا</b><small>يصل الطلب للجميع فورًا</small>
        </button>
      </div>
      ${mine.map((r) => myRequestCard(r)).join('')}
      <div class="sec-h"><h3>طلبات تنتظر متبرعًا</h3>${open.length ? '<button class="link" data-tab="requests">الكل ←</button>' : ''}</div>
      ${!S.ready ? skeleton() : urgent.length ? urgent.map((r) => requestCard(r)).join('') : emptyState('لا توجد طلبات مفتوحة الآن', 'الحمد لله. حين يُطلب دم يصلك إشعار فورًا.')}
    </section>`;
}

function skeleton() { return '<div class="card sk"></div><div class="card sk"></div>'; }
function emptyState(t, s) {
  return `<div class="empty">${dropSvg('drop soft')}<b>${t}</b><p class="muted small">${s}</p></div>`;
}

function requestsView(open) {
  const types = ['all', 'mine', ...TYPES];
  let list = open;
  const govsOpen = [...new Set(open.map((r) => hospitalOf(r).gov))];
  if (S.gov) list = list.filter((r) => hospitalOf(r).gov === S.gov);
  if (S.filter === 'mine' && S.donor) list = open.filter((r) => canGive(S.donor.type, r.type));
  else if (TYPES.includes(S.filter)) list = open.filter((r) => r.type === S.filter);
  const closed = S.requests.filter((r) => !isOpen(r)).slice(0, isAdmin() ? 80 : 10);
  return `
    ${header('طلبات الدم', 'مرتّبة حسب الخطورة')}
    <section class="pad">
      <div class="chips scroll">
        ${types.map((t) => {
          if (t === 'mine' && !S.donor) return '';
          const label = t === 'all' ? 'الكل' : t === 'mine' ? `تناسب فصيلتي ${bt(S.donor.type)}` : bt(t);
          return `<button class="chip ${S.filter === t ? 'on' : ''}" data-filter="${t}">${label}</button>`;
        }).join('')}
      </div>
      ${govsOpen.length > 1 || S.gov ? `<select class="input gov-filter" id="gov-filter"><option value="">📍 كل المحافظات</option>${GOVS.map((g) => `<option ${S.gov === g ? 'selected' : ''}>${g}</option>`).join('')}</select>` : ''}
      ${!S.ready ? skeleton() : list.length ? list.map((r) => requestCard(r, true)).join('') : emptyState('لا توجد طلبات هنا', 'جرّب فصيلة أخرى أو عُد لاحقًا.')}
      ${closed.length ? `<div class="sec-h"><h3>طلبات انتهت</h3>${isAdmin() ? '<button class="link danger" data-admin-clean>🧹 حذف المنتهية كلها</button>' : ''}</div>${closed.map((r) => closedRow(r)).join('')}` : ''}
    </section>`;
}

function closedRow(r) {
  const h = hospitalOf(r);
  const label = r.status === 'done' ? '✅ تم توفير الدم' : r.status === 'cancelled' ? 'أُلغي' : 'انتهت مدته';
  return `<div class="closed">${bt(r.type)}<span class="grow">${esc(h.short)} · ${esc(h.gov)} · ${ago(r.createdAt)}</span><span class="muted small">${label}</span>${isAdmin() ? `<button class="admin-x" data-admin-del="${r.id}" aria-label="حذف">🗑</button>` : ''}</div>`;
}

function requestCard(r, full = false) {
  const h = hospitalOf(r);
  const u = urgencyById(r.urgency);
  const n = respCount(r);
  const units = r.units || 1;
  const mineR = r.ownerUid === uid();
  const fits = S.donor && canGive(S.donor.type, r.type);
  const reached = n >= units;
  return `
    <article class="card req ${u.color}" data-req="${r.id}">
      <div class="req-top">
        <div class="type-badge">${bt(r.type)}</div>
        <div class="grow">
          <div class="urg"><i></i>${esc(u.name)}</div>
          <b class="h">${h.icon} ${esc(h.name)}</b>
          <div class="place small">📍 ${esc(h.place)}</div>
          <div class="muted small">${ago(r.createdAt)}${r.note ? ` · ${esc(r.note)}` : ''}</div>
        </div>
      </div>
      <div class="meter"><span style="width:${Math.min(100, (n / units) * 100)}%"></span></div>
      <div class="row between small meter-t"><span>${reached ? '✔ اكتمل العدد المطلوب' : `${num(n)} من ${num(units)} متبرع في الطريق`}</span>
        ${fits ? '<span class="fit">✔ فصيلتك تناسبه</span>' : full ? `<span class="muted">يناسبه: ${donorsFor(r.type).map(bt).join(' ')}</span>` : ''}</div>
      ${mineR ? '<div class="note-mine">هذا طلبك — تابعه من الرئيسية</div>' : `
      <div class="row gap btns">
        ${iResponded(r)
          ? `<button class="btn ok grow" data-withdraw="${r.id}">✔ أنت في الطريق · إلغاء</button>`
          : `<button class="btn primary grow" data-respond="${r.id}">${dropSvg('drop sm')} أنا في الطريق</button>`}
        ${(() => { const c = iResponded(r) && contact(r.id, 'owner'); return c ? `
        <a class="btn icon" href="tel:${esc(c.phone)}" aria-label="اتصال">📞</a>
        <a class="btn icon wa" href="https://wa.me/${intlPhone(c.phone)}" target="_blank" rel="noopener" aria-label="واتساب">💬</a>` : ''; })()}
      </div>
      ${iResponded(r) ? '' : '<p class="tiny muted">يظهر رقم ولي أمر المريض بعد ضغطك «أنا في الطريق».</p>'}`}
      ${isAdmin() ? `<button class="admin-del" data-admin-del="${r.id}">🗑 حذف الطلب (مشرف)</button>` : ''}
    </article>`;
}

function myRequestCard(r) {
  const h = hospitalOf(r);
  const u = urgencyById(r.urgency);
  const resp = Object.entries(r.responders || {}).sort((a, b) => a[1].at - b[1].at);
  const units = r.units || 1;
  return `
    <article class="card mine ${u.color}" data-req="${r.id}">
      <div class="row between"><span class="tag">طلبك</span><span class="muted small">${ago(r.createdAt)}</span></div>
      <div class="req-top">
        <div class="type-badge">${bt(r.type)}</div>
        <div class="grow"><div class="urg"><i></i>${esc(u.name)}</div><b class="h">${h.icon} ${esc(h.name)}</b><div class="place small">📍 ${esc(h.place)}</div></div>
      </div>
      <div class="meter"><span style="width:${Math.min(100, (resp.length / units) * 100)}%"></span></div>
      <p class="small meter-t">${resp.length ? `🚑 ${num(resp.length)} من ${num(units)} متبرع في الطريق` : '⏳ أُرسل الطلب للجميع، بانتظار أول متبرع…'}</p>
      ${resp.map(([id, x]) => { const c = contact(r.id, id) || (x.phone ? x : null); return `
        <div class="resp">
          <span class="av">${bt(x.type || '')}</span>
          <div class="grow"><b>${esc(c?.name || 'متبرع')}</b><div class="muted tiny" dir="ltr">${esc(c?.phone || '…')}</div></div>
          ${c ? `<a class="btn icon" href="tel:${esc(c.phone)}">📞</a>
          <a class="btn icon wa" href="https://wa.me/${intlPhone(c.phone)}" target="_blank" rel="noopener">💬</a>` : ''}
        </div>`; }).join('')}
      <button class="btn ok wide" data-done="${r.id}">✅ تم توفير الدم</button>
      <button class="link danger center wide" data-cancel="${r.id}">إلغاء الطلب</button>
    </article>`;
}

function donorsView() {
  if (S.donorType) {
    const t = S.donorType;
    const n = S.counts[t];
    return `
      ${header(`متبرعو فصيلة ${bt(t)}`, `ويمكن أن يتبرع لصاحب ${bt(t)} أيضًا: ${donorsFor(t).filter((x) => x !== t).map(bt).join(' ') || '—'}`, 'types')}
      <section class="pad">
        <div class="card center">
          <div class="dc-type" dir="ltr">${esc(t)}</div>
          <b>${n == null ? '…' : `${num(n)} متبرع متاح`}</b>
          <p class="small muted">حفاظًا على خصوصية المتبرعين لا تُعرض أسماؤهم وأرقامهم. أرسل طلب دم، فيصل إشعار فوري لكل مستخدمي التطبيق، ويتواصل معك من يستطيع الحضور.</p>
          <button class="btn primary wide" data-go="need">＋ اطلب دمًا الآن</button>
        </div>
      </section>`;
  }
  return `
    ${header('المتبرعون', 'اختر الفصيلة لترى المتبرعين المتاحين')}
    <section class="pad">
      <div class="types-grid">
        ${TYPES.map((t) => `<button class="type-tile" data-type="${t}">${dropSvg('drop')}<b dir="ltr">${t}</b><span>${S.counts[t] == null ? '…' : `${num(S.counts[t])} متبرع`}</span></button>`).join('')}
      </div>
      <div class="info">
        <b>من يعطي من؟</b>
        <p class="small muted">صاحب ${bt('O-')} يعطي الجميع، وصاحب ${bt('AB+')} يأخذ من الجميع. عند كل طلب يُظهر التطبيق الفصائل المناسبة له.</p>
      </div>
    </section>`;
}

async function openDonorType(t, push = true) {
  if (push) pushNav({ tab: 'donors', donorType: t });
  S.tab = 'donors'; S.donorType = t; render();
  loadCounts();
}

function meView() {
  const d = S.donor;
  const past = S.requests.filter((r) => r.ownerUid === uid());
  return `
    ${header('بطاقتي')}
    <section class="pad">
      ${d ? `
        <div class="donor-card ${d.available ? '' : 'off'}">
          <div class="row between"><span class="muted-w small">بطاقة متبرع · نبض الفلوجة</span>${dropSvg('drop')}</div>
          <div class="dc-type" dir="ltr">${esc(d.type)}</div>
          <b class="dc-name">${esc(d.name)}</b>
          <div class="dc-phone" dir="ltr">${esc(d.phone)}</div>
          ${pulseSvg}
        </div>
        <label class="switch-row card">
          <div class="grow"><b>${d.available ? 'متاح للتبرع' : 'غير متاح حاليًّا'}</b>
          <div class="muted small">${d.available ? 'تُحسب ضمن المتبرعين المتاحين، ويبقى اسمك ورقمك محجوبين' : 'لا تُحسب ضمن المتاحين (مثلًا بعد تبرّع قريب)'}</div></div>
          <input type="checkbox" class="switch" id="avail" ${d.available ? 'checked' : ''}>
        </label>
        <div class="row gap"><button class="btn ghost grow" data-go="give">تعديل البيانات</button><button class="btn ghost danger-t grow" data-remove-donor>حذف بطاقتي</button></div>
        <p class="tiny muted center">ينصح الأطباء عادةً بفاصل ثلاثة أشهر تقريبًا بين تبرّعين بالدم الكامل.</p>`
      : `<div class="empty">${dropSvg('drop soft')}<b>لم تسجّل متبرعًا بعد</b><p class="muted small">سجّل فصيلتك مرة واحدة، ويصلك إشعار حين يُطلب دم. اسمك ورقمك لا يراهما أحد غيرك.</p><button class="btn primary" data-go="give">سجّل الآن</button></div>`}
      <div class="sec-h"><h3>طلباتي</h3></div>
      ${past.length ? past.map((r) => (isOpen(r) ? myRequestCard(r) : closedRow(r))).join('') : '<p class="muted small">لم تطلب دمًا من هذا الجهاز.</p>'}
      ${isAdmin()
        ? `<div class="admin-box"><b>🛡️ أنت المشرف</b><p class="small muted">يظهر لك زر الحذف تحت كل طلب في صفحة الطلبات، وزر لحذف الطلبات المنتهية كلها.</p><button class="btn ghost wide" data-admin-sync>🔄 مزامنة عدّاد المتبرعين</button><div class="row gap"><button class="btn ghost grow" data-tab="requests">إدارة الطلبات</button><button class="btn ghost grow" data-admin-out>خروج المشرف</button></div></div>`
        : native ? '' : '<button class="link center wide tiny muted" data-admin-in>🛡️ دخول المشرف</button>'}
      <div class="links tiny"><a href="privacy.html">سياسة الخصوصية</a> · <a href="terms.html">شروط الاستخدام</a> · <a href="delete-account.html">حذف البيانات</a></div>
    </section>`;
}

// ───────────────────────── النماذج ─────────────────────────
function typePicker(selected) {
  return `<div class="type-pick">${TYPES.map((t) => `<button type="button" class="tp ${t === selected ? 'on' : ''}" data-tp="${t}" dir="ltr">${t}</button>`).join('')}</div>`;
}
function wirePicker(el, onPick) {
  el.querySelectorAll('[data-tp]').forEach((b) => {
    b.onclick = () => {
      el.querySelectorAll('[data-tp]').forEach((x) => x.classList.toggle('on', x === b));
      onPick(b.dataset.tp);
    };
  });
}

function giveSheet() {
  const d = S.donor || {};
  let type = d.type || null;
  sheet(`
    <div class="sheet-h">${dropSvg('drop')}<h3>${S.donor ? 'تعديل بطاقة المتبرع' : 'سجّل متبرعًا'}</h3></div>
    <label class="lbl">فصيلة دمك</label>
    ${typePicker(type)}
    <label class="lbl" for="g-name">اسمك</label>
    <input id="g-name" class="input" maxlength="40" placeholder="مثال: أحمد محمود" value="${esc(d.name || '')}" autocomplete="name">
    <label class="lbl" for="g-phone">رقم الموبايل</label>
    <input id="g-phone" class="input" inputmode="tel" dir="ltr" maxlength="15" placeholder="07XXXXXXXXX" value="${esc(d.phone || '')}" autocomplete="tel">
    <label class="check"><input type="checkbox" id="g-ok" ${S.donor ? 'checked' : ''}> أوافق على تلقّي إشعارات طلبات الدم، وعلى وصول اسمي ورقمي إلى صاحب الطلب حين أعلن أني في الطريق إليه</label>
    <button class="btn primary wide" id="g-save">${S.donor ? 'حفظ' : 'سجّلني متبرعًا'}</button>`, (el, close) => {
    wirePicker(el, (t) => { type = t; });
    el.querySelector('#g-save').onclick = async () => {
      const name = el.querySelector('#g-name').value.trim();
      const phone = cleanPhone(el.querySelector('#g-phone').value);
      if (!type) return toast('اختر فصيلة دمك', 'err');
      if (name.length < 2) return toast('اكتب اسمك', 'err');
      if (!validPhone(phone)) return toast('رقم الموبايل يبدأ بـ 07 ويتكون من 11 رقمًا', 'err');
      if (!el.querySelector('#g-ok').checked) return toast('وافق على الشرط ليكتمل تسجيلك', 'err');
      const btn = el.querySelector('#g-save'); btn.disabled = true;
      try {
        await saveDonor({ type, name, phone });
        close(); toast(`جزاك الله خيرًا، أنت الآن ضمن متبرعي ${type} 🩸`, 'ok');
      } catch (e) { console.error(e); btn.disabled = false; toast('تعذّر الحفظ، تأكّد من الإنترنت', 'err'); }
    };
  });
}

function needSheet() {
  let type = null; let hospital = HOSPITALS[0].id; let urgency = 'now'; let units = 1;
  const last = (() => { try { return localStorage.getItem('guardianPhone') || ''; } catch (e) { return ''; } })();
  sheet(`
    <div class="sheet-h need-h"><span class="plus">+</span><h3>طلب دم</h3></div>
    <label class="lbl">فصيلة دم المريض</label>
    ${typePicker(null)}
    <label class="lbl">المستشفى</label>
    <div class="opt-list" data-group="hospital">
      ${HOSPITALS.map((h, i) => `<button type="button" class="opt ${i === 0 ? 'on' : ''}" data-v="${h.id}"><span>${h.icon}</span>${esc(h.name)}<small class="opt-sub">الفلوجة</small></button>`).join('')}
      <button type="button" class="opt opt-add" data-v="other"><span>＋</span>مستشفى آخر في أي محافظة</button>
    </div>
    <div class="other-box" id="n-other" hidden>
      <label class="lbl" for="n-hname">اسم المستشفى</label>
      <input id="n-hname" class="input" maxlength="60" placeholder="مثال: مستشفى الرمادي التعليمي">
      <label class="lbl" for="n-city">المدينة أو القضاء</label>
      <input id="n-city" class="input" maxlength="40" placeholder="مثال: الرمادي">
      <label class="lbl" for="n-gov">المحافظة</label>
      <select id="n-gov" class="input"><option value="">اختر المحافظة</option>${GOVS.map((g) => `<option>${g}</option>`).join('')}</select>
    </div>
    <label class="lbl">مستوى الخطورة</label>
    <div class="urg-pick" data-group="urgency">
      ${URGENCY.map((u) => `<button type="button" class="up ${u.color} ${u.id === urgency ? 'on' : ''}" data-v="${u.id}"><i></i>${esc(u.short)}</button>`).join('')}
    </div>
    <label class="lbl">عدد المتبرعين المطلوب</label>
    <div class="stepper"><button type="button" data-step="-1">−</button><b id="n-units">١</b><button type="button" data-step="1">+</button></div>
    <label class="lbl" for="n-phone">رقم موبايل ولي أمر المريض</label>
    <input id="n-phone" class="input" inputmode="tel" dir="ltr" maxlength="15" placeholder="07XXXXXXXXX" value="${esc(last)}" autocomplete="tel">
    <label class="lbl" for="n-note">ملاحظة (اختياري)</label>
    <input id="n-note" class="input" maxlength="80" placeholder="مثال: ردهة الطوارئ، عملية ولادة…">
    <button class="btn primary wide big-send" id="n-send">${dropSvg('drop sm')} أرسل الطلب للجميع</button>`, (el, close) => {
    wirePicker(el, (t) => { type = t; });
    el.querySelectorAll('[data-group]').forEach((g) => {
      g.querySelectorAll('[data-v]').forEach((b) => {
        b.onclick = () => {
          g.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === b));
          if (g.dataset.group === 'hospital') {
            hospital = b.dataset.v;
            el.querySelector('#n-other').hidden = hospital !== 'other';
            if (hospital === 'other') el.querySelector('#n-hname').focus();
          } else urgency = b.dataset.v;
        };
      });
    });
    el.querySelectorAll('[data-step]').forEach((b) => {
      b.onclick = () => { units = Math.min(MAX_UNITS, Math.max(1, units + Number(b.dataset.step))); el.querySelector('#n-units').textContent = num(units); };
    });
    el.querySelector('#n-send').onclick = async () => {
      const phone = cleanPhone(el.querySelector('#n-phone').value);
      const note = el.querySelector('#n-note').value.trim();
      if (!type) return toast('اختر فصيلة دم المريض', 'err');
      const extra = {};
      if (hospital === 'other') {
        extra.hospitalName = el.querySelector('#n-hname').value.trim();
        extra.city = el.querySelector('#n-city').value.trim();
        extra.gov = el.querySelector('#n-gov').value;
        if (extra.hospitalName.length < 3) return toast('اكتب اسم المستشفى', 'err');
        if (extra.city.length < 2) return toast('اكتب اسم المدينة', 'err');
        if (!extra.gov) return toast('اختر المحافظة', 'err');
      }
      if (!validPhone(phone)) return toast('رقم الموبايل يبدأ بـ 07 ويتكون من 11 رقمًا', 'err');
      const btn = el.querySelector('#n-send'); btn.disabled = true;
      try {
        try { localStorage.setItem('guardianPhone', phone); } catch (e) { /* لا شيء */ }
        await createRequest({ type, hospital, urgency, units, phone, note, ...extra });
        close(); go('home');
        toast('أُرسل الطلب لكل مستخدمي التطبيق، شفى الله مريضكم', 'ok');
      } catch (e) {
        console.error(e); btn.disabled = false;
        toast(String(e.code).includes('permission') ? 'لا يمكن إرسال أكثر من طلب خلال دقائق' : 'تعذّر الإرسال، تأكّد من الإنترنت', 'err');
      }
    };
  });
}

function respondSheet(r) {
  const d = S.donor || {};
  let type = d.type || null;
  const h = hospitalOf(r);
  sheet(`
    <div class="sheet-h">${dropSvg('drop')}<h3>أنا في الطريق</h3></div>
    <p class="muted small">طلب ${bt(r.type)} في ${esc(h.name)}. سيصل لولي أمر المريض اسمك ورقمك وإشعار بأنك قادم.</p>
    <label class="lbl">فصيلة دمك</label>
    ${typePicker(type)}
    <p class="small" id="r-fit"></p>
    <label class="lbl" for="r-name">اسمك</label>
    <input id="r-name" class="input" maxlength="40" value="${esc(d.name || '')}" placeholder="اسمك">
    <label class="lbl" for="r-phone">رقم موبايلك</label>
    <input id="r-phone" class="input" inputmode="tel" dir="ltr" maxlength="15" value="${esc(d.phone || '')}" placeholder="07XXXXXXXXX">
    <button class="btn primary wide" id="r-go">🚑 أؤكد أني قادم</button>`, (el, close) => {
    const fit = () => {
      const p = el.querySelector('#r-fit');
      if (!type) { p.textContent = ''; return; }
      const ok = canGive(type, r.type);
      p.className = `small ${ok ? 'fit' : 'warn'}`;
      p.textContent = ok ? `✔ فصيلتك ${type} تناسب المريض` : `✖ فصيلتك ${type} لا تناسب مريض ${r.type}. يناسبه: ${donorsFor(r.type).join('، ')}`;
    };
    fit();
    wirePicker(el, (t) => { type = t; fit(); });
    el.querySelector('#r-go').onclick = async () => {
      const name = el.querySelector('#r-name').value.trim();
      const phone = cleanPhone(el.querySelector('#r-phone').value);
      if (!type) return toast('اختر فصيلة دمك', 'err');
      if (!canGive(type, r.type)) return toast('فصيلتك لا تناسب هذا المريض، شكرًا لنيتك الطيبة', 'err');
      if (name.length < 2) return toast('اكتب اسمك', 'err');
      if (!validPhone(phone)) return toast('رقم الموبايل يبدأ بـ 07 ويتكون من 11 رقمًا', 'err');
      const btn = el.querySelector('#r-go'); btn.disabled = true;
      try {
        await respond(r, { name, phone, type });
        close(); toast('جزاك الله خيرًا، وصل لأهل المريض أنك في الطريق 🚑', 'ok');
      } catch (e) { console.error(e); btn.disabled = false; toast('تعذّر الإرسال، ربما أُغلق الطلب', 'err'); }
    };
  });
}

// ───────────────────────── الربط ─────────────────────────
const byId = (id) => S.requests.find((r) => r.id === id);
function bind() {
  $app.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => go(b.dataset.tab); });
  $app.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => (b.dataset.go === 'give' ? giveSheet() : needSheet()); });
  $app.querySelectorAll('[data-filter]').forEach((b) => { b.onclick = () => { S.filter = b.dataset.filter; render(); }; });
  $app.querySelectorAll('[data-type]').forEach((b) => { b.onclick = () => openDonorType(b.dataset.type); });
  $app.querySelectorAll('[data-back]').forEach((b) => { b.onclick = () => history.back(); });
  $app.querySelectorAll('[data-respond]').forEach((b) => { b.onclick = () => respondSheet(byId(b.dataset.respond)); });
  $app.querySelectorAll('[data-withdraw]').forEach((b) => { b.onclick = () => withdraw(byId(b.dataset.withdraw)); });
  $app.querySelectorAll('[data-done]').forEach((b) => { b.onclick = () => closeRequest(byId(b.dataset.done), 'done'); });
  $app.querySelectorAll('[data-cancel]').forEach((b) => { b.onclick = () => closeRequest(byId(b.dataset.cancel), 'cancelled'); });
  $app.querySelectorAll('[data-remove-donor]').forEach((b) => { b.onclick = removeDonor; });
  $app.querySelectorAll('[data-admin-del]').forEach((b) => { b.onclick = () => adminDelete(byId(b.dataset.adminDel)); });
  $app.querySelectorAll('[data-admin-clean]').forEach((b) => { b.onclick = adminCleanup; });
  $app.querySelectorAll('[data-admin-sync]').forEach((b) => { b.onclick = adminSyncDonors; });
  $app.querySelectorAll('[data-admin-in]').forEach((b) => { b.onclick = adminLogin; });
  $app.querySelectorAll('[data-admin-out]').forEach((b) => { b.onclick = adminLogout; });
  const gf = $app.querySelector('#gov-filter');
  if (gf) gf.onchange = () => { S.gov = gf.value || null; render(); };
  const av = $app.querySelector('#avail');
  if (av) av.onchange = () => setAvailable(av.checked).catch(() => toast('تعذّر الحفظ', 'err'));
}

// تحديث أوقات «قبل كذا دقيقة» كل دقيقة
setInterval(() => { if (S.ready && !document.querySelector('.sheet-wrap')) render(); }, 60000);

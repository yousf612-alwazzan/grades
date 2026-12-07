// شاشة العرض على الكمبيوتر/جهاز العرض: قراءة فقط، في الذاكرة فقط، لا تخزين لأي بيانات.
import CONFIG from './config.js';
import { ViewerLink, FrameCollector, renderQR, splitFrames, iceServersFrom, wakeLock, newShortCode, shortRoom, publishShort, fmtShortCode, relaySupported } from './live.js';
import {
  WEEKS, ALL_WEEKS, FIN_MAX, toArabicDigits, fmt, weekTotal, formative, finalTotal, countedWeeks, convertedCriteria,
  slotsFromRaw, SLOT_OF, WEIGHTS, REPORT_ORDER, WEEK_MAX, FORMATIVE_MAX, TOTAL_MAX,
  studentSummary, getItems, getFin, getWeekMeta, progress, weekRemaining, arCompare, round2, topStars,
} from './grades-core.js';
import { T, tr, trCrit, setLang, lang as curLang, translateStatic } from './i18n.js';
import { signIn, USER_RE, normUser, CLOUD } from './cloud.js';

const params = new URLSearchParams(location.search);
const E2E = params.has('e2e');
// صفحة الكمبيوتر فُتحت من جوال (اختصار قديم أو رابط): ننقله لواجهة الجوال وشاشة دخولها
if (!E2E && window.top === window && /iPad|iPhone|iPod|Android|Mobi|Windows Phone|Opera Mini|IEMobile/i.test(navigator.userAgent || '') || (!E2E && window.top === window && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) location.replace('./');
// رقم النسخة ظاهر في صفحة الربط حتى يعرف المعلم أن الصفحة محدّثة
// الرابط القديم: رسالة «انتقلنا» أعلى الصفحة
function paintMoved() {
  if (!(CONFIG.oldHosts || []).includes(location.hostname) || !CONFIG.siteUrl || document.getElementById('moved-bar')) return;
  const bar = document.createElement('div');
  bar.id = 'moved-bar'; bar.className = 'moved-bar';
  bar.innerHTML = T`شاشة العرض انتقلت لرابط جديد: <a href="${esc(CONFIG.siteUrl + 'view.html')}" dir="ltr">${esc(CONFIG.siteUrl.replace(/^https:\/\//, '') + 'view.html')}</a>`;
  document.body.prepend(bar);
}
function paintVerNote() { const el = document.getElementById('ver-note'); if (el) el.textContent = T`نسخة صفحة العرض ${toArabicDigits(CONFIG.version)} — إن لم تظهر الميزات الجديدة اضغط Ctrl+Shift+R مرة واحدة`; }
paintVerNote();
// رجوع من التطبيق بعد الخروج التلقائي (ساعة ونصف)
setTimeout(() => { try { if (sessionStorage.getItem('gfu-cloud-ended')) { sessionStorage.removeItem('gfu-cloud-ended'); toast(tr('خرجت من حسابك تلقائيًا (مرّت ساعة ونصف). سجّل الدخول من جديد للمتابعة.')); } } catch { /* */ } }, 600);

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bdi = (s) => `<bdi>${esc(s)}</bdi>`; // نص المستخدم معزول اتجاهيًا (يمنع إعادة ترتيب «الثامن / 4» في الإنجليزية)
paintMoved();
const ar = (n) => toArabicDigits(n);
// التاريخ: ISO (YYYY-MM-DD) يُعرض بصيغة عربية مقروءة، وغير ذلك كما هو بأرقام عربية
const dateFmts = {};
function fmtDate(s, short = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return ar(String(s || ''));
  const key = short ? 's' : 'l';
  try {
    dateFmts[key] ||= new Intl.DateTimeFormat(curLang() === 'en' ? 'en-GB' : 'ar-KW-u-nu-latn', short ? { day: 'numeric', month: 'short' } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return dateFmts[key].format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  } catch { return ar(s); }
}

const FORM_MAX = FORMATIVE_MAX; // ٤٠ — مجموع الأسبوع من ١٥ (WEEK_MAX)، المجموع من ١٠٠ (TOTAL_MAX)
const FRAME_MAX = 480; // أقصى طول لإطار QR الواحد على الشاشة الكبيرة

// ---------- أيقونات (SVG مضمّن) ----------
const svg = (p, extra = '') => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${p}</svg>`;
const I = {
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  star: svg('<path d="M12 3.2l2.7 5.5 6 .9-4.35 4.25 1.03 6-5.38-2.83-5.38 2.83 1.03-6L3.3 9.6l6-.9z"/>'),
  note: svg('<path d="M15.5 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5z"/><path d="M15 3v5h5M8 13h8M8 17h5"/>'),
  paste: svg('<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"/><path d="M9 13h6M9 17h4"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>'),
  refresh: svg('<path d="M20 11a8 8 0 0 0-14.9-3.9L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.9 3.9L20 15"/><path d="M20 20v-5h-5"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  exitFull: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
  moon: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  unlink: svg('<path d="M9 15l-2 2a3 3 0 0 1-4-4l3-3a3 3 0 0 1 4 0"/><path d="M15 9l2-2a3 3 0 0 1 4 4l-3 3a3 3 0 0 1-4 0"/><path d="M4 4l16 16"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  table: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/>'),
  calendar: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>'),
  award: svg('<circle cx="12" cy="9" r="6"/><path d="M8.5 14L7 22l5-3 5 3-1.5-8"/>'),
  users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/>'),
  pie: svg('<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>'),
  avg: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  check: svg('<path d="M20 6L9 17l-5-5"/>'),
  sortUp: svg('<path d="M12 19V5M5 12l7-7 7 7"/>', 'width="14" height="14"'),
  sortDown: svg('<path d="M12 5v14M5 12l7 7 7-7"/>', 'width="14" height="14"'),
};

// ---------- الحالة (في الذاكرة فقط) ----------
const ui = {
  screen: 'pair', // pair | live | solo
  connState: 'idle',
  view: 'summary', // summary | week | fin
  week: 1,
  sort: { key: 'num', dir: 1 },
  zoom: 1,
  theme: null, // null = حسب النظام
  drawerIdx: null,
  blank: false,
  ended: false,
};
let model = null; // {hello, names, data, scope, hideNames}
let hello = null;
let link = null;
let offerCode = '';
let frames = [];
let frameIdx = 0;
let frameTimer = 0;
let offerSeq = 0;

// ---------- أدوات ----------
let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, CONFIG.toastMs || 2600);
}
const btnHtml = (icon, label) => `${icon}<span>${esc(label)}</span>`;

function criteriaLabels() {
  const c = hello && Array.isArray(hello.criteria) && hello.criteria.length === CONFIG.criteria.length ? hello.criteria : CONFIG.criteria.map((x) => trCrit(x.label));
  return c.map((s) => String(s || ''));
}
function finalsMeta() {
  const f = hello && Array.isArray(hello.finals) && hello.finals.length === FIN_MAX.length ? hello.finals : CONFIG.finals;
  return f.map((x, i) => ({ label: String(x?.label || trCrit(CONFIG.finals[i].label)), max: Number(x?.max) || FIN_MAX[i] }));
}

// ---------- المظهر وملء الشاشة والتكبير ----------
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
function effectiveTheme() { return ui.theme || (mqDark.matches ? 'dark' : 'light'); }
function applyTheme() {
  const lt = document.getElementById('lg-theme');
  if (ui.theme) document.documentElement.dataset.theme = ui.theme;
  else delete document.documentElement.dataset.theme;
  const dark = effectiveTheme() === 'dark';
  $('btn-theme').innerHTML = btnHtml(dark ? I.sun : I.moon, dark ? tr('فاتح') : tr('داكن'));
  $('btn-theme').setAttribute('aria-label', dark ? tr('التبديل إلى المظهر الفاتح') : tr('التبديل إلى المظهر الداكن'));
  if (lt) { lt.innerHTML = dark ? I.sun : I.moon; lt.setAttribute('aria-label', dark ? tr('التبديل إلى المظهر الفاتح') : tr('التبديل إلى المظهر الداكن')); lt.title = lt.getAttribute('aria-label'); }
  if (offerCode) drawFrame();
}
mqDark.addEventListener?.('change', applyTheme);

function isFull() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
function updateFullBtn() {
  const f = isFull();
  $('btn-full').innerHTML = btnHtml(f ? I.exitFull : I.full, f ? tr('خروج من ملء الشاشة') : tr('ملء الشاشة'));
  $('btn-full').setAttribute('aria-label', f ? tr('خروج من ملء الشاشة') : tr('ملء الشاشة'));
  hostSync();
}
async function toggleFull() {
  try {
    if (isFull()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else {
      const el = document.documentElement;
      await (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
    }
  } catch { toast(tr('تعذر تفعيل ملء الشاشة في هذا المتصفح.')); }
}
document.addEventListener('fullscreenchange', updateFullBtn);
document.addEventListener('webkitfullscreenchange', updateFullBtn);

function setZoom(z) {
  ui.zoom = Math.min(2.2, Math.max(0.8, round2(z)));
  document.documentElement.style.setProperty('--zoom', String(ui.zoom));
  $('zoom-val').textContent = ar(Math.round(ui.zoom * 100)) + '%';
}

// ---------- الاقتران ----------
function setPairStatus(text, kind = '') {
  $('pair-status').hidden = ui.screen !== 'pair';
  $('pair-status-text').textContent = text;
  $('pair-status').dataset.kind = kind;
}
const RELAY_TEXT = {
  waiting: ['بانتظار الجوال…', 'wait'],
  received: ['تم استلام الرد، جارٍ الاتصال…', 'busy'],
  unreachable: ['لا يوجد إنترنت — وصّل الكمبيوتر بنقطة اتصال الجوال ثم اضغط «رمز جديد»', 'error'],
  expired: ['انتهت صلاحية الرمز. اضغط «رمز جديد».', 'error'],
};
function onRelay(s) {
  // الجوال غائب (أُطفئ أو قُفل): بعد انتهاء صلاحية الرمز نجهّز غيره بنفس المفتاح، فيرجع الجوال متى ما فُتح التطبيق
  if (s === 'expired' && ui.paused && link && link.room) { autoResume(); return; }
  if (ui.screen !== 'pair' || !offerCode) return;
  const t = RELAY_TEXT[s];
  if (!t) return;
  setPairStatus(tr(t[0]), t[1]);
  if (s === 'unreachable') { // أظهر خيار اللصق اليدوي
    $('help').open = true;
    try { $('help').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* */ }
  }
}

function drawFrame() {
  if (!frames.length) return;
  const dark = effectiveTheme() === 'dark';
  // رمز داكن على خلفية فاتحة دائمًا (أسهل للكاميرات)، مع لون أهدأ قليلًا في الوضع الداكن
  renderQR($('qr-canvas'), frames[frameIdx], { size: 420, dark: dark ? '#0b0f17' : '#111827', light: '#ffffff' });
  const f = $('qr-frame');
  if (frames.length > 1) {
    f.hidden = false;
    f.textContent = T`الجزء ${ar(frameIdx + 1)} من ${ar(frames.length)}`;
  } else f.hidden = true;
}

function showOffer(code) {
  offerCode = code;
  frames = splitFrames(code, FRAME_MAX);
  frameIdx = 0;
  clearInterval(frameTimer);
  drawFrame();
  $('qr-loading').hidden = true;
  $('qr-box').classList.remove('loading');
  if (frames.length > 1) {
    frameTimer = setInterval(() => { frameIdx = (frameIdx + 1) % frames.length; drawFrame(); }, 900);
  }
  if (link && link.room) onRelay(link.relayState === 'off' ? 'waiting' : link.relayState);
  else {
    // متصفح لا يدعم التشفير/الوسيط: اللصق اليدوي فقط
    setPairStatus(tr('هذا المتصفح قديم — حدّثه أو استعمل Chrome أو Edge'), 'error');
    $('help').open = true;
  }
}

function makeLink() {
  const iceServers = E2E ? [] : iceServersFrom({});
  const l = new ViewerLink({
    iceServers,
    onState: (s) => { if (l === link) onConnState(s); },
    onMessage: (m) => { if (l === link) onMessage(m); },
    onRelay: (s) => { if (l === link) onRelay(s); },
  });
  l.onError = () => { if (l === link) { ui.waitError = 'render'; renderEmptyWaiting(); } };
  return l;
}

// بعد الاتصال: إن لم تصل البيانات نطلبها من الجوال كل ثانيتين، وبعد ١٢ ثانية نعرض رسالة واضحة
let dataTimer = 0;
function startDataWatch() {
  clearInterval(dataTimer);
  const started = Date.now();
  ui.waitError = null;
  dataTimer = setInterval(() => {
    if (!link || model || mirror || ui.connState !== 'connected') { clearInterval(dataTimer); return; }
    link.requestData();
    if (Date.now() - started > 12000 && !ui.waitError) { ui.waitError = 'timeout'; renderEmptyWaiting(); }
  }, 2000);
}

async function newOffer() {
  const seq = ++offerSeq;
  clearInterval(frameTimer);
  offerCode = ''; frames = [];
  $('qr-loading').hidden = false;
  $('qr-box').classList.add('loading');
  setPairStatus(tr('جارٍ تجهيز رمز جديد…'));
  if (link) link.stop();
  link = makeLink();
  if (E2E) window.__e2e.link = link;
  try {
    const code = await link.createOffer();
    if (seq !== offerSeq) return;
    showOffer(code);
    startShort(code, seq);
  } catch (e) {
    if (seq !== offerSeq) return;
    $('qr-loading').hidden = true;
    setPairStatus(e && e.message ? tr(e.message) : tr('تعذر تجهيز رمز الاتصال.'), 'error');
  }
}

// رمز قصير (٨ أحرف) يُكتب في الجوال بدل التصوير — يحتاج إنترنت في الجهازين
let shortAbort = null;
async function startShort(code, seq) {
  if (shortAbort) shortAbort.abort();
  const box = $('short-code');
  box.hidden = true;
  if (!link || !link.room || !relaySupported()) return;
  if (E2E && !params.has('short')) return; // الاختبارات القديمة تعدّ رسائل الوسيط؛ اختبار الرمز القصير يفعّله بـ &short
  const ac = new AbortController();
  shortAbort = ac;
  try {
    const sc = newShortCode();
    const room = await shortRoom(sc);
    if (seq !== offerSeq || ac.signal.aborted) return;
    $('short-code-val').textContent = fmtShortCode(sc);
    $('sc-reveal').hidden = true; $('btn-show-code').hidden = false;
    box.hidden = false;
    await publishShort(room, code, { signal: ac.signal });
  } catch { /* الرمز القصير اختياري */ }
}

async function acceptAnswer(code) {
  if (!link) throw new Error('أنشئ رمزًا جديدًا أولًا.');
  await link.acceptAnswer(code);
  setPairStatus(tr('جارٍ الاتصال بالجوال…'), 'busy');
}

// ---------- حالة الاتصال ----------
const CONN_TEXT = { connecting: 'جارٍ الاتصال', connected: 'متصل', disconnected: 'انقطع', closed: 'انقطع', idle: '' };
function renderPill() {
  const p = $('conn-pill');
  const s = ui.connState === 'closed' ? 'disconnected' : ui.connState;
  p.dataset.state = s;
  $('conn-text').textContent = tr(CONN_TEXT[ui.connState] || '');
  p.hidden = ui.screen === 'pair' && ui.connState !== 'connecting';
  hostSync();
}
// وضع الإدارة: الشريط العلوي مخفي، فنرسل حالته لرأس التطبيق داخل الإطار
function hostSync() {
  try { if (manageFrame && manageFrame.contentWindow) manageFrame.contentWindow.postMessage({ gfu: 'host', conn: ui.connState, full: isFull() }, location.origin); } catch { /* قبل تجهيز الإطار */ }
}

function onConnState(s) {
  ui.connState = s;
  if (s === 'connected') {
    if (shortAbort) { shortAbort.abort(); shortAbort = null; }
    if (!$('modal-qr').hidden) closeModals();
    $('btn-soft-qr').hidden = true; resumeCode = '';
    wakeLock(true);
    hideBanner();
    setSoftPause(false);
    if (flushOutbox()) afterFlush();
    if (!model) startDataWatch();
    if (ui.screen === 'pair') {
      closeModals();
      clearInterval(frameTimer);
      setScreen(model ? (isSolo() ? 'solo' : 'live') : 'live');
      render();
    }
  } else if (s === 'disconnected' && !ui.ended && (model || mirror) && link && link.room) {
    // الجوال خرج من التطبيق (واتساب مثلًا): نُبقي آخر عرض ونعيد الاتصال تلقائيًا بنفس المفتاح
    autoResume();
  } else if (s === 'disconnected' || s === 'closed') {
    if (ui.screen !== 'pair' || model) {
      showBanner(ui.ended);
    } else if (s === 'disconnected') {
      setPairStatus(tr('تعذر الاتصال. راجع «مشاكل الاتصال؟» ثم أنشئ رمزًا جديدًا.'), 'error');
    }
    wakeLock(false);
  }
  renderPill();
}

function showBanner(ended) {
  $('banner-title').textContent = ended ? tr('أنهى المعلم المشاركة') : tr('انقطع الاتصال بالجوال');
  $('banner-sub').textContent = ended
    ? tr('تم مسح البيانات من هذه الشاشة. اضغط «إعادة الاتصال» لعرض صف آخر.')
    : tr('تأكد أن الجوال قريب وأن العرض ما زال مفتوحًا فيه، ثم أعد الاتصال.');
  $('conn-banner').hidden = false;
  document.body.classList.add('has-banner');
}
function hideBanner() {
  $('conn-banner').hidden = true;
  document.body.classList.remove('has-banner');
}

// وضع الإدارة: نسخة في الذاكرة فقط من بيانات الجوال (تُمسح عند الإغلاق أو قطع الاتصال)
let mirror = null;      // {classes, grades, settings}
let manageFrame = null; // إطار التطبيق الكامل (index.html?remote)
let presenting = false;

// تغيير لغة شاشة العرض (في الذاكرة فقط)
function switchViewLang(l) {
  setLang(l);
  for (const k of Object.keys(dateFmts)) delete dateFmts[k];
  translateStatic(document.body);
  paintVerNote();
  for (const id of ['btn-lang', 'lg-lang']) { const b = $(id); if (b) b.textContent = l === 'en' ? 'العربية' : 'English'; }
  applyTheme();
  renderPill();
  if (ui.screen === 'pair' && offerCode && link && link.relayState) onRelay(link.relayState);
  if (hello) renderHeader();
  if (model) render();
  if (manageFrame && manageFrame.contentWindow) { /* الإطار يُفتح بلغة الجوال عند استلام البيانات */ }
}

function wipe() {
  model = null; hello = null;
  mirror = null; presenting = false;
  pending.clear(); ui.editing = false; ui.sel = new Set(); closePop();
  if ($('soft-pause')) setSoftPause(false);
  if (manageFrame) { manageFrame.remove(); manageFrame = null; }
  $('screen-manage').innerHTML = '';
  $('btn-manage-back').hidden = true;
  ui.mode = 'display';
  ui.drawerIdx = null; ui.blank = false;
  closeDrawer();
  $('blank').hidden = true;
  $('grid-wrap').innerHTML = '';
  $('stats').innerHTML = '';
  $('views').innerHTML = '';
  $('toolbar').innerHTML = '';
  $('screen-solo').innerHTML = '';
  $('class-info').hidden = true;
  $('class-label').textContent = '';
  $('class-meta').textContent = '';
  prevCells = null;
}

function backToPairing() {
  wipe();
  ui.ended = false;
  hideBanner();
  ui.connState = 'idle';
  setScreen('pair');
  renderPill();
  newOffer();
}

const viewUpd = { pending: false, reloaded: false };
function setScreen(s) {
  ui.screen = s;
  // تحديث وصل أثناء الاتصال: نطبّقه عند الرجوع لصفحة الربط
  if (s === 'pair' && viewUpd.pending && ui.connState !== 'connected') { viewReload(); return; }
  $('app').dataset.screen = s;
  $('screen-pair').hidden = s !== 'pair';
  $('screen-live').hidden = s !== 'live';
  $('screen-solo').hidden = s !== 'solo';
  $('screen-manage').hidden = s !== 'manage';
  $('btn-manage-back').hidden = !(presenting && s !== 'manage' && s !== 'pair');
  $('app').classList.toggle('managing', s === 'manage');
  const connected = s !== 'pair';
  $('zoom-group').hidden = !connected || ui.ended;
  $('btn-disconnect').hidden = !connected || ui.ended;
  $('screen-live').classList.toggle('ended', ui.ended);
  $('class-info').hidden = !connected || !hello || s === 'manage' || !hello.classLabel;
  $('pair-status').hidden = s !== 'pair';
  paintLogin();
  renderPill();
}
// صفحة الدخول تغطي صفحة الربط حتى يطلب المعلم رمز QR (أو يتصل جوال)
let qrMode = !CLOUD || E2E || params.has('qr');
function paintLogin() {
  const el = $('screen-login'); if (!el) return;
  const on = !qrMode && ui.screen === 'pair';
  const was = !el.hidden;
  el.hidden = !on;
  document.body.classList.toggle('auth', on);
  // أزرار صفحة الربط خلف صفحة الدخول لا يصلها Tab ولا قارئ الشاشة
  $('app').inert = on;
  // أول ما تظهر: المؤشر في أول خانة فاضية (اسم المستخدم غالبًا)
  if (on && !was) setTimeout(() => { if (el.hidden || el.contains(document.activeElement)) return; const u = $('lg-u'); (u.value ? $('lg-p') : u).focus(); }, 30);
}
function showLogin(on) {
  qrMode = !on; closeModals(); paintLogin();
  if (on) { $('lg-err').hidden = true; try { $('lg-u').value = $('lg-u').value || localStorage.getItem('gfu-cloud-last') || ''; } catch { /* */ } setTimeout(() => ($('lg-u').value ? $('lg-p') : $('lg-u')).focus(), 30); }
}

// ---------- الرسائل ----------
const isIdx = (i, n) => Number.isInteger(i) && i >= 0 && i < n;
const isWeek = (w) => Number.isInteger(Number(w)) && Number(w) >= 1 && Number(w) <= ALL_WEEKS;
const cleanNum = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
const isSolo = () => model && model.scope && model.scope.kind === 'student';

function sanitizeData(d) {
  const out = { weeks: {}, fin: {}, t: Number(d?.t) || 0 };
  for (const [wk, w] of Object.entries(d?.weeks || {})) {
    if (!isWeek(wk) || !w || typeof w !== 'object') continue;
    const s = {};
    for (const [i, arr] of Object.entries(w.s || {})) {
      if (!/^\d+$/.test(i) || !Array.isArray(arr)) continue;
      s[i] = slotsFromRaw(arr, (v) => cleanNum(v, CONFIG.itemMax)); // مصفوفة التخزين [b, t, a, p] — «الأدوات» المحذوفة تُهمل
    }
    const abs = {};
    for (const [i, on] of Object.entries(w.abs || {})) if (/^\d+$/.test(i) && on === true) abs[i] = true;
    const star = {};
    for (const [i, on] of Object.entries(w.star || {})) if (/^\d+$/.test(i) && on === true) star[i] = true;
    const issue = {};
    for (const [i, on] of Object.entries(w.issue || {})) if (/^\d+$/.test(i) && on === true) issue[i] = true;
    out.weeks[String(Number(wk))] = { date: String(w.date || '').slice(0, 40), lesson: String(w.lesson || '').slice(0, 200), s, abs, star, issue };
  }
  for (const [i, arr] of Object.entries(d?.fin || {})) {
    if (!/^\d+$/.test(i) || !Array.isArray(arr)) continue;
    out.fin[i] = FIN_MAX.map((m, k) => cleanNum(arr[k], m));
  }
  return out;
}

function onMessage(m) {
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'state': {
      if (ui.mode !== 'manage') return;
      if (outbox.size && mirror) {
        // عندنا تعديلات لم تصل: لا نستبدلها ببيانات الجوال القديمة — نرسلها ثم نطلب النسخة المحدثة
        if (flushOutbox()) afterFlush();
        break;
      }
      if (freshState === 'flushed') break; // نسخة الجوال قبل وصول تعديلات الكمبيوتر — ننتظر المحدثة
      freshState = '';
      mirror = { classes: Array.isArray(m.classes) ? m.classes : [], grades: m.grades && typeof m.grades === 'object' ? m.grades : {}, settings: m.settings || {}, lastBackupAt: m.lastBackupAt || null };
      openManage();
      toFrame(m);
      break;
    }
    case 'put-classes': case 'put-grades': case 'del-grades': case 'put-settings': {
      if (ui.mode !== 'manage' || !mirror) return;
      applyMirror(m);
      toFrame(m);
      if (presenting && m.type === 'put-grades') toFrame({ type: 'represent' });
      break;
    }
    case 'hello': {
      if ((m.lang === 'en' || m.lang === 'ar') && m.lang !== curLang()) switchViewLang(m.lang);
      ui.mode = m.mode === 'manage' ? 'manage' : 'display';
      ui.allowEdit = m.allowEdit === true;
      ui.showIssues = m.showIssues === true;
      if (!ui.allowEdit) ui.editing = false;
      hello = {
        teacher: String(m.teacher || '').slice(0, 120),
        subject: String(m.subject || '').slice(0, 120),
        classLabel: String(m.classLabel || '').slice(0, 120),
        criteria: Array.isArray(m.criteria) ? m.criteria.map((x) => String(x || '').slice(0, 40)) : null,
        finals: Array.isArray(m.finals) ? m.finals.map((x) => ({ label: String(x?.label || '').slice(0, 40), max: Number(x?.max) || 0 })) : null,
      };
      renderHeader();
      if (model) render();
      break;
    }
    case 'snapshot': {
      const names = Array.isArray(m.names) ? m.names.slice(0, 200).map((x) => String(x ?? '').slice(0, 120)) : [];
      const scope = m.scope && m.scope.kind === 'student' && isIdx(Number(m.scope.idx), names.length)
        ? { kind: 'student', idx: Number(m.scope.idx) } : { kind: 'class' };
      const changedClass = !model || model.names.length !== names.length || model.scope.kind !== scope.kind || model.scope.idx !== scope.idx;
      model = { names, data: sanitizeData(m.data), scope, hideNames: !!m.hideNames };
      resendPending();
      if (changedClass) { prevCells = null; closeDrawer(); }
      if (ui.screen !== 'pair' || ui.connState === 'connected') {
        setScreen(isSolo() ? 'solo' : 'live');
      }
      render(!changedClass);
      break;
    }
    case 'patch': {
      if (!model) return;
      if (applyPatch(m)) render(true);
      break;
    }
    case 'blank': {
      ui.blank = !!m.on;
      $('blank').hidden = !ui.blank;
      break;
    }
    case 'bye': {
      ui.ended = true;
      wipe();
      setScreen('live');
      ui.connState = 'closed';
      renderPill();
      renderEnded();
      showBanner(true);
      wakeLock(false);
      break;
    }
    default:
  }
}

function applyPatch(m) {
  if (m.ack != null && pending.delete(String(m.ack))) updatePending();
  const d = model.data;
  const n = model.names.length;
  const idx = Number(m.idx);
  if (isSolo() && m.kind !== 'meta' && idx !== model.scope.idx) return false;
  if (m.kind === 'items') {
    if (!isWeek(m.week) || !isIdx(idx, n) || !Array.isArray(m.values)) return false;
    const wk = String(Number(m.week));
    d.weeks[wk] ||= { date: '', lesson: '', s: {} };
    d.weeks[wk].s ||= {};
    d.weeks[wk].s[idx] = slotsFromRaw(m.values, (v) => cleanNum(v, CONFIG.itemMax)); // جوال قديم أو جديد: نفس الخانات
    d.weeks[wk].abs ||= {};
    if (m.absent === true) d.weeks[wk].abs[idx] = true; else delete d.weeks[wk].abs[idx];
    d.weeks[wk].star ||= {};
    if (m.star === true) d.weeks[wk].star[idx] = true; else delete d.weeks[wk].star[idx];
    d.weeks[wk].issue ||= {};
    if (m.issue === true) d.weeks[wk].issue[idx] = true; else delete d.weeks[wk].issue[idx];
    return true;
  }
  if (m.kind === 'fin') {
    if (!isIdx(idx, n) || !Array.isArray(m.values)) return false;
    d.fin[idx] = FIN_MAX.map((mx, k) => cleanNum(m.values[k], mx));
    return true;
  }
  if (m.kind === 'meta') {
    if (!isWeek(m.week)) return false;
    const wk = String(Number(m.week));
    d.weeks[wk] ||= { date: '', lesson: '', s: {} };
    if (m.date != null) d.weeks[wk].date = String(m.date).slice(0, 40);
    if (m.lesson != null) d.weeks[wk].lesson = String(m.lesson).slice(0, 200);
    return true;
  }
  return false;
}

// ---------- العرض ----------
function renderHeader() {
  if (!hello) { $('class-info').hidden = true; return; }
  $('class-label').innerHTML = hello.classLabel ? T`الصف ${bdi(hello.classLabel)}` : esc(tr('الصف'));
  $('class-meta').textContent = [hello.teacher, hello.subject].filter(Boolean).join(' · ');
  // وضع الإدارة: الصفحة نفسها تعرض اسم الصف والمعلم — لا نكرره في الشريط العلوي
  $('class-info').hidden = ui.screen === 'pair' || ui.screen === 'manage' || !hello.classLabel;
}

const cell = (v, max, extra = '') => {
  const full = typeof v === 'number' && v >= max;
  const cls = v == null ? 'num missing' : full ? 'num full' : 'num';
  return `<td class="${cls}${extra}">${fmt(v)}</td>`;
};

function rowsOrder() {
  const n = model.names.length;
  const idxs = Array.from({ length: n }, (_, i) => i);
  const { key, dir } = ui.sort;
  if (key === 'name') idxs.sort((a, b) => dir * arCompare(model.names[a], model.names[b]) || a - b);
  else if (key === 'total') {
    const val = (i) => sortValue(i);
    idxs.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null && vb == null) return a - b;
      if (va == null) return 1; // الفارغ في الأسفل دائمًا
      if (vb == null) return -1;
      return dir * (vb - va) || a - b; // dir=1: الأعلى أولًا
    });
  } else if (dir < 0) idxs.reverse();
  return idxs;
}
function sortValue(i) {
  const d = model.data;
  if (ui.view === 'week') return weekTotal(d, ui.week, i);
  return finalTotal(d, i) ?? (formative(d, i) != null ? formative(d, i) : null);
}

function sortHeader(key, label, extraCls = '') {
  const active = ui.sort.key === key;
  const icon = active ? (ui.sort.dir === 1 ? (key === 'total' ? I.sortDown : I.sortUp) : (key === 'total' ? I.sortUp : I.sortDown)) : '';
  return `<button class="th-sort${active ? ' active' : ''}${extraCls}" type="button" data-sort="${key}">${label}${icon}</button>`;
}

function headSub(top, sub) { return `<span class="th-top">${top}</span>${sub ? `<span class="th-sub">${sub}</span>` : ''}`; }
// البنود بعد التحويل (السلوك ٥، المشاركة ١٠، التطبيق ٢٥) بترتيب التقارير
const convHeads = (firstAttr = '') => { const crit = criteriaLabels(); return REPORT_ORDER.map((k, j) => `<th scope="col"${j === 0 ? firstAttr : ''}>${headSub(esc(crit[k] || ''), '/' + ar(WEIGHTS[k]))}</th>`).join(''); };
const convCells = (conv, firstCls = '') => REPORT_ORDER.map((k, j) => cell(conv[k], WEIGHTS[k], (j === 0 ? firstCls : '') + '" data-k="c' + k)).join('');

function renderGrid() {
  const d = model.data;
  const n = model.names.length;
  const order = rowsOrder();
  const crit = criteriaLabels();
  const fins = finalsMeta();
  let head = '';
  let body = '';
  const numTh = `<th class="col-num sticky-a" scope="col">${sortHeader('num', tr('م'))}</th>`;
  const nameTh = `<th class="col-name sticky-b" scope="col">${sortHeader('name', tr('الاسم'))}</th>`;
  const stars = (i) => {
    if (ui.view === 'week') return (issueAt(d, ui.week, i) ? tr('<span class="issue-badge" title="تنبيه">!</span>') : '') + (starAt(d, ui.week, i) ? T`<span class="star-badge" title="نجمة تميّز">${I.star}</span>` : '');
    let n = 0; for (let w = 1; w <= ALL_WEEKS; w++) if (starAt(d, w, i)) n++;
    let k = 0; for (let w = 1; w <= ALL_WEEKS; w++) if (issueAt(d, w, i)) k++;
    return (k ? tr('<span class="issue-badge" title="تنبيه">!</span>') : '') + (n ? T`<span class="star-badge" title="نجوم التميّز">${I.star}${n > 1 ? `<small>${ar(n)}</small>` : ''}</span>` : '');
  };
  // كأس 🏆 للأكثر نجومًا (يظهر فقط إن كانت النجوم ظاهرة للطلاب)
  const top = topStars(d, n);
  const cup = (i) => (top.has(i) ? T`<span class="cup-badge" title="الأكثر نجومًا" role="img" aria-label="الأكثر نجومًا">🏆</span>` : '');
  const nameCell = (i) => `<td class="col-num sticky-a">${ar(i + 1)}</td><th class="col-name sticky-b" scope="row"><span class="name">${esc(model.names[i]) || '<span class="muted">—</span>'}</span>${stars(i)}${cup(i)}</th>`;

  if (ui.view === 'summary') {
    let wk = '';
    const cw = countedWeeks(d);
    for (let w = 1; w <= cw; w++) wk += `<th scope="col" class="c-week">${headSub(tr('أسبوع'), ar(w))}</th>`;
    head = `<tr>${numTh}${nameTh}${wk}
      ${convHeads(' class="c-sep"')}
      <th scope="col" class="c-strong">${headSub(tr('البنائي'), '/' + ar(FORM_MAX))}</th>
      ${fins.map((f, k) => `<th scope="col"${k === 0 ? ' class="c-sep"' : ''}>${headSub(esc(shortFinal(f.label)), '/' + ar(f.max))}</th>`).join('')}
      <th scope="col" class="c-total">${sortHeader('total', headSub(tr('المجموع'), '/' + ar(TOTAL_MAX)))}</th></tr>`;
    for (const i of order) {
      const s = studentSummary(d, i);
      body += `<tr data-idx="${i}">${nameCell(i)}${s.weeks.map((v, w) => (absentAt(d, w + 1, i) ? absCell('w' + (w + 1)) : cell(v, WEEK_MAX, '" data-k="w' + (w + 1)))).join('')}
        ${convCells(s.conv, ' c-sep')}${cell(s.formative, FORM_MAX, ' c-strong" data-k="fo')}
        ${s.fin.map((v, k) => cell(v, FIN_MAX[k], (k === 0 ? ' c-sep' : '') + '" data-k="f' + k)).join('')}
        ${totalCell(s.total, 'tt')}</tr>`;
    }
  } else if (ui.view === 'week') {
    const w = ui.week;
    const selAll = ui.editing && canEdit() ? T`<th scope="col" class="c-sel"><input type="checkbox" data-sel-all ${n && ui.sel.size === n ? 'checked' : ''} aria-label="تحديد الكل"></th>` : '';
    head = `<tr>${selAll}${numTh}${nameTh}${crit.map((c) => `<th scope="col" class="c-crit">${headSub(esc(c), '/' + ar(CONFIG.itemMax))}</th>`).join('')}
      <th scope="col" class="c-total">${sortHeader('total', headSub(tr('المجموع'), '/' + ar(WEEK_MAX)))}</th>${ui.editing && canEdit() ? tr('<th scope="col" class="c-tools">رصد</th>') : ''}</tr>`;
    for (const i of order) {
      const items = getItems(d, w, i);
      const t = weekTotal(d, w, i);
      const ed = ui.editing && canEdit();
      const selTd = ed ? T`<td class="c-sel"><input type="checkbox" data-sel="${i}" ${ui.sel.has(i) ? 'checked' : ''} aria-label="تحديد ${esc(model.names[i] || '')}"></td>` : '';
      const tools = ed ? T`<td class="c-tools"><button type="button" class="ed-btn" data-ed="full">كامل</button><button type="button" class="ed-btn ${absentAt(d, w, i) ? 'on abs' : ''}" data-ed="absent">${absentAt(d, w, i) ? tr('غائب ✓') : tr('غياب')}</button><button type="button" class="ed-btn star ${starAt(d, w, i) ? 'on' : ''}" data-ed="star" aria-label="نجمة">${I.star}</button><button type="button" class="ed-btn note ${issueAt(d, w, i) ? 'issue' : ''}" data-ed="note" aria-label="ملاحظة أو تنبيه">${issueAt(d, w, i) ? '<b>!</b>' : I.note}</button></td>` : '';
      body += absentAt(d, w, i)
        ? T`<tr data-idx="${i}" class="row-absent ${ui.sel.has(i) ? 'row-sel' : ''}">${selTd}${nameCell(i)}<td class="c-absent" colspan="${items.length}" data-k="ab">غائب</td>${totalCell(null, 'wt', WEEK_MAX)}${tools}</tr>` // الغائب: «—» لا «٠»
        : `<tr data-idx="${i}" class="${ui.sel.has(i) ? 'row-sel' : ''}">${selTd}${nameCell(i)}${items.map((v, k) => cell(v, CONFIG.itemMax, ' c-crit' + (ed ? ' editable' : '') + '" data-k="i' + k)).join('')}${totalCell(t, 'wt', WEEK_MAX)}${tools}</tr>`;
    }
  } else {
    head = `<tr>${numTh}${nameTh}
      ${convHeads('')}
      <th scope="col" class="c-strong">${headSub(tr('التقويم البنائي'), '/' + ar(FORM_MAX))}</th>
      ${fins.map((f, k) => `<th scope="col"${k === 0 ? ' class="c-sep"' : ''}>${headSub(esc(f.label), '/' + ar(f.max))}</th>`).join('')}
      <th scope="col" class="c-total">${sortHeader('total', headSub(tr('المجموع النهائي'), '/' + ar(TOTAL_MAX)))}</th></tr>`;
    for (const i of order) {
      const fin = getFin(d, i);
      body += `<tr data-idx="${i}">${nameCell(i)}${convCells(convertedCriteria(d, i), '')}
        ${cell(formative(d, i), FORM_MAX, ' c-strong" data-k="fo')}${fin.map((v, k) => cell(v, FIN_MAX[k], (k === 0 ? ' c-sep' : '') + (ui.editing && canEdit() ? ' editable' : '') + '" data-k="f' + k)).join('')}${totalCell(finalTotal(d, i), 'tt')}</tr>`;
    }
  }
  if (!n) body = T`<tr><td class="empty-row" colspan="30">لا يوجد طلاب في هذا الصف بعد.</td></tr>`;
  return `<table class="grid view-${ui.view}" aria-rowcount="${n}"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function issueAt(d, w, i) { return !!(d.weeks[String(w)] && d.weeks[String(w)].issue && d.weeks[String(w)].issue[i]); }
function starAt(d, w, i) { return !!(d.weeks[String(w)] && d.weeks[String(w)].star && d.weeks[String(w)].star[i]); }
// ===== الرصد من شاشة العرض (يقبله الجوال إن سمح المعلم) =====
const pending = new Map(); // oid → تعديل لم يؤكد الجوال استلامه بعد (في الذاكرة فقط)
let editSeq = 0;
ui.sel = new Set();
function canEdit() {
  if (presenting) return !!model; // من الإدارة: الرصد متاح دائمًا ويُحفظ في الجوال
  return !!(ui.allowEdit && ui.mode !== 'manage' && model && model.scope.kind === 'class');
}
function sendEdit(op) {
  if (presenting) { if (manageFrame && manageFrame.contentWindow) manageFrame.contentWindow.postMessage({ gfu: 'edit', op }, location.origin); return; }
  const oid = String(++editSeq) + '-' + Date.now().toString(36);
  pending.set(oid, op);
  if (link && ui.connState === 'connected') link.sendOp({ type: 'edit', oid, ...op });
  updatePending();
}
function resendPending() {
  if (!link || !pending.size) return;
  for (const [oid, op] of pending) link.sendOp({ type: 'edit', oid, ...op });
}
function updatePending() {
  const el = $('pending-ind');
  if (!el) return;
  el.hidden = !pending.size;
  el.textContent = pending.size ? T`⏳ ${ar(pending.size)} ${pending.size === 1 ? tr('تعديل') : tr('تعديلات')} بانتظار الجوال` : '';
}
setInterval(() => { if (pending.size && ui.connState === 'connected') resendPending(); }, 4000);

let popEl = null;
function closePop() { if (popEl) { popEl.remove(); popEl = null; } }
function openPop(td, i) {
  closePop();
  const k = td.dataset.k;
  const isFin = k.startsWith('f');
  const idx = Number(k.slice(1));
  const max = isFin ? FIN_MAX[idx] : CONFIG.itemMax;
  const label = isFin ? (finalsMeta()[idx]?.label || '') : (criteriaLabels()[idx] || '');
  popEl = document.createElement('div');
  popEl.className = 'edit-pop';
  popEl.setAttribute('role', 'dialog');
  const name = model.names[i] || T`طالب ${ar(i + 1)}`;
  if (isFin) {
    popEl.innerHTML = T`<div class="pop-head"><b>${esc(label)}</b><span class="muted">${esc(name)} — من ${ar(max)}</span></div>
      <input class="pop-input" type="text" inputmode="decimal" autocomplete="off" aria-label="${esc(label)}">
      <span class="pop-err" hidden></span>
      <div class="pop-actions"><button type="button" class="btn primary" data-pv="save">حفظ</button><button type="button" class="btn" data-pv="clear">مسح</button><button type="button" class="btn ghost" data-pv="close">إلغاء</button></div>`;
  } else {
    const vals = []; for (let x = max * 2; x >= 0; x--) vals.push(x / 2);
    popEl.innerHTML = T`<div class="pop-head"><b>${esc(label)}</b><span class="muted">${esc(name)} — الأسبوع ${ar(ui.week)}</span></div>
      <div class="pop-grid">${vals.map((v) => `<button type="button" class="pv${Number.isInteger(v) ? ' int' : ''}" data-pv="${v}">${ar(v)}</button>`).join('')}</div>
      <div class="pop-actions"><button type="button" class="btn" data-pv="clear">مسح</button><button type="button" class="btn ghost" data-pv="close">إلغاء</button></div>`;
  }
  document.body.appendChild(popEl);
  const r = td.getBoundingClientRect();
  const pw = popEl.offsetWidth; const ph = popEl.offsetHeight;
  popEl.style.top = Math.min(window.innerHeight - ph - 10, r.bottom + 6) + 'px';
  popEl.style.left = Math.max(10, Math.min(window.innerWidth - pw - 10, r.left + r.width / 2 - pw / 2)) + 'px';
  const inp = popEl.querySelector('.pop-input');
  if (inp) inp.focus(); else popEl.querySelector('.pv')?.focus();
  const submit = (raw) => {
    let value = null;
    if (raw != null) {
      const n = Number(String(raw).replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[،٫,]/g, '.'));
      if (!Number.isFinite(n) || n < 0 || n > max) { const e = popEl.querySelector('.pop-err'); if (e) { e.hidden = false; e.textContent = n > max ? T`أكبر من ${ar(max)}` : tr('ليست رقمًا'); } return; }
      value = n;
    }
    if (isFin) sendEdit({ kind: 'fin', idx: i, k: idx, value });
    else sendEdit({ kind: 'item', week: ui.week, idx: i, k: SLOT_OF[idx], value }); // k = خانة التخزين [b, t, a, p]
    closePop();
  };
  popEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pv]');
    if (!b) return;
    const v = b.dataset.pv;
    if (v === 'close') return closePop();
    if (v === 'clear') return submit(null);
    if (v === 'save') return submit(inp.value.trim() || null);
    submit(v);
  });
  if (inp) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(inp.value.trim() || null); if (e.key === 'Escape') closePop(); });
}
// إجراء على كل الطلاب المحددين
function runBulk(kind, anchor) {
  const idxs = [...ui.sel].sort((a, b) => a - b);
  const w = ui.week; const d = model.data;
  if (kind === 'clear') { ui.sel.clear(); render(); return; }
  if (!idxs.length) return;
  if (kind === 'full') idxs.forEach((i) => sendEdit({ kind: 'full', week: w, idx: i }));
  else if (kind === 'absent') idxs.forEach((i) => sendEdit({ kind: 'absent', week: w, idx: i, on: true }));
  else if (kind === 'present') idxs.forEach((i) => { if (absentAt(d, w, i)) sendEdit({ kind: 'absent', week: w, idx: i, on: false }); });
  else if (kind === 'star') { const allOn = idxs.every((i) => starAt(d, w, i)); idxs.forEach((i) => sendEdit({ kind: 'star', week: w, idx: i, on: !allOn })); }
  else if (kind === 'note') { openNotePop(anchor, idxs); return; }
  else if (kind === 'item') { openBulkItemPop(anchor, idxs); return; }
  toast(T`طُبّق على ${ar(idxs.length)} طالب`);
}
// درجة بند واحد لكل المحددين (مثلًا سلوك ٤)
function openBulkItemPop(anchor, idxs) {
  closePop();
  const crit = criteriaLabels();
  let k = 0;
  popEl = document.createElement('div');
  popEl.className = 'edit-pop';
  popEl.setAttribute('role', 'dialog');
  const vals = []; for (let x = CONFIG.itemMax * 2; x >= 0; x--) vals.push(x / 2);
  const paint = () => {
    popEl.innerHTML = T`<div class="pop-head"><b>درجة بند لـ ${ar(idxs.length)} طالب</b><span class="muted">الأسبوع ${ar(ui.week)}</span></div>
      <div class="pop-tabs">${crit.map((c, j) => `<button type="button" class="ed-btn ${j === k ? 'on' : ''}" data-pk="${j}">${esc(c)}</button>`).join('')}</div>
      <div class="pop-grid">${vals.map((v) => `<button type="button" class="pv${Number.isInteger(v) ? ' int' : ''}" data-pv="${v}">${ar(v)}</button>`).join('')}</div>
      <div class="pop-actions"><button type="button" class="btn ghost" data-pv="close">إلغاء</button></div>`;
  };
  paint();
  document.body.appendChild(popEl);
  const r = anchor.getBoundingClientRect();
  popEl.style.top = Math.min(window.innerHeight - popEl.offsetHeight - 10, r.bottom + 6) + 'px';
  popEl.style.left = Math.max(10, Math.min(window.innerWidth - popEl.offsetWidth - 10, r.left)) + 'px';
  popEl.addEventListener('click', (e) => {
    const t = e.target.closest('[data-pk]');
    if (t) { k = Number(t.dataset.pk); paint(); return; }
    const b = e.target.closest('[data-pv]');
    if (!b) return;
    if (b.dataset.pv === 'close') return closePop();
    const value = Number(b.dataset.pv);
    idxs.forEach((i) => { if (!absentAt(model.data, ui.week, i)) sendEdit({ kind: 'item', week: ui.week, idx: i, k: SLOT_OF[k], value }); });
    closePop();
    toast(T`${crit[k]} ${ar(value)} لـ ${ar(idxs.length)} طالب`);
  });
}

function openNotePop(anchor, i) {
  closePop();
  const w = ui.week;
  const list = Array.isArray(i) ? i : [i];
  const has = list.length === 1 && issueAt(model.data, w, list[0]);
  const name = list.length === 1 ? (model.names[list[0]] || T`طالب ${ar(list[0] + 1)}`) : T`${ar(list.length)} طلاب`;
  popEl = document.createElement('div');
  popEl.className = 'edit-pop';
  popEl.setAttribute('role', 'dialog');
  popEl.innerHTML = T`<div class="pop-head"><b>ملاحظة على ${esc(name)}</b><span class="muted">تُحفظ في جوال المعلم — لا تظهر على هذه الشاشة</span></div>
    <textarea class="pop-text" maxlength="500" rows="3" placeholder="اكتب الملاحظة…"></textarea>
    <label class="pop-check"><input type="checkbox" class="pop-issue" ${has ? 'checked' : ''}> تنبيه في الأسبوع ${ar(w)}</label>
    <div class="pop-actions"><button type="button" class="btn primary" data-pv="save">حفظ</button><button type="button" class="btn ghost" data-pv="close">إلغاء</button></div>`;
  document.body.appendChild(popEl);
  const r = anchor.getBoundingClientRect();
  popEl.style.top = Math.min(window.innerHeight - popEl.offsetHeight - 10, r.bottom + 6) + 'px';
  popEl.style.left = Math.max(10, Math.min(window.innerWidth - popEl.offsetWidth - 10, r.left - popEl.offsetWidth / 2)) + 'px';
  popEl.querySelector('.pop-text').focus();
  popEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pv]');
    if (!b) return;
    if (b.dataset.pv === 'close') return closePop();
    const text = popEl.querySelector('.pop-text').value.trim();
    const issue = popEl.querySelector('.pop-issue').checked;
    for (const j of list) {
      if (text || (issue && !has)) sendEdit({ kind: 'note', week: w, idx: j, text, issue });
      if (has && !issue) sendEdit({ kind: 'issue-off', week: w, idx: j });
    }
    closePop();
    toast(issue && !ui.showIssues ? T`حُفظ التنبيه في الجوال — علامة التنبيه مخفية عن الشاشة (فعّلها من ${presenting ? tr('زر «التنبيهات» أعلاه') : tr('الجوال: «علامات التنبيه»')})` : tr('حُفظت الملاحظة في الجوال ✓'));
  });
}
document.addEventListener('mousedown', (e) => { if (popEl && !popEl.contains(e.target) && !e.target.closest('td.editable') && !e.target.closest('[data-ed="note"]')) closePop(); });

// ===== الرجوع التلقائي =====
// تعديلات الكمبيوتر أثناء غياب الجوال (في الذاكرة فقط — تُمسح بإغلاق الصفحة). نحتفظ بآخر نسخة لكل صف.
const outbox = new Map();
let freshState = ''; // بعد إرسال التعديلات: نتجاهل بيانات الجوال القديمة حتى تصل النسخة المحدثة
function afterFlush() { freshState = 'flushed'; setTimeout(() => { if (link) { freshState = 'wanted'; link.requestData(); } }, 900); }
const opKey = (m) => (m.type === 'put-grades' || m.type === 'del-grades' ? 'g:' + m.id : m.type);
function queueOp(m) {
  if (m.type === 'del-grades') outbox.delete('g:' + m.id);
  outbox.set(opKey(m), m);
  paintOutbox();
}
function flushOutbox() {
  if (!outbox.size || !link || ui.connState !== 'connected') return false;
  // الصفوف أولًا (صف جديد قبل درجاته)، ثم الإعدادات، ثم الدرجات
  const order = (m) => (m.type === 'put-classes' ? 0 : m.type === 'put-settings' ? 1 : 2);
  const list = [...outbox.values()].sort((a, b) => order(a) - order(b));
  for (const m of list) { if (!link.sendOp(m)) return false; outbox.delete(opKey(m)); }
  paintOutbox();
  return true;
}
function paintOutbox() {
  const el = $('soft-count');
  if (el) { el.hidden = !outbox.size; el.textContent = outbox.size ? T`${ar(outbox.size)} تعديل بانتظار الجوال` : ''; }
}
window.addEventListener('beforeunload', (e) => { if (outbox.size) { e.preventDefault(); e.returnValue = ''; } });

function setSoftPause(on) {
  ui.paused = on;
  $('soft-pause').hidden = !on;
  paintOutbox();
  $('screen-manage').classList.toggle('paused', on);
}
let resumeCode = '';
let resumeShort = '';
let mqrTimer = 0;
function paintResumeQR() {
  clearInterval(mqrTimer);
  if (!resumeCode) return;
  const fr = splitFrames(resumeCode, FRAME_MAX);
  let i = 0;
  const draw = () => { renderQR($('mqr-canvas'), fr[i], { size: 420, dark: '#111827', light: '#ffffff' }); i = (i + 1) % fr.length; };
  draw();
  if (fr.length > 1) mqrTimer = setInterval(draw, 900);
  $('mqr-short').hidden = !resumeShort;
  $('sc-reveal2').hidden = true; $('btn-show-code2').hidden = false;
  $('mqr-short-val').textContent = resumeShort;
}
async function autoResume() {
  const old = link;
  const room = old && old.room;
  if (!room) return;
  setSoftPause(true);
  link = makeLink();
  if (E2E && window.__e2e) window.__e2e.link = link;
  try { old.stopRelay && old.stopRelay(); old.closeQuiet ? old.closeQuiet() : old.stop(); } catch { /* */ }
  try {
    const code = await link.createOffer({ room, publish: true });
    resumeCode = code;
    $('btn-soft-qr').hidden = false;
    // رمز قصير أيضًا لنفس الرمز (للجوال بلا كاميرا)
    resumeShort = '';
    if (relaySupported() && (!E2E || params.has('short'))) {
      const sc = newShortCode();
      resumeShort = fmtShortCode(sc);
      shortRoom(sc).then((r) => publishShort(r, code)).catch(() => {});
    }
    if (!$('modal-qr').hidden) paintResumeQR();
  } catch {
    setSoftPause(false);
    showBanner(false);
  }
}

// ===== وضع الإدارة: التطبيق الكامل داخل إطار، والجوال هو مصدر البيانات =====
function openManage() {
  if (!manageFrame) {
    manageFrame = document.createElement('iframe');
    manageFrame.src = 'index.html?remote=1&lang=' + curLang();
    manageFrame.title = tr('إدارة التطبيق');
    manageFrame.className = 'manage-frame';
    $('screen-manage').innerHTML = '';
    $('screen-manage').appendChild(manageFrame);
  }
  if (!presenting) setScreen('manage');
}
function toFrame(msg) {
  if (manageFrame && manageFrame.contentWindow) manageFrame.contentWindow.postMessage({ gfu: 'phone', msg }, location.origin);
}
function applyMirror(m) {
  if (!mirror) return;
  if (m.type === 'put-classes' && Array.isArray(m.classes)) mirror.classes = m.classes;
  if (m.type === 'put-grades' && m.id) mirror.grades[m.id] = m.data;
  if (m.type === 'del-grades' && m.id) delete mirror.grades[m.id];
  if (m.type === 'put-settings' && m.settings) mirror.settings = { ...mirror.settings, ...m.settings };
}
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !manageFrame || e.source !== manageFrame.contentWindow) return;
  const d = e.data;
  if (!d || typeof d !== 'object') return;
  if (d.gfu === 'ready') { if (mirror) toFrame({ type: 'state', ...mirror }); hostSync(); return; }
  if (d.gfu === 'cmd') { if (d.cmd === 'full') toggleFull(); else if (d.cmd === 'disconnect') disconnect(); return; }
  if (d.gfu === 'op' && d.msg) {
    applyMirror(d.msg);
    // الجوال متصل: يُرسل فورًا. غائب (قفل الشاشة/تطبيق آخر): ينتظر ويُرسل عند رجوعه
    if (!(link && ui.connState === 'connected' && !outbox.size && link.sendOp(d.msg))) queueOp(d.msg);
    return;
  }
  if (d.gfu === 'present') {
    // عرض للطلاب من وضع الإدارة: بيانات العرض فقط (بلا ملاحظات)
    const was = presenting && model;
    presenting = true;
    const names = Array.isArray(d.names) ? d.names.map((x) => String(x ?? '').slice(0, 120)) : [];
    model = { names, data: sanitizeData(d.data), scope: { kind: 'class' }, hideNames: !!d.hideNames };
    hello = { ...(hello || {}), classLabel: String(d.label || '').slice(0, 120) };
    const o = d.opts || {};
    ui.popts = { stars: o.stars !== false, issues: o.issues === true, hide: o.hide === true };
    ui.showIssues = ui.popts.issues;
    if (d.first || !was) {
      prevCells = null; closeDrawer(); ui.sel = new Set();
      if (Number.isInteger(d.week) && isWeek(d.week)) { ui.view = 'week'; ui.week = d.week; }
    }
    renderHeader();
    if (ui.screen !== 'live') setScreen('live');
    render(!(d.first || !was));
    return;
  }
});
function backToManage() {
  presenting = false;
  model = null;
  ui.editing = false; ui.sel = new Set(); closePop();
  toFrame({ type: 'unpresent' });
  setScreen('manage');
}

function absentAt(d, w, i) { return !!(d.weeks[String(w)] && d.weeks[String(w)].abs && d.weeks[String(w)].abs[i]); }
function absCell(k) { return T`<td class="num c-absent" data-k="${k}" title="غائب">غ</td>`; }

function totalCell(v, k, max = TOTAL_MAX) {
  const cls = v == null ? 'missing' : v >= max ? 'complete full' : 'complete';
  return `<td class="num c-total ${cls}" data-k="${k}"><span class="total-chip">${fmt(v)}</span></td>`;
}

function shortFinal(label) {
  return String(label).replace('المشروع الأول', 'المشروع 1').replace('المشروع الثاني', 'المشروع 2').replace('الاختبار العملي', 'العملي');
}

function stats() {
  const d = model.data;
  const n = model.names.length;
  const p = progress(d, n);
  let sum = 0, cnt = 0;
  for (let i = 0; i < n; i++) { const t = finalTotal(d, i); if (t != null) { sum += t; cnt++; } }
  return { n, ratio: p.ratio, avg: cnt ? sum / cnt : null, complete: cnt };
}

function renderSidebar() {
  renderPodium();
  const s = stats();
  const pct = Math.round(s.ratio * 100);
  $('stats').innerHTML = T`
    <div class="stat"><span class="stat-icon">${I.users}</span><span class="stat-label">عدد الطلاب</span><strong class="stat-val" data-stat="n">${ar(s.n)}</strong></div>
    <div class="stat"><span class="stat-icon">${I.pie}</span><span class="stat-label">نسبة الاكتمال</span><strong class="stat-val" data-stat="ratio">${ar(pct)}%</strong>
      <span class="meter" aria-hidden="true"><span style="inline-size:${pct}%"></span></span></div>
    <div class="stat"><span class="stat-icon">${I.avg}</span><span class="stat-label">متوسط المجموع</span><strong class="stat-val" data-stat="avg">${fmt(s.avg == null ? null : round2(s.avg))}<small> / ${ar(TOTAL_MAX)}</small></strong></div>
    <div class="stat"><span class="stat-icon">${I.check}</span><span class="stat-label">اكتمل مجموعهم</span><strong class="stat-val" data-stat="done">${ar(s.complete)}<small> من ${ar(s.n)}</small></strong></div>`;

  const d = model.data;
  let weeks = '';
  for (let w = 1; w <= ALL_WEEKS; w++) {
    const rem = weekRemaining(d, w, s.n);
    const state = s.n && rem === 0 ? 'done' : rem < s.n ? 'part' : 'none';
    const active = ui.view === 'week' && ui.week === w;
    weeks += `<button type="button" class="wk ${state}${active ? ' active' : ''}${w > WEEKS ? ' extra' : ''}" data-week="${w}" aria-pressed="${active}" title="${state === 'done' ? tr('مكتمل') : state === 'part' ? T`متبقٍ ${ar(rem)}` : tr('لم يُرصد')}">${ar(w)}</button>`;
  }
  $('views').innerHTML = T`
    <span class="nav-title">طريقة العرض</span>
    <button type="button" class="nav-item${ui.view === 'summary' ? ' active' : ''}" data-view="summary" aria-pressed="${ui.view === 'summary'}">${I.table}<span>الملخص</span></button>
    <div class="nav-item static${ui.view === 'week' ? ' active' : ''}">${I.calendar}<span>أسبوع</span>
      <span class="nav-hint">${ui.view === 'week' ? ar(ui.week) : ''}</span></div>
    <div class="weeks" role="group" aria-label="اختيار الأسبوع">${weeks}</div>
    <button type="button" class="nav-item${ui.view === 'fin' ? ' active' : ''}" data-view="fin" aria-pressed="${ui.view === 'fin'}">${I.award}<span>الدرجات النهائية</span></button>
    <div class="legend">
      <span><i class="lg done"></i>أسبوع مكتمل</span><span><i class="lg part"></i>جزئي</span><span><i class="lg none"></i>لم يُرصد</span>
    </div>`;
}

function renderToolbar() {
  let title = '', sub = '';
  if (ui.view === 'summary') { title = tr('ملخص الدرجات'); sub = T`مجموع كل أسبوع من ${ar(WEEK_MAX)} · السلوك والمشاركة والتطبيق · التقويم البنائي · الدرجات النهائية`; }
  else if (ui.view === 'week') {
    const meta = getWeekMeta(model.data, ui.week);
    title = T`الأسبوع ${ar(ui.week)}`;
    sub = [ui.week > countedWeeks(model.data) ? T`<span class="tb-chip extra">أسبوع إضافي — يدخل في المجموع إذا رُصد</span>` : '', meta.date ? `<span class="tb-chip">${I.calendar}<span data-meta="date">${esc(fmtDate(meta.date))}</span></span>` : '', meta.lesson ? `<span class="tb-lesson" data-meta="lesson">${esc(meta.lesson)}</span>` : ''].filter(Boolean).join('') || tr('<span class="muted">لم يُحدَّد التاريخ أو الدرس بعد</span>');
  } else { title = tr('الدرجات النهائية'); sub = T`التقويم البنائي من ${ar(FORM_MAX)} + المشاريع والاختبار العملي = ${ar(TOTAL_MAX)}`; }
  const sorts = [['num', tr('الترتيب')], ['name', tr('الاسم')], ['total', tr('المجموع')]];
  const editBtn = canEdit() ? `<button type="button" class="btn ${ui.editing ? 'primary' : ''} edit-toggle" data-edit-toggle aria-pressed="${ui.editing}">${ui.editing ? I.check + ' ' + esc(tr('إنهاء الرصد')) : I.edit + ' ' + esc(tr('وضع الرصد'))}</button>` : '';
  const bulk = ui.editing && canEdit() && ui.view === 'week' && ui.sel.size ? T`<div class="bulk-bar" role="toolbar" aria-label="إجراءات للمحددين">
      <strong>${ar(ui.sel.size)} محدد</strong>
      <button type="button" class="ed-btn" data-bulk="full">كامل</button>
      <button type="button" class="ed-btn" data-bulk="absent">غياب</button>
      <button type="button" class="ed-btn" data-bulk="present">إلغاء الغياب</button>
      <button type="button" class="ed-btn star" data-bulk="star">${I.star} نجمة</button>
      <button type="button" class="ed-btn" data-bulk="note">${I.note} ملاحظة / تنبيه</button>
      <button type="button" class="ed-btn" data-bulk="item">درجة بند…</button>
      <button type="button" class="ed-btn ghost" data-bulk="clear">إلغاء التحديد</button>
    </div>` : '';
  const po = ui.popts || {};
  const optBtn = (key, on, txt) => `<button type="button" class="ed-btn opt-btn ${on ? 'on' : ''}" data-popt="${key}" aria-pressed="${on}">${txt}</button>`;
  const opts = presenting ? T`<div class="present-opts" role="group" aria-label="ما يظهر للطلاب">${optBtn('liveShowStars', po.stars, I.star + ' ' + esc(tr('النجوم')))}${optBtn('liveShowIssues', po.issues, tr('<b class="ex">!</b> التنبيهات'))}${optBtn('hide', po.hide, tr('إخفاء الأسماء'))}</div>` : '';
  $('toolbar').innerHTML = T`
    <div class="tb-title"><h1>${title}</h1><div class="tb-sub">${sub}</div></div>
    <span class="pending-ind" id="pending-ind" hidden></span>${opts}${editBtn}${bulk}
    <div class="seg" role="group" aria-label="ترتيب الصفوف"><span class="seg-label">ترتيب حسب</span>${sorts.map(([k, l]) => `<button type="button" data-sort="${k}" class="${ui.sort.key === k ? 'active' : ''}" aria-pressed="${ui.sort.key === k}">${l}</button>`).join('')}</div>`;
}

let prevCells = null;
function snapshotCells(root) {
  const m = new Map();
  root.querySelectorAll('tr[data-idx] [data-k]').forEach((td) => m.set(td.closest('tr').dataset.idx + ':' + td.dataset.k, td.textContent));
  return m;
}
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function render(flash = false) {
  if (!model) { renderEmptyWaiting(); return; }
  renderHeader();
  if (isSolo()) { setScreen('solo'); renderSolo(flash); return; }
  if (ui.screen !== 'live') setScreen('live');
  renderSidebar();
  renderToolbar();
  const wrap = $('grid-wrap');
  const before = flash ? snapshotCells(wrap) : null;
  const scroll = [wrap.scrollTop, wrap.scrollLeft];
  wrap.innerHTML = renderGrid();
  wrap.scrollTop = scroll[0]; wrap.scrollLeft = scroll[1];
  if (before && before.size) flashChanged(wrap, before);
  if (ui.drawerIdx != null) openDrawer(ui.drawerIdx, true);
  checkCelebrate(flash);
}

function flashChanged(root, before) {
  root.querySelectorAll('tr[data-idx] [data-k]').forEach((td) => {
    const k = td.closest('tr').dataset.idx + ':' + td.dataset.k;
    if (before.has(k) && before.get(k) !== td.textContent) {
      td.classList.add('flash');
      setTimeout(() => td.classList.remove('flash'), reduceMotion.matches ? 1200 : 1400);
    }
  });
}

// ===== حماس الطلاب: احتفال بالنجمة الجديدة أو انتقال الكأس، ومنصة الأكثر نجومًا =====
// تعمل على البيانات الظاهرة فقط: إن أخفى المعلم النجوم أو الأسماء عن الطلاب فلا نجوم/أسماء هنا أصلًا
function starCounts(d, n) {
  return Array.from({ length: n }, (_, i) => { let k = 0; for (let w = 1; w <= ALL_WEEKS; w++) if (starAt(d, w, i)) k++; return k; });
}
let celebBase = null; // {key, counts, top} — آخر حالة رأيناها لهذا الصف
function checkCelebrate(flash) {
  if (!model || isSolo()) { celebBase = null; return; }
  const n = model.names.length;
  const key = (hello?.classLabel || '') + ':' + n;
  const counts = starCounts(model.data, n);
  const top = topStars(model.data, n);
  const prev = celebBase && celebBase.key === key ? celebBase : null;
  celebBase = { key, counts, top };
  if (!prev || !flash) return; // أول عرض للصف: بلا احتفال
  const gained = counts.flatMap((c, i) => (c > prev.counts[i] ? [i] : []));
  const newTop = gained.filter((i) => top.has(i) && !prev.top.has(i));
  if (newTop.length) celebrate(newTop[0], 'cup');
  else if (gained.length) celebrate(gained[0], 'star');
}
let celebTimer = null;
function celebrate(i, kind) {
  document.getElementById('celebrate')?.remove();
  clearTimeout(celebTimer);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const colors = ['#f5b301', '#ff5d5d', '#3ecf8e', '#f97316', '#c77dff'];
  const conf = reduce ? '' : Array.from({ length: 60 }, (_, k) => `<i style="--x:${(Math.random() * 100).toFixed(1)}vw;--d:${(Math.random() * 0.7).toFixed(2)}s;--r:${Math.floor(Math.random() * 360)}deg;--c:${colors[k % colors.length]}"></i>`).join('');
  const el = document.createElement('div');
  el.id = 'celebrate'; el.className = 'celebrate ' + kind;
  el.setAttribute('role', 'status');
  el.innerHTML = `<div class="confetti" aria-hidden="true">${conf}</div><div class="celebrate-card"><div class="celebrate-icon" aria-hidden="true">${kind === 'cup' ? '🏆' : '⭐'}</div><b>${esc(model.names[i] || T`طالب ${ar(i + 1)}`)}</b><span>${kind === 'cup' ? tr('صار الأكثر نجومًا!') : tr('نجمة تميّز!')}</span></div>`;
  el.addEventListener('click', () => el.remove());
  document.body.appendChild(el);
  celebTimer = setTimeout(() => el.remove(), 4200);
}
// منصة الأوائل: أعلى ٣ بالنجوم (المتعادلون بنفس الميدالية)
function renderPodium() {
  const box = $('podium');
  if (!box) return;
  const n = model.names.length;
  const counts = starCounts(model.data, n);
  const order = counts.map((c, i) => [c, i]).filter(([c]) => c > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, 3);
  box.hidden = !order.length;
  if (!order.length) { box.innerHTML = ''; return; }
  const medal = ['🥇', '🥈', '🥉'];
  let rank = 0; let last = null;
  const rows = order.map(([c, i], k) => {
    if (c !== last) { rank = k; last = c; }
    return `<li class="pod-${rank + 1}"><span class="pod-medal" aria-hidden="true">${medal[rank]}</span><span class="pod-name">${esc(model.names[i] || T`طالب ${ar(i + 1)}`)}</span><span class="pod-n num">${I.star}${ar(c)}</span></li>`;
  }).join('');
  box.innerHTML = T`<div class="pod-title">الأكثر نجومًا</div><ol class="pod-list">${rows}</ol>`;
}

function renderEmptyWaiting() {
  if (ui.screen === 'pair') return;
  $('stats').innerHTML = '';
  $('views').innerHTML = '';
  $('toolbar').innerHTML = '';
  $('grid-wrap').innerHTML = ui.ended ? '' : ui.waitError
    ? T`<div class="waiting error"><strong>${ui.waitError === 'render' ? tr('تعذّر عرض البيانات') : tr('لم تصل البيانات من الجوال')}</strong><span>${ui.waitError === 'render' ? tr('حدّث صفحة العرض (F5) ثم أعد الاتصال.') : tr('تأكد أن شاشة «العرض» مفتوحة في الجوال وأنه على نفس الشبكة، ثم أعد الاتصال.')}</span><button class="btn primary" type="button" id="btn-wait-reconnect">إعادة الاتصال</button></div>`
    : T`<div class="waiting"><span class="spinner" aria-hidden="true"></span><strong>تم الاتصال</strong><span>جارٍ استلام الدرجات من الجوال…</span></div>`;
  const wr = document.getElementById('btn-wait-reconnect');
  if (wr) wr.addEventListener('click', () => $('btn-reconnect').click());
}

function renderEnded() {
  $('grid-wrap').innerHTML = T`<div class="waiting ended"><span class="ended-icon">${I.unlink}</span><strong>انتهت المشاركة</strong><span>لا توجد أي بيانات محفوظة على هذا الكمبيوتر.</span></div>`;
}

// ---------- تفاصيل الطالب ----------
function studentDetail(i, big = false) {
  const d = model.data;
  const s = studentSummary(d, i);
  const crit = criteriaLabels();
  const fins = finalsMeta();
  let rows = '';
  for (let w = 1; w <= ALL_WEEKS; w++) {
    const items = getItems(d, w, i);
    if (w > s.cw && !absentAt(d, w, i) && items.every((v) => v == null)) continue; // بعد الأسابيع المحسوبة: إن رُصد فيه شيء فقط
    const meta = getWeekMeta(d, w);
    rows += T`<tr><th scope="row"><span class="wk-n">أسبوع ${ar(w)}</span>${meta.date ? `<span class="wk-d">${esc(fmtDate(meta.date, true))}</span>` : ''}</th>
      ${absentAt(d, w, i) ? T`<td class="c-absent" colspan="${items.length}">غائب</td>` : items.map((v, k) => cell(v, CONFIG.itemMax, '" data-k="w' + w + 'i' + k)).join('')}${totalCell(absentAt(d, w, i) ? null : weekTotal(d, w, i), 'w' + w + 't', WEEK_MAX)}</tr>`;
  }
  const tile = (label, v, max, k, strong = false) => T`<div class="tile${strong ? ' strong' : ''}${v != null && v >= max ? ' full' : ''}" data-k="${k}"><span class="tile-label">${esc(label)}</span><strong>${fmt(v)}</strong><span class="tile-max">من ${ar(max)}</span></div>`;
  const total = s.total;
  return T`
    <div class="detail ${big ? 'big' : ''}" data-idx="${i}">
      <div class="detail-head">
        <span class="avatar" aria-hidden="true">${ar(i + 1)}</span>
        <div><h2 id="drawer-title">${esc(model.names[i]) || tr('طالب')}</h2>
        <span class="muted">${hello?.classLabel ? T`الصف ${bdi(hello.classLabel)}` : ''}${hello?.subject ? ' · ' + esc(hello.subject) : ''}</span></div>
      </div>
      <div class="total-banner ${total == null ? 'pending' : 'done'}" data-k="tt">
        <span>المجموع النهائي</span>
        <strong>${total == null ? tr('لم يكتمل بعد') : T`${fmt(total)} <small>من ${ar(TOTAL_MAX)}</small>`}</strong>
      </div>
      <div class="detail-body">
        <section class="detail-weeks">
          <h3>درجات الأسابيع</h3>
          <table class="mini">
            <thead><tr><th scope="col">الأسبوع</th>${crit.map((c) => `<th scope="col">${esc(c)}<span class="th-sub">/${ar(CONFIG.itemMax)}</span></th>`).join('')}<th scope="col">المجموع<span class="th-sub">/${ar(WEEK_MAX)}</span></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </section>
        <section class="detail-side">
          <h3>التقويم البنائي</h3>
          <div class="tiles">${REPORT_ORDER.map((k) => tile(crit[k] || '', s.conv[k], WEIGHTS[k], 'c' + k)).join('')}${tile(tr('التقويم البنائي'), s.formative, FORM_MAX, 'fo', true)}</div>
          <h3>الدرجات النهائية</h3>
          <div class="tiles">${fins.map((f, k) => tile(f.label, s.fin[k], f.max, 'f' + k)).join('')}</div>
        </section>
      </div>
    </div>`;
}

function openDrawer(i, refresh = false) {
  if (!model || !isIdx(i, model.names.length)) return;
  const dr = $('drawer');
  const before = refresh ? snapshotDetail(dr) : null;
  ui.drawerIdx = i;
  dr.innerHTML = T`<button class="btn ghost icon-only drawer-close" type="button" data-close-drawer aria-label="إغلاق">${I.close}</button>${studentDetail(i)}`;
  if (before) flashDetail(dr, before);
  if (dr.hidden) {
    dr.hidden = false;
    $('drawer-backdrop').hidden = false;
    requestAnimationFrame(() => { dr.classList.add('open'); $('drawer-backdrop').classList.add('open'); });
    dr.querySelector('[data-close-drawer]').focus();
  }
}
function closeDrawer() {
  ui.drawerIdx = null;
  const dr = $('drawer');
  dr.classList.remove('open');
  $('drawer-backdrop').classList.remove('open');
  dr.hidden = true;
  $('drawer-backdrop').hidden = true;
  dr.innerHTML = '';
}
function snapshotDetail(root) {
  const m = new Map();
  root.querySelectorAll('[data-k]').forEach((el) => m.set(el.dataset.k, el.textContent));
  return m;
}
function flashDetail(root, before) {
  root.querySelectorAll('[data-k]').forEach((el) => {
    if (before.has(el.dataset.k) && before.get(el.dataset.k) !== el.textContent) {
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1400);
    }
  });
}

function renderSolo(flash) {
  const root = $('screen-solo');
  const before = flash ? snapshotDetail(root) : null;
  root.innerHTML = studentDetail(model.scope.idx, true);
  if (before) flashDetail(root, before);
}

// ---------- النوافذ ----------
function openModal(id) {
  closeModals();
  const m = $(id);
  m.hidden = false;
  requestAnimationFrame(() => m.classList.add('open'));
}
function closeModals() {
  clearInterval(mqrTimer);
  for (const id of ['modal-qr']) {
    const m = $(id);
    m.classList.remove('open');
    m.hidden = true;
  }
}

function disconnect() {
  if (link) link.stop();
  link = null;
  backToPairing();
}

// ---------- الأحداث ----------
function bind() {
  $('btn-soft-qr').addEventListener('click', () => { openModal('modal-qr'); paintResumeQR(); });
  // تسجيل الدخول بالحساب (معلمو الآيفون): النافذة فوق صفحة الربط، وننتقل للتطبيق فقط بعد دخول صحيح
  if (!CLOUD) $('btn-account').hidden = true;
  $('btn-account').addEventListener('click', () => showLogin(true));
  $('lg-qr').addEventListener('click', () => showLogin(false));
  $('lg-lang').addEventListener('click', () => switchViewLang(curLang() === 'en' ? 'ar' : 'en'));
  $('lg-theme').addEventListener('click', () => { ui.theme = effectiveTheme() === 'dark' ? 'light' : 'dark'; applyTheme(); });
  $('lg-eye').addEventListener('click', () => {
    const p = $('lg-p'); const show = p.type === 'password'; p.type = show ? 'text' : 'password';
    const b = $('lg-eye'); b.setAttribute('aria-pressed', String(show));
    const lbl = show ? tr('إخفاء كلمة السر') : tr('إظهار كلمة السر'); b.setAttribute('aria-label', lbl); b.title = lbl;
  });
  $('lg-forgot').addEventListener('click', () => { const h = $('lg-hint'); h.hidden = !h.hidden; $('lg-forgot').setAttribute('aria-expanded', String(!h.hidden)); });
  $('login-form').addEventListener('input', () => { if (!$('lg-err').hidden) { $('lg-err').hidden = true; $('login-form').classList.remove('bad'); } });
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = (m) => { const c = $('login-form'); $('lg-err').textContent = m; $('lg-err').hidden = false; c.classList.add('bad'); c.classList.remove('shake'); void c.offsetWidth; c.classList.add('shake'); };
    const user = $('lg-u').value; const pass = $('lg-p').value;
    if (!user.trim() || !pass) return err(tr('اكتب اسم المستخدم وكلمة السر.'));
    if (!USER_RE.test(normUser(user))) return err(tr('اسم المستخدم: أحرف إنجليزية صغيرة وأرقام فقط (٣ أحرف على الأقل).'));
    const btn = $('lg-go'); btn.disabled = true; btn.textContent = tr('جارٍ التحقق…');
    try {
      await signIn({ user, password: pass, remember: false }); // جلسة لهذا التبويب فقط
      location.href = './';
    } catch (x) {
      const code = x && x.code;
      err(code === 'wrong' ? tr('اسم المستخدم أو كلمة السر غير صحيحة.') : code === 'locked' ? tr('محاولات كثيرة خاطئة — انتظر ١٠ دقائق ثم حاول.') : code === 'offline' ? tr('لا يوجد اتصال بالإنترنت.') : tr('تعذّر الدخول. حاول مرة ثانية.'));
      btn.disabled = false; btn.textContent = tr('دخول');
    }
  });
  // الرمز المكتوب مخفي (الشاشة غالبًا معروضة للطلاب) ويظهر عند الطلب فقط
  $('btn-show-code').addEventListener('click', () => { $('sc-reveal').hidden = false; $('btn-show-code').hidden = true; });
  $('btn-show-code2').addEventListener('click', () => { $('sc-reveal2').hidden = false; $('btn-show-code2').hidden = true; });
  $('btn-new').innerHTML = btnHtml(I.refresh, tr('رمز جديد'));
  $('btn-disconnect').innerHTML = btnHtml(I.unlink, tr('قطع الاتصال'));
  $('btn-disconnect').setAttribute('aria-label', tr('قطع الاتصال'));
  document.querySelectorAll('.modal [data-close].icon-only').forEach((b) => { b.innerHTML = I.close; });

  $('btn-new').addEventListener('click', () => newOffer());
  $('btn-full').addEventListener('click', toggleFull);
  $('btn-theme').addEventListener('click', () => { ui.theme = effectiveTheme() === 'dark' ? 'light' : 'dark'; applyTheme(); });
  $('zoom-in').addEventListener('click', () => setZoom(ui.zoom + 0.1));
  $('zoom-out').addEventListener('click', () => setZoom(ui.zoom - 0.1));
  $('btn-disconnect').addEventListener('click', disconnect);
  $('btn-manage-back').addEventListener('click', backToManage);
  $('btn-lang').addEventListener('click', () => switchViewLang(curLang() === 'en' ? 'ar' : 'en'));
  if (curLang() === 'en') switchViewLang('en');
  $('btn-soft-end').addEventListener('click', () => { setSoftPause(false); if (link) link.stop(); link = null; backToPairing(); });
  $('btn-reconnect').addEventListener('click', () => { if (link) link.stop(); link = null; backToPairing(); });
  document.querySelectorAll('.modal-backdrop').forEach((m) => {
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) closeModals(); });
  });
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  $('drawer').addEventListener('click', (e) => { if (e.target.closest('[data-close-drawer]')) closeDrawer(); });

  $('views').addEventListener('click', (e) => {
    const v = e.target.closest('[data-view]');
    const w = e.target.closest('[data-week]');
    if (v) { ui.view = v.dataset.view; if (ui.sort.key === 'total') ui.sort.dir = 1; render(); }
    else if (w) { ui.view = 'week'; ui.week = Number(w.dataset.week); ui.sel.clear(); render(); }
  });
  const onSort = (e) => {
    const b = e.target.closest('[data-sort]');
    if (!b) return false;
    const k = b.dataset.sort;
    if (ui.sort.key === k) ui.sort.dir = -ui.sort.dir;
    else ui.sort = { key: k, dir: 1 };
    render();
    return true;
  };
  $('toolbar').addEventListener('click', (e) => {
    const po = e.target.closest('[data-popt]');
    if (po && presenting && manageFrame) {
      const key = po.dataset.popt;
      const cur = key === 'hide' ? ui.popts.hide : key === 'liveShowStars' ? ui.popts.stars : ui.popts.issues;
      manageFrame.contentWindow.postMessage({ gfu: 'opt', key, on: !cur }, location.origin);
      return;
    }
    const bk = e.target.closest('[data-bulk]');
    if (bk) { runBulk(bk.dataset.bulk, bk); return; }
    if (e.target.closest('[data-edit-toggle]')) {
      ui.sel.clear();
      ui.editing = !ui.editing;
      if (ui.editing && ui.view === 'summary') { ui.view = 'week'; ui.week = ui.week || 1; }
      closePop();
      render();
      return;
    }
    onSort(e);
  });
  $('grid-wrap').addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('[data-sel]')) { const i = Number(t.dataset.sel); if (t.checked) ui.sel.add(i); else ui.sel.delete(i); render(); }
    else if (t.matches('[data-sel-all]')) { ui.sel = t.checked ? new Set(model.names.map((_, i) => i)) : new Set(); render(); }
  });
  $('grid-wrap').addEventListener('click', (e) => {
    if (onSort(e)) return;
    if (e.target.closest('.c-sel')) return;
    if (ui.editing && canEdit()) {
      const btn = e.target.closest('[data-ed]');
      const row = e.target.closest('tr[data-idx]');
      if (btn && row) {
        const i = Number(row.dataset.idx); const w = ui.week; const d = model.data;
        const kind = btn.dataset.ed;
        if (kind === 'full') sendEdit({ kind: 'full', week: w, idx: i });
        else if (kind === 'absent') sendEdit({ kind: 'absent', week: w, idx: i, on: !absentAt(d, w, i) });
        else if (kind === 'star') sendEdit({ kind: 'star', week: w, idx: i, on: !starAt(d, w, i) });
        else if (kind === 'note') openNotePop(btn, i);
        return;
      }
      const td = e.target.closest('td.editable');
      if (td && row) { openPop(td, Number(row.dataset.idx)); return; }
    }
    const row = e.target.closest('tr[data-idx]');
    if (row) openDrawer(Number(row.dataset.idx));
  });

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) { if (e.key === 'Escape') closeModals(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') { if (!$('drawer').hidden) closeDrawer(); else closeModals(); return; }
    if (!$('screen-login').hidden) return;
    if (e.key === 'f' || e.key === 'F' || e.key === 'ف') { e.preventDefault(); toggleFull(); return; }
    if (ui.screen === 'pair') return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(ui.zoom + 0.1); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); setZoom(ui.zoom - 0.1); }
  });

  // الخصوصية: لا شيء يبقى بعد إغلاق الصفحة
  const teardown = () => {
    try { if (link) link.stop(); } catch { /* */ }
    link = null;
    wipe();
    offerCode = ''; frames = [];
    clearInterval(frameTimer);
    wakeLock(false);
  };
  window.addEventListener('pagehide', teardown);
  window.addEventListener('beforeunload', teardown);
}

// ---------- تشغيل ----------
if (E2E) {
  // واجهة اختبار فقط (تظهر حصرًا مع ?e2e): تتيح للاختبار محاولة إرسال رسالة مزوّرة من الكمبيوتر.
  window.__e2e = {
    link: null,
    sendRaw(text) { const dc = this.link && this.link.dc; if (!dc || dc.readyState !== 'open') return false; dc.send(String(text)); return true; },
    state: () => ({ conn: ui.connState, screen: ui.screen }),
    offer: () => offerCode,
  };
}
bind();
applyTheme();
updateFullBtn();
setZoom(1);
setScreen('pair');
newOffer();

// تخزين ملفات الصفحة فقط (بدون أي بيانات) حتى تفتح بدون إنترنت، وتثبيتها من Chrome كتطبيق مستقل
if ('serviceWorker' in navigator && window.isSecureContext && !E2E) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // نسخة جديدة من صفحة العرض: قبل الاتصال نحدّث فورًا، وأثناء الاتصال نعرض زر «تحديث»
    // نسخة قديمة تنتظر (من إصدارات سابقة): نفعّلها
    if (reg.waiting && hadController) reg.waiting.postMessage({ type: 'skip-waiting' });
    reg.update().catch(() => {});
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  }).catch(() => {});
  // النسخة الجديدة تولّت: قبل الاتصال نعيد التحميل فورًا، وأثناء الاتصال زر «تحديث متوفر» (ويُطبَّق عند الرجوع لصفحة الربط)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || viewUpd.reloaded) return;
    viewUpd.pending = true;
    if (ui.screen === 'pair' && ui.connState !== 'connected') { viewReload(); return; }
    const b = $('btn-update'); if (b) { b.hidden = false; b.onclick = viewReload; }
  });
  // احتياط لمتصفح عالق على نسخة قديمة: إن كان الإصدار المنشور أحدث، نمسح نسخ الملفات المخزّنة (لا بيانات هنا) ونعيد التحميل — مرة واحدة لكل إصدار
  setTimeout(async () => {
    if (viewUpd.reloaded || !navigator.onLine || ui.screen !== 'pair' || ui.connState === 'connected') return;
    try {
      const t = await (await fetch('config.js?v=' + Date.now(), { cache: 'no-store' })).text();
      const m = /version:\s*'([\d.]+)'/.exec(t);
      const pub = m && m[1];
      if (!pub || !newerVer(pub, CONFIG.version)) return;
      if (sessionStorage.getItem('gfu-hard-upd') === pub) return;
      sessionStorage.setItem('gfu-hard-upd', pub);
      if ('caches' in window) for (const k of await caches.keys()) if (k.startsWith('grades-')) await caches.delete(k);
      const r = await navigator.serviceWorker.getRegistration(); if (r) await r.unregister();
      viewUpd.reloaded = true;
      location.replace(location.pathname + '?u=' + Date.now());
    } catch { /* نحاول في المرة القادمة */ }
  }, 25000);
}
function newerVer(a, b) { const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; }
function viewReload() { if (viewUpd.reloaded) return; viewUpd.reloaded = true; location.reload(); }

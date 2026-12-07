// متابعة الدرجات — التطبيق الرئيسي (صفحة واحدة SPA)
// البنية: حالة S + موجّه (stack من الشاشات) + دوال رسم لكل شاشة + معالجات أحداث مفوّضة (data-act).
// للتخصيص راجع CLAUDE.md و config.js.
import CONFIG from './config.js';
import { CHANGELOG } from './changelog.js';
import { PLAN_NAME, planFor, gradeOf } from './lesson-plans.js';
import * as cloud from './cloud.js';
import { sanitizeRoster, gradeName, sectionLabel, sortedSections, sortedGrades, sectionOf, GRADE_NAMES } from './school.js';
import { DAYS, SCHOOL_DAYS, REMIND_CHOICES, sanitizeSchedule, sortSchedule, nextOccurrence, buildICS, syncNativeReminders, minutesText, periodText, LESSON_MINUTES } from './reminders.js';
import { sanitizeTimetable, entriesFor, unmatchedClasses } from './timetable.js';
import {
  WEEKS, ALL_WEEKS, isExtraWeek, ITEMS, MAX_STUDENTS, parseScore, fmt, emptyClassData, getItems, setItem, getFin, setFin,
  getWeekMeta, setWeekMeta, weekTotal, formative, finalTotal, studentSummary,
  countedWeeks, convertedCriteria, missingForOfficial, getSlots, SLOT_OF, WEIGHTS, REPORT_ORDER, WEEK_MAX, FORMATIVE_MAX, TOTAL_MAX,
  studentComplete, weekRemaining, weekComplete, finalsRemaining, firstIncompleteWeek, progress,
  studentCardText, cleanNames, arCompare, remapData, nameKey, topStars,
  isAbsent, setAbsent, absenceCount, getNotes, addNote, deleteNote, normalizeDigits,
  isStar, setStar, starCount, weekIssues, clearWeekIssues, attendanceSummary,
} from './grades-core.js';
import * as localStore from './store.js';
import { buildTransfer, transferFileName, parseTransfer, applyTransfer, moveStudents } from './transfer.js';
import { parseTransfer as parseXfer } from './transfer.js';
import { platform } from './platform.js';
import { ar, esc, icon, toast, openSheet, closeTopSheet, hasSheet, confirmDialog, keypad, students, cells, names as namesWord } from './ui.js';
import { T, tr, trCrit, lang, rememberLang, translateStatic } from './i18n.js';

// ===================== وضع الإدارة من الكمبيوتر =====================
// REMOTE: هذا التطبيق يعمل داخل صفحة العرض على الكمبيوتر، وبياناته في جوال المعلم (لا شيء يُحفظ هنا).
const REMOTE = new URLSearchParams(location.search).has('remote') && window.parent !== window;

// حالة شاشة الكمبيوتر (الاتصال وملء الشاشة) — تظهر في رأس الصفحة بدل شريط ثانٍ فوقه
const HOST = { conn: 'connected', full: false };
const HOST_TEXT = { connecting: 'جارٍ الاتصال', connected: 'متصل بجوالك', disconnected: 'انقطع', closed: 'انقطع' };
function hostCtlHTML() {
  const st = HOST.conn === 'closed' ? 'disconnected' : HOST.conn;
  return T`<span class="host-pill" data-state="${st}"><span class="dot"></span>${tr(HOST_TEXT[HOST.conn] || '')}</span>
    <button type="button" class="icon-btn" data-act="host-full" title="${HOST.full ? tr('خروج من ملء الشاشة') : tr('ملء الشاشة')}" aria-label="${HOST.full ? tr('خروج من ملء الشاشة') : tr('ملء الشاشة')}">${icon(HOST.full ? 'exitFull' : 'full')}</button>
    <button type="button" class="btn sm danger-ghost" data-act="host-disconnect">${icon('unlink')} قطع الاتصال</button>`;
}
function paintHost() { document.querySelectorAll('[data-host]').forEach((el) => { el.innerHTML = hostCtlHTML(); }); }
const hostCmd = (cmd) => window.parent.postMessage({ gfu: 'cmd', cmd }, location.origin);

function remoteStore(base) {
  const post = (msg) => window.parent.postMessage({ gfu: 'op', msg }, location.origin);
  let gotState;
  const firstState = new Promise((res) => { gotState = res; });
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== window.parent) return;
    const d = e.data;
    if (d && d.gfu === 'edit' && d.op) { presentEdit(d.op); return; }
    if (d && d.gfu === 'opt') { presentOpt(d.key, d.on); return; }
    if (d && d.gfu === 'host') { HOST.conn = String(d.conn || ''); HOST.full = !!d.full; paintHost(); return; }
    if (!d || d.gfu !== 'phone' || !d.msg) return;
    const m = d.msg;
    if (m.type === 'state') { if (!S.booted) gotState(m); else applyPhoneState(m); return; }
    applyPhoneUpdate(m);
  });
  window.parent.postMessage({ gfu: 'ready' }, location.origin);
  return {
    ...base,
    async loadAll() {
      const m = await firstState;
      const grades = {};
      for (const [id, g] of Object.entries(m.grades || {})) grades[id] = base.sanitizeClassData(g);
      return { classes: Array.isArray(m.classes) ? m.classes : [], settings: { ...CONFIG.defaultSettings, ...(m.settings || {}), tourDone: true }, grades, meta: { persist: 'granted', lastBackupAt: m.lastBackupAt || null, schema: 4 } };
    },
    async saveClasses(c) { post({ type: 'put-classes', classes: c }); },
    async saveGrades(id, d) { post({ type: 'put-grades', id, data: d }); },
    async deleteGrades(id) { post({ type: 'del-grades', id }); },
    async saveSettings(st) { post({ type: 'put-settings', settings: pickTeacher(st) }); },
    async setMeta() {}, async getMeta() { return null; },
    async replaceAll() { throw new Error('الاسترجاع يتم من الجوال فقط'); },
    async requestPersist() { return 'granted'; },
  };
}

// على الجوال: كل حفظ يُرسل للكمبيوتر أيضًا إذا كانت الإدارة من الكمبيوتر مفعّلة
function syncingStore(base) {
  return {
    ...base,
    async saveClasses(c) { await base.saveClasses(c); manageSend({ type: 'put-classes', classes: c }); cloudTouch('classes'); shareTouchAll(); },
    async saveGrades(id, d) { await base.saveGrades(id, d); manageSend({ type: 'put-grades', id, data: d }); cloudTouch('g:' + id); shareTouchClass(id); },
    async deleteGrades(id) { await base.deleteGrades(id); manageSend({ type: 'del-grades', id }); cloudTouch('g:' + id); },
    async saveSettings(st) { await base.saveSettings(st); manageSend({ type: 'put-settings', settings: pickTeacher(st) }); cloudTouch('settings'); },
    async replaceAll(x) { await base.replaceAll(x); cloudTouch('*'); },
  };
}
const store = REMOTE ? remoteStore(localStore) : syncingStore(localStore);

// الكمبيوتر يستقبل تعديلات الجوال (حين يرصد المعلم من جواله أثناء الإدارة)
function applyPhoneUpdate(m) {
  if (m.type === 'put-classes' && Array.isArray(m.classes)) S.classes = m.classes;
  else if (m.type === 'put-grades' && m.id) S.grades[m.id] = localStore.sanitizeClassData(m.data);
  else if (m.type === 'del-grades' && m.id) delete S.grades[m.id];
  else if (m.type === 'put-settings' && m.settings) Object.assign(S.settings, pickTeacher(m.settings));
  else if (m.type === 'represent') { if (S.ui.presenting) presentClass(S.ui.presenting); return; }
  else if (m.type === 'unpresent') { S.ui.presenting = null; softRender(); return; }
  softRender();
  if (S.ui.presenting && m.type === 'put-grades' && m.id === S.ui.presenting) presentClass(m.id);
}
function applyPhoneState(m) {
  S.classes = Array.isArray(m.classes) ? m.classes : [];
  S.grades = {};
  for (const [id, g] of Object.entries(m.grades || {})) S.grades[id] = localStore.sanitizeClassData(g);
  Object.assign(S.settings, pickTeacher(m.settings || {}));
  softRender();
}
function pickTeacher(st) {
  const o = {};
  for (const k of ['teacher', 'subject', 'year']) if (typeof st[k] === 'string') o[k] = st[k].slice(0, 120);
  for (const k of ['liveShowStars', 'liveShowIssues']) if (typeof st[k] === 'boolean') o[k] = st[k];
  if (st.liveIssueHidden && typeof st.liveIssueHidden === 'object') {
    const h = {};
    for (const [id, arr] of Object.entries(st.liveIssueHidden).slice(0, 100)) {
      if (typeof id === 'string' && id.length < 40 && Array.isArray(arr)) h[id] = arr.filter((i) => Number.isInteger(i) && i >= 0 && i < 500).slice(0, 500);
    }
    o.liveIssueHidden = h;
  }
  return o;
}
// ===================== الحساب والمزامنة المشفّرة (آيفون والموقع وأندرويد) =====================
// أندرويد (تطبيق أصلي): حساب لكل معلم أيضًا (شاشة دخول يقدر يتخطاها)، ويبقى الربط المباشر بالكمبيوتر كما هو.
const CLOUD_ON = !REMOTE && !!cloud.CLOUD;
const NATIVE_GATE = CLOUD_ON && platform.isNative && !(typeof window !== 'undefined' && window.__gfuNoGate);
// الآيفون: الدخول إجباري ويبقى محفوظًا. الكمبيوتر: جلسة مؤقتة (لا يُحفظ شيء) تنتهي تلقائيًا بعد ساعة ونصف.
// IOS_WEB = الموقع على أي جوال (آيفون، أو أندرويد من المتصفح): شاشة دخول الجوال، والدخول يبقى محفوظًا
const IOS_WEB = CLOUD_ON && !platform.isNative && platform.isPhone && !(typeof window !== 'undefined' && window.__gfuNoGate);
// DESK_WEB = كمبيوتر فقط: صفحة الربط (QR) وجلسة مؤقتة
const DESK_WEB = CLOUD_ON && !platform.isPhone;
// ===== التصميم الجديد =====
// nd = الألوان والخلفية والقائمة الجديدة: على الكمبيوتر الآن. nd-m = شكل الجوال الجديد: مقفل حتى نعتمده
// (CONFIG.newPhoneDesign = true)، أو للمعاينة على جهاز واحد: localStorage gfu-nd-phone = 1
const ND_PHONE = (() => { if (CONFIG.newPhoneDesign) return true; try { return localStorage.getItem('gfu-nd-phone') === '1'; } catch { return false; } })();
const ND = (!platform.isPhone && !platform.isNative) || ND_PHONE;
// ND_M = الجوال بالتصميم الجديد فقط (كل تغيير في شكل الجوال مشروط به؛ بدونه يبقى الجوال كما هو حرفيًا)
const ND_M = ND && ND_PHONE && (platform.isPhone || platform.isNative);
if (typeof document !== 'undefined') {
  document.documentElement.classList.toggle('nd', ND);
  document.documentElement.classList.toggle('nd-m', ND_M);
  // أيقونات الخلفية الطافية (زينة فقط: خلف كل شيء ولا تستقبل نقرًا)
  if (ND && !document.querySelector('.nd-decor')) {
    const dec = document.createElement('div');
    dec.className = 'nd-decor'; dec.setAttribute('aria-hidden', 'true');
    dec.innerHTML = '<svg class="d1" viewBox="0 0 24 24"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.2V16c0 1.6 2.7 3 6 3s6-1.4 6-3v-4.8"/><path d="M22 9v6"/></svg>'
      + '<svg class="d2" viewBox="0 0 24 24"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>'
      + '<svg class="d3" viewBox="0 0 24 24"><path d="M12 6.5c-2-1.5-5-2-8-1.5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V5c-3-.5-6 0-8 1.5z"/><path d="M12 6.5v13"/></svg>'
      + '<svg class="d4" viewBox="0 0 24 24"><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="M14.5 6.5l3 3"/></svg>'
      + '<svg class="d5" viewBox="0 0 24 24"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.3 1 2.1h5c0-.8.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>';
    document.body.prepend(dec);
  }
}
const DESK_SESSION_MS = 90 * 60 * 1000;
// الكمبيوتر بلا حساب = صفحة الربط (QR). البقاء هنا للتطوير والاختبارات فقط (gfu-dev-stay)
const DEV_STAY = (() => { try { return localStorage.getItem('gfu-dev-stay') === '1'; } catch { return false; } })();
const PC_HOME = 'view.html';
function toPcHome() { if (DESK_WEB && !DEV_STAY) { location.replace(PC_HOME); return true; } return false; }
const C = { session: null, sync: null, state: 'off', loading: false, memMeta: null, share: null, role: 'teacher', shareMem: null };
function cloudTouch(k) {
  if (!C.sync) return;
  if (k === '*') { for (const x of cloudKeys()) C.sync.touch(x); return; }
  C.sync.touch(k);
}
function cloudKeys() { return ['classes', 'settings', ...(S.meta.schoolCode ? ['school'] : []), ...S.classes.map((c) => 'g:' + c.id)]; }
function cloudGet(k) {
  if (k === 'school') return S.meta.schoolCode ? { code: S.meta.schoolCode } : null;
  if (k === 'classes') return S.classes.map((c) => ({ id: c.id, label: c.label, names: c.names.slice(), ...soloOf(c) }));
  if (k === 'settings') return pickTeacher(S.settings);
  const id = k.slice(2);
  return cls(id) && S.grades[id] ? JSON.parse(JSON.stringify(S.grades[id])) : null;
}
// تعديل وصل من الحساب (جهاز آخر): يُحفظ محليًا بلا إعادة إرسال
async function cloudApply(k, data) {
  if (k === 'classes') {
    const clean = (Array.isArray(data) ? data : []).filter((c) => c && typeof c.id === 'string' && c.id.length < 40 && typeof c.label === 'string' && Array.isArray(c.names))
      .slice(0, 100).map((c) => ({ id: c.id, label: c.label.slice(0, 100), names: c.names.slice(0, MAX_STUDENTS).map((x) => String(x ?? '').slice(0, 120)), ...soloOf(c) }));
    const ids = new Set(clean.map((c) => c.id));
    for (const id of Object.keys(S.grades)) if (!ids.has(id)) { delete S.grades[id]; await localStore.deleteGrades(id); }
    for (const c of clean) S.grades[c.id] ||= emptyClassData();
    S.classes = clean;
    await localStore.saveClasses(S.classes);
    manageSend({ type: 'put-classes', classes: S.classes });
  } else if (k === 'school') {
    const code = data && typeof data.code === 'string' ? cloud.normSchoolCode(data.code).slice(0, 40) : '';
    if (code && code !== S.meta.schoolCode) { await setSchoolCode(code); startShare().catch(() => {}); }
  } else if (k === 'settings') {
    if (data && typeof data === 'object') { Object.assign(S.settings, pickTeacher(data)); await localStore.saveSettings(S.settings); manageSend({ type: 'put-settings', settings: pickTeacher(S.settings) }); }
  } else if (k.startsWith('g:')) {
    const id = k.slice(2);
    if (data === null) { if (!cls(id)) { delete S.grades[id]; await localStore.deleteGrades(id); } }
    else { S.grades[id] = localStore.sanitizeClassData(data); await localStore.saveGrades(id, S.grades[id]); manageSend({ type: 'put-grades', id, data: S.grades[id] }); }
  }
  noteChange();
  if (route().name !== 'live') softRender();
}
// ===================== بيانات الشعب المشتركة (رمز المدرسة) =====================
// كل صف من صفوف المدرسة (الثامن / 4) له نسخة مشتركة مشفّرة برمز المدرسة: معلم جديد للشعبة يجدها كاملة،
// ورئيس القسم يتابع كل الشعب ويعدّلها. الصف المحذوف من جهاز معلم لا يحذف بيانات الشعبة.
// solo: صف خاص (اسمه مثل شعبة يملكها معلم آخر) — يبقى عند المعلم ولا يُربط بالشعبة المشتركة ولا يُرسل لها
const secKey = (c) => { if (!c || c.solo) return null; const x = sectionOf(c.label); return x ? 'sec:' + x : null; };
const soloOf = (c) => (c && c.solo === true ? { solo: true } : {});
function shareOwn() { const m = new Map(); for (const c of S.classes) { const k = secKey(c); if (k && !m.has(k)) m.set(k, c); } return m; }
async function setSchoolCode(code) {
  S.meta.schoolCode = code;
  if (C.session && C.session.eph) return; // كمبيوتر مشترك: في الذاكرة فقط
  await localStore.setMeta('schoolCode', code).catch(() => {});
}
// مستندات مشتركة أخرى (مشفّرة برمز المدرسة): dept:avail التوفر، dept:staff المعلمون، dept:log سجل النقل، xfer:8-4 طلاب منقولون للشعبة
const meU = () => (C.session ? C.session.u : '');
const meName = () => String(S.settings.teacher || meU()).slice(0, 80);
const ownerOf = (k) => (S.share[k] && S.share[k].owner) || null;
/** الشعبة محجوزة لمعلم آخر؟ (يرجع اسمه) */
function reservedBy(k) { const o = ownerOf(k); return o && o.u && o.u !== meU() ? (o.name || o.u) : ''; }
function savePend() { if (!(C.session && C.session.eph)) localStore.setMeta('sharePend', S.pend).catch(() => {}); }
function saveSdocs() { if (!(C.session && C.session.eph)) localStore.setMeta('sdocsCache', S.sdocs).catch(() => {}); }
function sdocTouch(k, v) { S.sdocs[k] = v; saveSdocs(); if (C.share) C.share.touch(k); }
function logEntry(e) {
  const log = { ...(S.sdocs['dept:log'] || {}) };
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  log[id] = { ...e, by: { u: meU(), name: meName() }, at: Date.now() };
  const ids = Object.keys(log).sort((x, y) => (log[x].at || 0) - (log[y].at || 0));
  for (const old of ids.slice(0, Math.max(0, ids.length - 300))) delete log[old];
  sdocTouch('dept:log', log);
}
function registerStaff() {
  if (!C.share || !C.session) return;
  const st = S.sdocs['dept:staff'] || {};
  const cur = st[meU()];
  if (cur && cur.name === meName() && (cur.role || 'teacher') === C.role) return;
  sdocTouch('dept:staff', { ...st, [meU()]: { name: meName(), role: C.role, at: Date.now() } });
}
/** نسخة الشعبة كما في الخادم (آخر ما وصل منه أو أُرسل إليه) */
function setShare(k, v, by) {
  const clip = (o) => (o && typeof o === 'object' ? { u: String(o.u || '').slice(0, 40), name: String(o.name || '').slice(0, 80) } : null);
  S.share[k] = { label: String(v.label || '').slice(0, 100), names: v.names.slice(0, MAX_STUDENTS).map((x) => String(x ?? '').slice(0, 120)), data: localStore.sanitizeClassData(v.data), owner: clip(v.owner), moved: v.moved && typeof v.moved === 'object' ? { from: clip(v.moved.from), to: clip(v.moved.to), at: Number(v.moved.at) || 0 } : null, by: by || '' };
  saveShareCache();
}
function shareDocOf(k) {
  const sh = S.share[k];
  if (!sh) return null;
  return { label: sh.label, names: sh.names.slice(), data: JSON.parse(JSON.stringify(sh.data)), owner: sh.owner || null, ...(sh.moved ? { moved: sh.moved } : {}) };
}
const shareHost = {
  keys: () => [...new Set([...shareOwn().keys(), ...Object.keys(S.pend || {}), ...Object.keys(S.sdocs || {}), ...(S.deptAvail ? ['dept:avail'] : [])])],
  get(k) {
    if (k === 'dept:avail') return S.deptAvail ? JSON.parse(JSON.stringify(S.deptAvail)) : null;
    if (!k.startsWith('sec:')) return S.sdocs[k] ? JSON.parse(JSON.stringify(S.sdocs[k])) : null;
    const c = shareOwn().get(k);
    if (!c || !S.grades[c.id]) return S.pend && S.pend[k] ? shareDocOf(k) : null; // نُقلت أو حُرّرت: نرسل الحالة الجديدة مرة
    const prev = S.share[k];
    // محجوزة لمعلم آخر: لا نرسل نسختي فوق طلابه ودرجاته أبدًا — صفي يصير خاصًا (بعد أول سحب، لا من نسخة محفوظة قديمة)
    if (C.role !== 'head' && prev && prev.owner && prev.owner.u && prev.owner.u !== meU()) {
      if (C.share && C.share.lastOk && !(prev.moved && prev.moved.from && prev.moved.from.u === meU())) detachSolo(c, prev.owner).catch(() => {});
      return null;
    }
    // صاحب الشعبة: أول معلم يأخذها (محجوزة له). رئيس القسم يعدّل بلا أن يصبح صاحبها، ولا يأخذها معلم آخر
    const mine = { u: meU(), name: meName() };
    const owner = C.role === 'head' ? (prev && prev.owner) || null
      : C.leaving ? (prev && prev.owner && prev.owner.u !== meU() ? prev.owner : null) // انتقل لقسم آخر: يحرر شعبه هنا
        : (!prev || !prev.owner || !prev.owner.u || prev.owner.u === meU() ? mine : prev.owner);
    return { label: c.label, names: c.names.slice(), data: JSON.parse(JSON.stringify(S.grades[c.id])), owner, ...(prev && prev.moved ? { moved: prev.moved } : {}) };
  },
  // meta.seen: ما عندنا يساوي نتيجة الدمج (يشمل الجديد) — نحدّث حالة الخادم المعروفة فقط، ولا نكتب نسخة الخادم
  // فوق بيانات الجهاز (قد يكون فيها رصد لم يُرسل بعد — كان يضيع لو رصد جهازان لنفس الحساب في نفس اللحظة)
  async apply(k, v, meta = {}) {
    if (k === 'dept:avail') {
      if (!meta.seen && v && typeof v === 'object' && Array.isArray(v.away)) S.deptAvail = { date: String(v.date || '').slice(0, 12), away: v.away.map((x) => String(x).slice(0, 80)).slice(0, 100) };
      if (route().name === 'dept') softRender();
      return;
    }
    if (!k.startsWith('sec:')) {
      if (v && typeof v === 'object' && !meta.seen) { S.sdocs[k] = v; saveSdocs(); }
      if (k.startsWith('xfer:')) await processInbox(k);
      // أول سحب ناجح (lastOk) = «مهيّأ»: ما يصل بعده جديد يستحق رسالة، حتى لو لم يكن المستند موجودًا عند البدء
      if (k === SUBS) { noteSubs(C.subsPrimed || !!(C.share && C.share.lastOk)); C.subsPrimed = true; subsCheckPending(); if (route().name === 'home') softRender(); }
      if (route().name === 'dept') softRender();
      return;
    }
    if (!v || typeof v !== 'object' || !Array.isArray(v.names)) return;
    setShare(k, v, meta.by || '');
    const sh = S.share[k];
    if (S.pend && S.pend[k] && sh.owner && sh.owner.u !== meU()) { delete S.pend[k]; savePend(); } // وصلت حالتنا (أو أخذها غيرنا)
    let c = shareOwn().get(k);
    // نُقل الصف مني لمعلم آخر (من جهاز ثاني لي): يُزال من صفوفي هنا أيضًا
    if (c && C.role !== 'head' && sh.owner && sh.owner.u !== meU() && sh.moved && sh.moved.from && sh.moved.from.u === meU()) {
      S.classes = S.classes.filter((x) => x !== c);
      delete S.grades[c.id];
      await localStore.saveClasses(S.classes); await localStore.deleteGrades(c.id); cloudTouch('classes');
      toast(T`نُقل «${c.label}» إلى ${sh.owner.name || sh.owner.u}`);
      c = null;
    }
    // استلمت صفًا منقولًا لي: يُضاف لصفوفي تلقائيًا بكل بياناته
    if (!c && C.role !== 'head' && sh.owner && sh.owner.u === meU() && sh.moved && sh.moved.to && sh.moved.to.u === meU()) {
      const id = uid();
      S.classes.push({ id, label: sh.label || sectionLabel(...k.slice(4).split('-')), names: sh.names.slice() });
      S.grades[id] = localStore.sanitizeClassData(sh.data);
      sortClass(S.classes[S.classes.length - 1]);
      await localStore.saveClasses(S.classes); await localStore.saveGrades(id, S.grades[id]); cloudTouch('classes'); cloudTouch('g:' + id);
      toast(T`استلمت «${sh.label}» من ${(sh.moved.from && (sh.moved.from.name || sh.moved.from.u)) || ''} ✓`, { ms: 6000 });
      if (S.pend && S.pend[k]) { delete S.pend[k]; savePend(); }
      c = shareOwn().get(k);
      await processInbox('xfer:' + k.slice(4));
    } else if (c && C.role !== 'head' && sh.owner && sh.owner.u && sh.owner.u !== meU()) {
      // الشعبة لمعلم آخر (أخذها قبلي): لا نكتب بياناته فوق صفي ولا العكس — صفي يبقى خاصًا عندي
      await detachSolo(c, sh.owner);
    } else if (c && !meta.seen) {
      if (JSON.stringify(c.names) !== JSON.stringify(sh.names)) { c.names = sh.names.slice(); await localStore.saveClasses(S.classes); cloudTouch('classes'); }
      S.grades[c.id] = localStore.sanitizeClassData(sh.data);
      await localStore.saveGrades(c.id, S.grades[c.id]);
      cloudTouch('g:' + c.id);
      manageSend({ type: 'put-grades', id: c.id, data: S.grades[c.id] });
      noteChange();
    }
    if (route().name !== 'live') softRender();
  },
  seen(k, v, meta) { return shareHost.apply(k, v, { ...meta, seen: true }); },
  // أُرسل بنجاح: نسخة الشعبة في الخادم الآن = ما أرسله هذا الجهاز (تحرير الشعبة لاحقًا يُبنى منها لا من نسخة أقدم)
  pushed(k, v) { if (k.startsWith('sec:') && v && typeof v === 'object' && Array.isArray(v.names)) setShare(k, v, meU()); },
  loadMeta: async () => (C.session && C.session.eph ? C.shareMem : await localStore.getMeta('shareSync')),
  saveMeta: async (m) => { if (C.session && C.session.eph) C.shareMem = JSON.parse(JSON.stringify(m)); else await localStore.setMeta('shareSync', JSON.parse(JSON.stringify(m))); },
  onState: (s) => { if (s === 'ok') subsCheckPending(); }, // رجع الاتصال: نتيجة القبول/الطلب المعلّق
  onAuthLost: () => {},
  onOpen: () => sendPresence(true),
  async onMessage(m) {
    // من المتصل الآن (رئيس القسم يرى المعلمين وماذا يفعلون) — كل حالة مشفّرة برمز المدرسة
    const out = [];
    for (const x of (m.presence || []).slice(0, 200)) {
      if (!x || !x.u || !x.p) continue;
      if (!C.share) return;
      const v = await C.share.openLive('presence', x.p);
      if (v && typeof v === 'object') out.push({ u: String(x.u), t: Number(x.t) || 0, name: String(v.name || x.u).slice(0, 80), screen: String(v.screen || ''), cls: String(v.cls || '').slice(0, 100), w: v.w, kind: String(v.kind || ''), at: Number(v.at) || 0, role: v.role === 'head' ? 'head' : 'teacher' });
    }
    const by = new Map();
    for (const x of out) { const cur = by.get(x.u); if (!cur || x.t > cur.t) by.set(x.u, x); }
    C.presence = [...by.values()];
    if (route().name === 'dept') softRender();
  },
};
// ===== الحضور: أين المعلم الآن (الشاشة، الصف، الأسبوع، آخر نشاط) — يُرسل مشفّرًا عند كل تغيير وكل دقيقة =====
let presenceTimer = 0;
let presenceLast = '';
function presenceState() {
  const r = route();
  const c = r.name === 'class' || r.name === 'student' ? cls(r.p.id) : null;
  return { name: String(S.settings.teacher || (C.session && C.session.u) || '').slice(0, 80), role: C.role, screen: r.name, cls: c ? c.label : '', w: c ? r.p.tab ?? null : null, kind: C.lastKind && c && C.lastKind.cls === c.label ? C.lastKind.kind : '', at: C.lastKind ? C.lastKind.at : 0 };
}
function sendPresence(force = false) {
  if (!C.share) return;
  const st = presenceState();
  const key = JSON.stringify(st);
  if (!force && key === presenceLast) return;
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(async () => { const sh = C.share; if (sh && await sh.sendLive('presence', st)) presenceLast = key; }, force ? 0 : 400); // قد تتوقف الشعب قبل موعده
}
setInterval(() => sendPresence(true), 60 * 1000);
let shareCacheTimer = 0;
function saveShareCache() {
  if (C.session && C.session.eph) return;
  clearTimeout(shareCacheTimer);
  shareCacheTimer = setTimeout(() => { localStore.setMeta('shareCache', S.share).catch(() => {}); }, 400);
}
/** الشعبة محجوزة لمعلم آخر (أخذها قبلي): صفي بنفس الاسم يبقى عندي بطلابه ودرجاته كصف خاص
 *  (solo) — لا يُربط بالشعبة المشتركة ولا يُرسل لها، وبيانات صاحبها لا تُكتب فوقه. */
async function detachSolo(c, owner) {
  if (!c || c.solo) return;
  c.solo = true; // فورًا (قبل أي انتظار): لا يُرسل ولا يُفصل مرتين
  await saveClassesNow();
  toast(T`«${c.label}» محجوزة لـ ${(owner && (owner.name || owner.u)) || ''} — صفك بقى خاص فيك وما ينرسل للشعبة`, { err: true, ms: 9000 });
  softRender();
}
// ===== صندوق الوارد: طلاب منقولون لشعبتي (يصلون تلقائيًا بدرجاتهم) =====
async function processInbox(k) {
  if (!k.startsWith('xfer:') || C.role === 'head') return;
  const sec = 'sec:' + k.slice(5);
  const c = shareOwn().get(sec);
  const o = ownerOf(sec);
  if (!c || (o && o.u && o.u !== meU())) return; // الشعبة ليست لي
  const box = S.sdocs[k] || {};
  const ids = Object.keys(box).filter((id) => box[id] && box[id].t);
  if (!ids.length) return;
  let added = 0; const from = new Set();
  for (const id of ids.sort((x, y) => (box[x].at || 0) - (box[y].at || 0))) {
    let t; try { t = parseXfer(box[id].t); } catch { continue; }
    const r = applyTransfer({ names: c.names, data: dataOf(c.id) }, t);
    c.names = r.names; S.grades[c.id] = r.data; added += r.added;
    if (box[id].from) from.add(box[id].from.name || box[id].from.u);
  }
  sortClass(c);
  const rest = { ...box }; for (const id of ids) delete rest[id];
  sdocTouch(k, rest);
  await saveClassesNow(); await store.saveGrades(c.id, S.grades[c.id]);
  liveResync(c.id);
  if (added) toast(T`وصل ${students(added)} منقولين إلى «${c.label}» من ${[...from].join('، ')} ✓`, { ms: 7000 });
  softRender();
}
// اختيار معلم (قائمة المعلمين المسجّلين في القسم)
function pickStaff(title) {
  return new Promise((resolve) => {
    let res = null;
    const st = S.sdocs['dept:staff'] || {};
    const list = Object.entries(st).filter(([u]) => u !== meU()).map(([u, x]) => ({ u, name: (x && x.name) || u, role: x && x.role })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    const body = list.length ? list.map((x) => T`<button type="button" class="list-item" data-tu="${esc(x.u)}"><span class="ra-avatar">${icon('user')}</span><span class="grow"><strong>${esc(x.name)}</strong><small dir="ltr" style="text-align:start">${esc(x.u)}${x.role === 'head' ? ' · ' + tr('رئيس القسم') : ''}</small></span>${icon('fwd')}</button>`).join('')
      : T`<p class="hint">لا يوجد معلمون بعد — يظهر المعلم هنا بعد أول دخول له وإدخال رمز المدرسة.</p>`;
    const s2 = openSheet(T`<h2>${esc(title)}</h2><div class="list" style="max-height:60vh;overflow:auto">${body}</div>`, { label: title, onClose: () => resolve(res) });
    s2.sheet.addEventListener('click', (e) => { const b2 = e.target.closest('[data-tu]'); if (!b2) return; const x = list.find((y) => y.u === b2.dataset.tu); res = x ? { u: x.u, name: x.name } : null; s2.close(); });
  });
}
/** نقل صف كامل لمعلم آخر عبر الحساب (بلا ملفات): يصله فورًا بكل بياناته، ويُزال من صفوفي. رئيس القسم يقدر يعيد التوزيع. */
async function moveClassTo(k, c) {
  if (!C.share) { toast(tr('أدخل رمز المدرسة أولًا (الإعدادات ← رمز المدرسة).'), { err: true, ms: 6000 }); return; }
  const label = c ? c.label : (S.share[k] && S.share[k].label) || '';
  const to = await pickStaff(T`نقل «${label}» إلى…`);
  if (!to) return;
  const ok = await confirmDialog({ title: T`نقل «${label}» إلى ${to.name}؟`, text: c && C.role !== 'head' ? tr('تنتقل الشعبة بكل طلابها ودرجاتها وغيابها وملاحظاتها، وتُزال من صفوفك.') : tr('تصبح الشعبة عند هذا المعلم بكل بياناتها.'), ok: tr('نقل') });
  if (!ok) return;
  if (S.dirty.size) await flushSave();
  const from = ownerOf(k) || (c && C.role !== 'head' ? { u: meU(), name: meName() } : null);
  const base = c ? { label: c.label, names: c.names.slice(), data: JSON.parse(JSON.stringify(dataOf(c.id))) } : shareDocOf(k);
  S.share[k] = { ...base, owner: { u: to.u, name: to.name }, moved: { from, to: { u: to.u, name: to.name }, at: Date.now() }, by: meU() };
  S.pend[k] = true; savePend(); saveShareCache();
  if (c && C.role !== 'head') {
    S.classes = S.classes.filter((x) => x !== c);
    delete S.grades[c.id];
    await saveClassesNow(); await store.deleteGrades(c.id);
    S.stack = [{ name: 'home', p: {} }];
  }
  C.share.touch(k);
  logEntry({ type: 'class', label, from, to: { u: to.u, name: to.name } });
  render();
  toast(T`نُقل «${label}» إلى ${to.name} ✓`);
}
/** تحرير الحجز (حذف المعلم للصف من صفوفه، أو رئيس القسم): تصبح الشعبة متاحة لغيره. */
function releaseSection(k, why = 'release') {
  if (!C.share || !S.share[k]) return;
  const o = ownerOf(k);
  if (C.role !== 'head' && o && o.u !== meU()) return;
  S.share[k] = { ...S.share[k], owner: null, moved: null };
  S.pend[k] = true; savePend(); saveShareCache();
  C.share.touch(k);
  logEntry({ type: why, label: S.share[k].label, from: o || null });
}
/** نقل طلاب لشعبة أخرى عبر الحساب: يصلون لمعلمها تلقائيًا بدرجاتهم. */
async function moveStudentsToSection(p) {
  const c = cls(p.id);
  if (!c || !C.share) return;
  const idxs = [...p.sel].sort((a, b) => a - b);
  if (!idxs.length) return;
  const mineK = secKey(c);
  const x = await deptPickSection(tr('إلى أي شعبة؟'), (y) => y.k !== mineK);
  if (!x) return;
  const who = x.who || tr('بدون معلم بعد');
  const ok = await confirmDialog({ title: T`نقل ${students(idxs.length)} إلى «${x.label}»؟`, text: T`يصلون لمعلم الشعبة (${who}) تلقائيًا بكل درجاتهم وغيابهم وملاحظاتهم، ويُحذفون من «${c.label}».`, ok: tr('نقل') });
  if (!ok) return;
  if (S.dirty.size) await flushSave();
  const t = buildTransfer({ classLabel: c.label, names: c.names, data: dataOf(c.id), idxs, settings: S.settings });
  const k = 'xfer:' + x.k.slice(4);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  sdocTouch(k, { ...(S.sdocs[k] || {}), [id]: { id, from: { u: meU(), name: meName(), sec: c.label }, at: Date.now(), t } });
  const keep = c.names.map((_, i) => i).filter((i) => !p.sel.has(i));
  c.names = keep.map((i) => c.names[i]);
  S.grades[c.id] = remapData(dataOf(c.id), keep);
  await saveClassesNow(); await store.saveGrades(c.id, S.grades[c.id]);
  liveResync(c.id);
  logEntry({ type: 'students', label: c.label, toSec: x.label, n: idxs.length, names: [] });
  p.sel = new Set();
  // إن كانت الشعبة الهدف عندي أنا: تصل فورًا
  if (shareOwn().get(x.k)) await processInbox(k);
  back();
  toast(T`نُقل ${students(idxs.length)} إلى «${x.label}» ✓`);
}
function shareTouchClass(id) { const c = cls(id); const k = c && secKey(c); if (k && C.share) C.share.touch(k); }
function shareTouchAll() { registerStaff(); shareTouchAllSecs(); }
function shareTouchAllSecs() { if (C.share) for (const k of shareOwn().keys()) C.share.touch(k); }
async function startShare() {
  if (!C.session || C.share || C.shareStarting || !S.meta.schoolCode || !C.dept) return; // بلا قسم: لا شعب حتى يختاره
  C.shareStarting = true; // مرة واحدة فقط (قد تُطلب من أكثر من مكان في نفس اللحظة)
  try { await startShareNow(); } finally { C.shareStarting = false; }
}
async function startShareNow() {
  let key;
  try { key = await cloud.deriveSchoolKey(S.meta.schoolCode); } catch { return; }
  if (!C.session || C.share) return;
  // نسخة الشعب المحفوظة على الجهاز لقسم آخر (المعلم غيّر قسمه): نبدأ من جديد بشعب القسم الحالي.
  // قبل الأقسام كان كل شيء للحاسوب، فالنسخة القديمة بلا قسم = الحاسوب.
  const cachedDept = S.meta.shareDept === undefined ? 'cs' : S.meta.shareDept;
  if (cachedDept !== C.dept) await resetShareCache();
  else if (S.meta.shareDept === undefined) { S.meta.shareDept = C.dept; if (!C.session.eph) await localStore.setMeta('shareDept', C.dept).catch(() => {}); }
  if (!S.share || !Object.keys(S.share).length) S.share = (C.session.eph ? null : S.meta.shareCache) || {};
  if (!S.sdocs || !Object.keys(S.sdocs).length) S.sdocs = (C.session.eph ? null : S.meta.sdocsCache) || {};
  if (!S.pend || !Object.keys(S.pend).length) S.pend = (C.session.eph ? null : S.meta.sharePend) || {};
  // طلبات الاحتياط: ما كان معروفًا قبل لا يظهر كرسالة جديدة (والدخول الأول بلا نسخة محفوظة لا يُغرق المعلم بالرسائل)
  C.subsSeen = new Set(); C.subsTaken = new Map(); C.subsDeclined = new Set(); C.subsGone = new Set();
  noteSubs(false);
  C.subsPrimed = !!S.sdocs[SUBS];
  C.share = new cloud.CloudSync(C.session, key, shareHost, cloud.SHARED_PATHS);
  await C.share.start();
  if (C.share && C.share.lastOk) C.subsPrimed = true; // السحب الأول تم (حتى لو لا يوجد مستند طلبات بعد)
  registerStaff();
  for (const k of Object.keys(S.sdocs)) if (k.startsWith('xfer:')) await processInbox(k);
  softRender();
}
function stopShare() { if (C.share) { C.share.stop(); C.share = null; } }
// يحفظ تحديث الجلسة (القسم/الدور) فقط إن كانت هي المحفوظة الآن — لا نكتب فوق جلسة أحدث (بعد تغيير كلمة السر مثلًا) برمز قديم
function keepSession(session) { const cur = cloud.readSession(); if (cur && cur.token === session.token) cloud.saveSession(session); }
async function resetShareCache() {
  S.share = {}; S.sdocs = {}; S.pend = {}; C.shareMem = null; C.presence = [];
  for (const k of ['shareCache', 'sdocsCache', 'sharePend']) S.meta[k] = null;
  S.meta.shareDept = C.dept;
  if (C.session && C.session.eph) return;
  for (const k of ['shareCache', 'sdocsCache', 'sharePend', 'shareSync']) await localStore.setMeta(k, null).catch(() => {});
  await localStore.setMeta('shareDept', C.dept).catch(() => {});
}
// ===== القسم: كل قسم له شعبه (نفس الفصل يأخذه معلم من كل قسم) =====
const deptName = (id) => { const d = CONFIG.departments.find((x) => x.id === id); return d ? (lang() === 'en' ? d.en : d.ar) : ''; };
function askDept() { if (C.session && C.dept === '' && !REMOTE && !hasSheet()) openDeptSheet(true); }
/** المادة تتبع القسم إن كانت فارغة أو الافتراضية أو اسم قسم آخر (لا نغيّر مادة كتبها المعلم بنفسه). تُحفظ دائمًا بالعربي (تدخل كشف الإكسل الرسمي) وتُعرض مترجمة. */
async function applyDeptSubject(id) {
  const d = CONFIG.departments.find((x) => x.id === id);
  if (!d) return false;
  const known = [...CONFIG.departments.flatMap((x) => [x.ar, x.en]), ...Object.values(CONFIG.defaultSubject)];
  const cur = S.settings.subject;
  if (cur && !known.includes(cur)) return false;
  if (cur === d.ar) return false;
  S.settings.subject = d.ar;
  await store.saveSettings(S.settings);
  return true;
}
/** اسم المادة للعرض: الأسماء الجاهزة (أقسام/الحاسوب) تُترجم في الواجهة الإنجليزية، وما كتبه المعلم يبقى كما هو. */
function subjectLabel(v) {
  if (lang() !== 'en' || !v) return v || '';
  const d = CONFIG.departments.find((x) => x.ar === v);
  return d ? d.en : v;
}
/** يغيّر القسم: يحرر شعبه في القسم القديم (إن أمكن)، ثم يبدأ شعب القسم الجديد. false = بلا إنترنت. */
async function changeDept(id) {
  const old = C.dept;
  if (old && C.share) {
    C.leaving = true;
    if (C.role !== 'head') shareTouchAllSecs();
    const st = { ...(S.sdocs['dept:staff'] || {}) }; delete st[meU()]; sdocTouch('dept:staff', st);
    await C.share.settle(8000).catch(() => false);
    C.leaving = false;
  }
  const r = await cloud.setDept(C.session, id);
  if (!r) { if (old) { stopShare(); startShare().catch(() => {}); } return false; }
  stopShare();
  C.dept = id; C.session.dept = id;
  if (r.role) { C.role = r.role === 'head' ? 'head' : 'teacher'; C.session.role = C.role; }
  cloud.saveSession(C.session);
  await applyDeptSubject(id);
  if (id === 'cs') autoPlans();
  await startShare();
  if (S.meta.timetable) syncReminders().catch(() => {});
  return true;
}
function openDeptSheet(first = false) {
  if (!C.session) return;
  const cur = C.dept || '';
  const sh = openSheet(T`<h2>${icon('users')} ${first ? tr('اختر قسمك') : tr('القسم')}</h2>
    <p class="hint">كل قسم له شعبه: نفس الفصل يأخذه معلم واحد من كل قسم، ورئيس القسم يتابع شعب قسمه. تقدر تغيّره بعدين من الإعدادات.</p>
    <div class="list dept-pick" style="max-height:56vh;overflow:auto">${CONFIG.departments.map((d) => `<button type="button" class="list-item" data-dept="${d.id}" aria-pressed="${d.id === cur}"><span class="grow"><strong>${esc(deptName(d.id))}</strong></span>${d.id === cur ? icon('check') : ''}</button>`).join('')}</div>
    <p class="field-error" role="alert" hidden></p>`, { label: tr('القسم') });
  let busy = false;
  sh.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-dept]');
    if (!b || busy) return;
    const id = b.dataset.dept;
    if (id === C.dept) { sh.close(); return; }
    if (C.dept && !(await confirmDialog({ title: T`تغيير قسمك إلى «${deptName(id)}»؟`, text: tr('شعبك المحجوزة في قسمك الحالي تصير متاحة لغيرك، وتظهر لك شعب القسم الجديد. درجاتك على جهازك ما تتأثر.') + (C.role === 'head' ? '\n\n' + tr('تنبيه: بتفقد صلاحية رئيس القسم، ولا يرجّعها لك إلا مسؤول التطبيق.') : ''), ok: tr('تغيير'), danger: C.role === 'head' }))) return;
    busy = true; b.disabled = true;
    const ok = await changeDept(id);
    busy = false; b.disabled = false;
    if (!ok) { const err = sh.sheet.querySelector('.field-error'); err.textContent = tr('لا يوجد اتصال بالإنترنت. حاول مرة ثانية.'); err.hidden = false; return; }
    sh.close();
    toast(T`قسمك: ${deptName(id)} ✓`);
    render();
  });
}
function openSchoolCodeSheet() {
  const sh = openSheet(T`<h2>${icon('lock')} رمز المدرسة</h2>
    <p class="hint">اكتبه مرة واحدة فقط. بيانات كل شعبة تُحفظ مشفّرة بهذا الرمز، فلو تغيّر معلم الشعبة يجدها المعلم الجديد كاملة، ويتابعها رئيس القسم.</p>
    <form class="stack" data-sc autocomplete="off">
      <div class="field"><label for="sc-code">رمز المدرسة</label><input id="sc-code" class="input" dir="ltr" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" required></div>
      <p class="field-error" role="alert" hidden></p>
      <div class="actions"><button type="button" class="btn" data-x>لاحقًا</button><button type="submit" class="btn primary">تفعيل</button></div>
    </form>`, { label: tr('رمز المدرسة') });
  const f = sh.sheet.querySelector('[data-sc]');
  sh.sheet.querySelector('[data-x]').addEventListener('click', () => sh.close());
  setTimeout(() => f.querySelector('#sc-code').focus(), 60);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = f.querySelector('.field-error');
    const btn = f.querySelector('[type="submit"]');
    const code = cloud.normSchoolCode(f.querySelector('#sc-code').value);
    btn.disabled = true;
    try {
      await cloud.checkSchoolCode(C.session, code);
      await setSchoolCode(code);
      cloudTouch('school');
      sh.close();
      await startShare();
      toast(tr('تم ✓ بيانات شعبك محفوظة الآن للشعبة نفسها'));
      render();
    } catch (x) {
      err.textContent = x && x.code === 'wrong' ? tr('الرمز غير صحيح — تأكد منه عند مسؤول التطبيق.') : x && x.code === 'none' ? tr('المسؤول لم يفعّل رمز المدرسة بعد.') : tr('لا يوجد اتصال بالإنترنت. حاول مرة ثانية.');
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

const CLOUD_TEXT = { syncing: 'جارٍ المزامنة…', ok: 'محفوظ في حسابك', offline: 'بدون إنترنت — تتزامن لاحقًا', auth: 'انتهت الجلسة — سجّل الدخول', idle: 'جارٍ الاتصال…', off: '' };
function cloudChip() {
  if (!C.session) return '';
  const s = C.state;
  const short = { ok: 'محفوظ', syncing: 'جارٍ المزامنة…', idle: 'جارٍ الاتصال…', offline: 'بدون إنترنت', auth: 'سجّل الدخول' }[s] || '';
  return T`<button type="button" class="cloud-chip s-${s}" data-act="nav" data-to="settings" data-cloud-chip title="${esc(tr(CLOUD_TEXT[s] || ''))}">${icon(s === 'offline' || s === 'auth' ? 'cloudOff' : 'cloud')}<span>${tr(short)}</span></button>`;
}
function raSyncHTML() {
  const bad = C.state === 'offline' || C.state === 'auth';
  const txt = C.state === 'ok' ? tr('محفوظ') : tr(CLOUD_TEXT[C.state] || '');
  return `${icon(bad ? 'cloudOff' : 'cloud')}<span class="tab-label">${esc(txt)}</span>`;
}
function paintCloud() {
  document.querySelectorAll('[data-ra-sync]').forEach((el) => { el.className = 'ra-sync s-' + C.state; el.innerHTML = raSyncHTML(); });
  document.querySelectorAll('[data-cloud-chip]').forEach((el) => { el.outerHTML = cloudChip(); });
  const st = document.querySelector('[data-cloud-state]');
  if (st) st.textContent = tr(CLOUD_TEXT[C.state] || '');
}
// ===== صاحب بيانات الجهاز: دخول بحساب ثاني على نفس الجوال لا يرفع صفوف الحساب السابق بلا سؤال =====
// الافتراضي «لا»: تُحفظ صفوف الحساب السابق جانبًا على الجهاز (aside:<اسمه>) وترجع له إذا دخل بحسابه، والحساب الجديد يبدأ بصفوفه هو.
async function guardAccountData(u) {
  const prev = S.meta.dataOwner || '';
  if (prev === u) return;
  if (prev && S.classes.length) {
    const ok = await confirmDialog({ title: tr('في هالجهاز صفوف حساب ثاني — تنضاف لحسابك؟'), text: T`الصفوف اللي على هذا الجهاز تخص حساب «${prev}». «لا» = تنحفظ جانبًا على الجهاز وترجع له إذا دخل بحسابه، وحسابك يبدأ بصفوفه هو فقط.`, ok: tr('نعم، أضفها لحسابي'), cancel: tr('لا، خلها منفصلة') });
    if (!ok) await stashAccountData(prev);
  }
  if (!S.classes.length) await restoreAccountData(u);
  S.meta.dataOwner = u;
  await localStore.setMeta('dataOwner', u).catch(() => {});
}
async function stashAccountData(u) {
  if (S.dirty && S.dirty.size) await flushSave();
  let box = null; try { box = await localStore.getMeta('aside:' + u); } catch { box = null; }
  if (!box || !Array.isArray(box.classes)) box = { classes: [], grades: {} };
  for (const c of S.classes) { box.classes.push(JSON.parse(JSON.stringify(c))); box.grades[c.id] = JSON.parse(JSON.stringify(dataOf(c.id))); }
  box.settings = pickTeacher(S.settings); box.at = Date.now();
  await localStore.setMeta('aside:' + u, box);
  for (const c of S.classes) await localStore.deleteGrades(c.id);
  S.classes = []; S.grades = {};
  await localStore.saveClasses([]);
  for (const k of ['teacher', 'subject', 'year']) S.settings[k] = '';
  S.settings.liveIssueHidden = {};
  await localStore.saveSettings(S.settings);
  // نسخة الشعب المشتركة وطلباتها المعلّقة تخص الحساب السابق
  S.share = {}; S.sdocs = {}; S.pend = {};
  for (const k of ['shareCache', 'sdocsCache', 'sharePend', 'shareSync']) { S.meta[k] = null; await localStore.setMeta(k, null).catch(() => {}); }
}
async function restoreAccountData(u) {
  let box = null; try { box = await localStore.getMeta('aside:' + u); } catch { box = null; }
  if (!box || !Array.isArray(box.classes) || !box.classes.length) return;
  S.classes = box.classes;
  for (const c of S.classes) { S.grades[c.id] = localStore.sanitizeClassData((box.grades || {})[c.id]); await localStore.saveGrades(c.id, S.grades[c.id]); }
  await localStore.saveClasses(S.classes);
  Object.assign(S.settings, pickTeacher(box.settings || {}));
  await localStore.saveSettings(S.settings);
  await localStore.setMeta('aside:' + u, null);
}
async function startCloud(session, key) {
  if (!session.eph) await guardAccountData(session.u);
  C.session = session;
  C.role = session.role === 'head' ? 'head' : 'teacher';
  C.dept = typeof session.dept === 'string' ? session.dept : undefined; // undefined: جلسة قبل الأقسام — نعرفه من الخادم
  if (document.querySelector('.gate')) render(); // شاشة الدخول ظاهرة (رسمت قبل ما تبدأ الجلسة): نشيلها
  if (!key) {
    try {
      key = session.eph ? await cloud.importKey(Uint8Array.from(atob(String(session.k || '').replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(session.k || '').length + 3) % 4)), (c) => c.charCodeAt(0)))
        : await localStore.getMeta('cloudKey');
    } catch { key = null; }
  }
  if (!key) { cloud.clearSession(); C.session = null; return; }
  C.sync = new cloud.CloudSync(session, key, {
    keys: cloudKeys,
    get: cloudGet,
    apply: cloudApply,
    loadMeta: async () => (session.eph ? C.memMeta : await localStore.getMeta('cloudSync')),
    saveMeta: async (m) => { if (session.eph) C.memMeta = JSON.parse(JSON.stringify(m)); else await localStore.setMeta('cloudSync', JSON.parse(JSON.stringify(m))); },
    onState: (s) => { C.state = s; paintCloud(); },
    onAuthLost: () => {
      // الجلسة انتهت (كلمة سر جديدة أو إيقاف): نرجع لشاشة الدخول — الدرجات على الجهاز تبقى وترتفع بعد الدخول
      cloud.clearSession(); C.sync = null; stopShare();
      if (document.querySelector('[data-acform]')) closeTopSheet();
      if (C.session === session && !session.eph) { C.session = null; C.state = 'off'; C.resetter = false; render(); }
      toast(tr('انتهت جلسة الحساب — سجّل الدخول من جديد. درجاتك على هذا الجهاز لم تتأثر.'), { err: true, ms: 8000 }); },
  });
  C.state = 'idle'; paintCloud();
  C.loading = session.eph;
  if (C.loading) render();
  const startP = C.sync.start();
  // كلمة سر مبدئية: نطلب اختيار الاسم وكلمة السر فورًا (الحفظ ينتظر انتهاء المزامنة الأولى بنفسه)
  if (session.mustChange && !C.loading && !hasSheet()) openAccountSheet(true);
  try { await startP; } finally { if (C.loading) { C.loading = false; render(); } }
  loadSchoolRoster().catch(() => {});
  loadTimetable().catch(() => {});
  cloud.fetchMe(session).then(async (me) => {
    if (C.session !== session) return;
    let again = false;
    if (me && typeof me.dept === 'string' && me.dept !== C.dept) { // القسم تغيّر من جهاز ثاني (أو جلسة قديمة)
      if (C.dept !== undefined && C.share) { stopShare(); again = true; }
      C.dept = me.dept; session.dept = me.dept; keepSession(session);
      if (S.meta.timetable) syncReminders().catch(() => {}); // القسم يحدد هل جدول المدرسة له
    }
    if (C.dept === undefined) C.dept = 'cs'; // بلا إنترنت وجلسة قديمة: كل الحسابات قبل الأقسام للحاسوب
    if (C.dept) { // القسم صار معروفًا (دخول بحساب في قسم آخر): المادة وخطط الدروس تتبعه
      const sub = await applyDeptSubject(C.dept).catch(() => false);
      const pl = C.dept === 'cs' ? autoPlans() : 0;
      if (sub || pl) render();
    }
    if (me) {
      const rs = !!me.resetter;
      if ((me.role && me.role !== C.role) || rs !== !!C.resetter) { if (me.role) { C.role = me.role; session.role = me.role; keepSession(session); } C.resetter = rs; render(); }
    }
    if (again || !C.share) await startShare().catch(() => {});
    if (C.dept === '') { render(); if (!session.mustChange) askDept(); }
  }).catch(() => {});
  if (C.dept) startShare().catch(() => {});
  if (session.mustChange && C.sync && !hasSheet() && !document.querySelector('[data-acform]')) openAccountSheet(true);
}
// ===== الخروج التلقائي على الكمبيوتر =====
// دخل وقت حصته (من جدوله): يخرج مع نهاية الحصة — تطلع له نافذة «خروج الآن / تمديد ١٥ دقيقة»، وبلا رد خلال ٣٠ ثانية يخرج.
// التمديد مرة واحدة، وبعدها خروج إجباري. دخل خارج حصته: ساعة ونصف كالعادة.
const LESSON_EXTEND_MS = 15 * 60 * 1000;
const LESSON_ANSWER_S = 30;
const LESSON_EARLY_MS = 10 * 60 * 1000; // الدخول قبل بداية الحصة بعشر دقائق يُحسب لها
function loginLesson() {
  const t0 = Number(C.session && C.session.t) || 0;
  if (!t0) return null;
  const d = new Date(t0);
  const at = (hm) => { const [h, m] = String(hm).split(':').map(Number); const x = new Date(d); x.setHours(h, m, 0, 0); return x.getTime(); };
  for (const e of allEntries()) {
    if (e.day !== d.getDay() || e.kind === 'meeting' || !e.time) continue;
    const s = at(e.time);
    const end = e.end ? at(e.end) : e.period && CONFIG.bells[e.period - 1] ? at(CONFIG.bells[e.period - 1][1]) : s + 45 * 60 * 1000;
    if (t0 >= s - LESSON_EARLY_MS && t0 < end) return { end, label: entryLabel(e) };
  }
  return null;
}
function deskDeadline() {
  const l = loginLesson();
  if (l) return { at: l.end + (C.session.ext ? LESSON_EXTEND_MS : 0), lesson: l };
  return { at: (Number(C.session.t) || Date.now()) + DESK_SESSION_MS, lesson: null };
}
function cloudLeftMs() { return C.session && DESK_WEB ? Math.max(0, deskDeadline().at - Date.now()) : Infinity; }
const railTip = () => C.session && deskDeadline().lesson
  ? (C.session.ext ? tr('تخرج بعد انتهاء التمديد') : tr('تخرج مع نهاية حصتك — وتقدر تمدد ربع ساعة'))
  : tr('تخرج تلقائيًا من حسابك بعد ساعة ونصف من الدخول');
function askLessonEnd(label) {
  // وقت بدء السؤال يُحفظ في الجلسة: لو أُعيد تحميل الصفحة يكمل العدّ التنازلي بدل أن يبدأ من ٣٠
  if (!C.session.askAt) { C.session.askAt = Date.now(); cloud.saveSession(C.session); }
  const left = () => Math.ceil((C.session.askAt + LESSON_ANSWER_S * 1000 - Date.now()) / 1000);
  let n = Math.min(LESSON_ANSWER_S, left()); let done = false;
  const s = openSheet(T`<div class="lesson-end" data-testid="lesson-end">
      <h2>انتهت الحصة${label ? ` — ${esc(label)}` : ''}</h2>
      <p>تبي تخرج من حسابك الحين، أو تمدد ربع ساعة تكمل فيها الرصد؟ تعديلاتك كلها محفوظة.</p>
      <p class="le-count num" data-le-n>${T`تخرج تلقائيًا بعد ${ar(Math.max(0, n))} ثانية`}</p>
      <div class="actions"><button type="button" class="btn" data-le="ext">${icon('plus')} ${T`تمديد ${ar(15)} دقيقة`}</button><button type="button" class="btn primary" data-le="out" autofocus>${icon('logout')} خروج الآن</button></div>
    </div>`, { label: tr('انتهت الحصة'), modal: true });
  const finish = (choice) => {
    if (done) return; done = true; clearInterval(tick);
    if (choice === 'ext') {
      C.session.ext = true; delete C.session.askAt; cloud.saveSession(C.session); warned5 = false;
      const rt = document.querySelector('.ra-timer'); if (rt) rt.title = railTip();
      s.close(); toast(tr('تم التمديد ربع ساعة ✓ — بعدها تخرج تلقائيًا.'), { ms: 6000 });
    } else { s.close(); cloudLogout(true, true, choice === 'out' ? 'out' : 'lesson'); }
  };
  // بلا رد (حتى لو أُغلقت النافذة): خروج بعد ٣٠ ثانية
  const tick = setInterval(() => { n = left(); const el = s.sheet.querySelector('[data-le-n]'); if (el) el.innerHTML = T`تخرج تلقائيًا بعد ${ar(Math.max(0, n))} ثانية`; if (n <= 0) finish('timeout'); }, 1000);
  s.sheet.addEventListener('click', (e) => { const b = e.target.closest('[data-le]'); if (b) finish(b.dataset.le); });
  if (n <= 0) finish('timeout');
}
function fmtLeft(ms) {
  const sec = Math.ceil(ms / 1000);
  const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const x = sec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
}
let warned5 = false;
setInterval(() => {
  if (!C.session || !DESK_WEB) return;
  const dl = deskDeadline();
  const left = Math.max(0, dl.at - Date.now());
  const ask = dl.lesson && !C.session.ext; // نهاية الحصة: نسأله (خروج أو تمديد) بدل الخروج مباشرة
  document.querySelectorAll('[data-cloud-timer]').forEach((el) => { el.textContent = fmtLeft(left); el.classList.toggle('soon', left < 5 * 60 * 1000); });
  if (left < 5 * 60 * 1000 && left > 0 && !warned5) {
    warned5 = true;
    toast(ask ? tr('حصتك تخلص بعد ٥ دقائق — بعدها تختار: خروج أو تمديد ربع ساعة.') : tr('باقي ٥ دقائق وتخرج من حسابك تلقائيًا — تعديلاتك محفوظة.'), { ms: 8000 });
  }
  if (left > 0) return;
  if (ask) { if (!C.endAsked) { C.endAsked = true; askLessonEnd(dl.lesson.label); } return; }
  cloudLogout(true, true, dl.lesson ? 'lesson' : '1');
}, 1000);
async function cloudLogout(auto = false, ended = true, why = '1') { // ended=false: خروج طلبه المعلم بنفسه (بلا رسالة «خرجت تلقائيًا»)
  const eph = C.session && C.session.eph;
  if (auto) {
    if (C.loggingOut) return;
    C.loggingOut = true;
    try { if (C.share) await Promise.race([C.share.settle(5000), new Promise((r) => setTimeout(r, 6000))]); } catch { /* */ }
    // طلب احتياط لم يصل الخادم بعد: الجلسة المؤقتة تُمسح بالخروج فيضيع الطلب — لا نخرج حتى يصل (ثم نخرج تلقائيًا)
    if (eph && await subsBlockLogout({ ended })) { C.loggingOut = false; return; }
    stopShare();
    try { if (C.sync) { await Promise.race([C.sync.settle(8000), new Promise((r) => setTimeout(r, 9000))]); await C.sync.logout(); } } catch { /* */ }
    cloud.clearSession();
    if (ended) { try { sessionStorage.setItem('gfu-cloud-ended', why); } catch { /* */ } }
    if (!toPcHome()) location.reload();
    return;
  }
  const ok = await confirmDialog({ title: tr('الخروج من الحساب؟'), text: eph ? tr('تُمسح درجاتك من هذا الكمبيوتر، وتبقى محفوظة في حسابك وجوالك.') : tr('تبقى درجاتك على هذا الجهاز، وتتوقف المزامنة حتى تسجّل الدخول مرة ثانية.'), ok: tr('خروج') });
  if (!ok) return;
  if (C.share) { try { await C.share.flush(); } catch { /* */ } }
  if (eph && await subsBlockLogout()) return;
  stopShare();
  if (C.sync) { await C.sync.flush(); await C.sync.logout(); }
  C.sync = null;
  cloud.clearSession();
  if (eph) { if (!toPcHome()) location.reload(); return; }
  try { await localStore.setMeta('cloudKey', null); await localStore.setMeta('cloudSync', null); } catch { /* */ }
  C.session = null; C.state = 'off';
  render();
  toast(tr('خرجت من الحساب'));
}
function loginFormHTML(err = '', user = cloud.lastUser()) {
  return T`<form class="stack" data-clform autocomplete="on">
      <div class="field"><label for="cl-u">اسم المستخدم</label><input id="cl-u" class="input" dir="ltr" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(user)}" required></div>
      <div class="field"><label for="cl-p">كلمة السر</label><input id="cl-p" class="input" dir="ltr" type="password" name="password" autocomplete="current-password" required></div>
      ${DESK_WEB ? T`<p class="hint">${icon('lock')} على الكمبيوتر لا يُحفظ شيء، وتخرج تلقائيًا بعد ساعة ونصف.</p>` : ''}
      ${err ? `<p class="field-error" role="alert">${esc(err)}</p>` : ''}
      <button type="submit" class="btn primary lg block" data-clgo>دخول</button>
      <button type="button" class="link-btn" data-cl-forgot>نسيت اسم المستخدم أو كلمة السر؟</button>
    </form>`;
}
// يربط نموذج الدخول داخل box ([data-cl]). onDone يُستدعى قبل بدء المزامنة (لإغلاق النافذة مثلًا).
function bindLoginForm(box, onDone = () => {}) {
  box.addEventListener('click', (e) => {
    const f = e.target.closest('[data-cl-forgot]');
    if (!f) return;
    f.outerHTML = T`<div class="alert info">${icon('info')}<div class="grow"><p style="margin:0"><b>اسم المستخدم:</b> مكتوب في جوالك في «الإعدادات ← الحساب والمزامنة»، ويتعبّى هنا تلقائيًا على الجهاز اللي دخلت منه قبل.<br><b>نسيت كلمة السر أو الاسم؟</b> كلّم مسؤول التطبيق أو مسؤول كلمات السر في قسمك: يرجّع حسابك بكلمة السر المبدئية، وتختار كلمة جديدة. درجاتك ما تضيع لأنها محفوظة في جوالك وترتفع من جديد.</p></div></div>`;
  });
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = (id) => (box.querySelector('#' + id) || {}).value || '';
    const user = q('cl-u'); const pass = q('cl-p');
    const fail = (m) => { box.querySelector('[data-cl]').innerHTML = loginFormHTML(m, user); };
    if (!cloud.USER_RE.test(cloud.normUser(user))) return fail(tr('اسم المستخدم: أحرف إنجليزية صغيرة وأرقام فقط (٣ أحرف على الأقل).'));
    const btn = box.querySelector('[data-clgo]');
    btn.disabled = true; btn.textContent = tr('جارٍ التحقق…');
    try {
      // الآيفون يتذكّر الدخول؛ الكمبيوتر جلسة مؤقتة في هذا التبويب فقط
      const lastU = cloud.lastUser(); // آخر حساب دخل من هذا الجهاز (قبل ما يُكتب فوقه): صاحب الصفوف هنا إن لم يُعرف
      const r = await cloud.signIn({ user, password: pass, remember: !DESK_WEB });
      if (!S.meta.dataOwner && lastU) S.meta.dataOwner = lastU;
      onDone();
      if (DESK_WEB) { location.reload(); return; } // نبدأ من ذاكرة فارغة بلا لمس بيانات هذا الجهاز
      await localStore.setMeta('cloudKey', r.key);
      toast(tr('تم الدخول ✓ — جارٍ مزامنة درجاتك'));
      await startCloud(r.session, r.key);
      render();
    } catch (err) {
      const code = err && err.code;
      fail(code === 'wrong' ? tr('اسم المستخدم أو كلمة السر غير صحيحة.') : code === 'locked' ? tr('محاولات كثيرة خاطئة — انتظر ١٠ دقائق ثم حاول.') : code === 'disabled' ? tr('هذا الحساب موقوف — كلّم رئيس القسم.') : code === 'offline' ? tr('لا يوجد اتصال بالإنترنت.') : tr('تعذّر الدخول. حاول مرة ثانية.'));
    }
  });
}
function openCloudLogin(fromPc = false) {
  let done = false;
  const s = openSheet(T`<h2>${icon('lock')} تسجيل الدخول</h2><p class="hint">درجاتك تُشفَّر بكلمة سرك على جهازك قبل ما تطلع منه — ولا أحد غيرك يقدر يقرأها.</p><div data-cl>${loginFormHTML()}</div>`, {
    label: tr('تسجيل الدخول'),
    onClose: () => { if (fromPc && !done && !C.session) toPcHome(); },
  });
  bindLoginForm(s.sheet, () => { done = true; s.close(); });
}
// الآيفون: شاشة دخول إجبارية قبل استعمال التطبيق
function LoginGate() {
  return T`<div class="gate"><div class="gate-card card">
    ${ND_M ? '<div class="gate-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.2V16c0 1.6 2.7 3 6 3s6-1.4 6-3v-4.8"/><path d="M22 9v6"/></svg></div>' : '<img class="gate-logo" src="icons/icon-192.png" alt="">'}
    <h1>متابعة الدرجات</h1>
    <p class="hint">سجّل دخولك بحسابك — درجاتك تُحفظ مشفّرة، وتظهر في الكمبيوتر تلقائيًا.</p>
    <div data-cl data-gate>${loginFormHTML()}</div>
    ${NATIVE_GATE ? T`<button type="button" class="link-btn" data-act="no-account" style="margin-top:8px">متابعة بدون حساب (درجاتك على هذا الجوال فقط)</button>` : ''}
  </div></div>`;
}

// ===================== صفوف المدرسة: يختار المعلم شعبه من القائمة الكاملة =====================
// المصدر: الخادم (للمسجّلين) أو ملف المدرسة (أندرويد). يُحفظ على الجهاز للاستعمال بلا إنترنت.
async function loadSchoolRoster() {
  if (!C.session) return null;
  const r = sanitizeRoster(await cloud.fetchRoster(C.session));
  if (!r) return null;
  S.meta.schoolRoster = r;
  await store.setMeta('schoolRoster', r).catch(() => {});
  if (route().name === 'school') softRender();
  return r;
}
// أندرويد: قوائم المدرسة مضمّنة داخل ملف التطبيق (school-roster.json) — لا تُنشر في الموقع
async function loadBundledRoster() {
  if (!platform.isNative) return;
  try {
    const res = await fetch('school-roster.json', { cache: 'no-store' });
    if (!res.ok) return;
    const raw = await res.json();
    const r = sanitizeRoster(raw);
    if (!r) return;
    r.at = Number(raw.at) || 1;
    const cur = S.meta.schoolRoster;
    if (cur && (Number(cur.at) || 0) >= r.at) return;
    S.meta.schoolRoster = r;
    await store.setMeta('schoolRoster', r).catch(() => {});
    if (route().name === 'school') softRender();
  } catch { /* بلا قوائم مضمّنة */ }
}
// ===================== جدول حصص المدرسة =====================
// تلقائي بالكامل: كل صف عند المعلم (الثامن / 4) يأخذ وقت حصته من الجدول، ويصله تنبيه قبلها — بلا اختيار اسم.
async function setTimetable(t) {
  S.meta.timetable = t;
  await store.setMeta('timetable', t).catch(() => {});
}
async function loadTimetable() {
  if (!C.session) return null;
  const raw = await cloud.fetchTimetable(C.session);
  const t = sanitizeTimetable(raw);
  if (!t) return null;
  await setTimetable(t);
  softRender();
  return t;
}
async function loadBundledTimetable() {
  if (!platform.isNative || REMOTE) return;
  try {
    const res = await fetch('school-timetable.json', { cache: 'no-store' });
    if (!res.ok) return;
    const t = sanitizeTimetable(await res.json());
    if (!t) return;
    const cur = S.meta.timetable;
    if (cur && (Number(cur.at) || 0) >= t.at) return;
    await setTimetable(t);
    syncReminders().catch(() => {});
    softRender();
  } catch { /* بلا جدول مضمّن */ }
}
// جدول المدرسة هو جدول قسم الحاسوب: معلم قسم آخر عنده نفس الشعب (الثامن / 4) لكن حصصها ليست حصصه —
// فلا يُستعمل إلا لحساب من قسم الحاسوب، أو بلا حساب (أندرويد بلا حساب). الحصص اليدوية تعمل للجميع.
function ttApplies() { return !C.session || C.dept === undefined || C.dept === 'cs'; }
function ttList() { return S.settings.ttAuto !== false && ttApplies() ? entriesFor(S.meta.timetable, S.classes) : []; }
// كل الحصص: المضافة يدويًا + جدول المدرسة (اليدوي يغلب إن تطابق اليوم والوقت)
function allEntries() {
  const manual = scheduleList();
  const taken = new Set(manual.map((x) => x.day + '@' + x.time));
  return sortSchedule([...manual, ...ttList().filter((x) => !taken.has(x.day + '@' + x.time))]);
}
const entryLabel = (e) => (e.classId && cls(e.classId) ? cls(e.classId).label : e.label || '');
async function importSchoolFile() {
  const file = await platform.pickFile('.json,application/json');
  if (!file) return;
  let r = null;
  try { r = sanitizeRoster(JSON.parse(await file.text())); } catch { r = null; }
  if (!r) { toast(tr('هذا ليس ملف صفوف المدرسة.'), { err: true, ms: 5000 }); return; }
  r.at = Date.now();
  S.meta.schoolRoster = r;
  await store.setMeta('schoolRoster', r).catch(() => {});
  toast(T`تم ✓ ${ar(Object.values(r.grades).reduce((a, g) => a + Object.keys(g).length, 0))} شعبة`);
  render();
}
function School(p) {
  const r = S.meta.schoolRoster;
  const mine = new Set(S.classes.map((c) => c.label));
  const head = (title, back = true) => appbar({ title, backBtn: back });
  if (!r) {
    const how = platform.isNative || !CLOUD_ON
      ? T`<p>اطلب من مسؤول التطبيق «ملف صفوف المدرسة» (يصلك بالواتساب مثلًا)، ثم استورده هنا مرة واحدة.</p>
        <button type="button" class="btn primary lg block" data-act="school-import">${icon('upload')} استيراد ملف صفوف المدرسة</button>`
      : C.session ? T`<p>جارٍ جلب القوائم من حسابك… إن لم تظهر فالمسؤول لم يرفعها بعد.</p><button type="button" class="btn block" data-act="school-reload">${icon('refresh')} حاول مرة ثانية</button>`
        : T`<p>سجّل الدخول وتظهر لك قوائم صفوف المدرسة كاملة.</p><button type="button" class="btn primary lg block" data-act="cloud-login">${icon('user')} تسجيل الدخول</button>`;
    return T`${head(tr('صفوف المدرسة'))}<div class="wrap stack"><div class="empty card">${ART_USERS}<h2>قوائم المدرسة غير موجودة بعد</h2>${how}
      <button type="button" class="btn ghost block" data-act="new-class-manual">${icon('plus')} إضافة صف يدويًا</button></div></div>`;
  }
  const grades = sortedGrades(r);
  if (!p.grade || !r.grades[p.grade]) {
    // الخطوة ١: الصفوف الأربعة
    const tiles = grades.map((g) => {
      const secs = r.grades[g];
      const nSec = Object.keys(secs).length;
      const have = sortedSections(secs).filter((x) => mine.has(sectionLabel(g, x))).length;
      return T`<button type="button" class="card grade-tile" data-act="school-grade" data-g="${g}"><b>الصف ${gradeName(g)}</b><small>${ar(nSec)} شعبة</small>${have ? T`<span class="gt-mine">${icon('check')} ${ar(have)} عندك</span>` : ''}</button>`;
    }).join('');
    return T`${head(tr('صفوف المدرسة'))}<div class="wrap stack">
      <p class="hint">اختر الصف، ثم حدّد شعبك وتنضاف لصفحة «الصفوف» بأسماء طلابها.</p>
      <div class="grade-tiles">${tiles}</div>
      <button type="button" class="btn ghost block" data-act="new-class-manual">${icon('plus')} شعبة غير موجودة؟ أضفها يدويًا</button>
      ${platform.isNative || !CLOUD_ON ? T`<button type="button" class="link-btn" data-act="school-import">${icon('upload')} تحديث ملف صفوف المدرسة</button>` : ''}
    </div>`;
  }
  // الخطوة ٢: شعب الصف المختار
  const g = p.grade;
  p.pick ||= new Set();
  const rows = sortedSections(r.grades[g]).map((x) => {
    const lab = sectionLabel(g, x); const has = mine.has(lab); const taken = !has && C.role !== 'head' ? reservedBy(`sec:${g}-${x}`) : ''; const on = has || p.pick.has(x);
    return T`<label class="list-item sec-row ${has ? 'mine' : ''} ${taken ? 'taken' : ''}"><input type="checkbox" class="check" data-sec="${x}" ${on && !taken ? 'checked' : ''} ${has || taken ? 'disabled' : ''}><span class="grow"><strong>الشعبة ${ar(x)}</strong><small>${students(r.grades[g][x].length)}${has ? T` · مضافة عندك` : ''}${taken ? T` · <b class="taken-by">محجوزة لـ ${esc(taken)}</b>` : ''}</small></span></label>`;
  }).join('');
  const n = p.pick.size;
  return T`${head(T`الصف ${gradeName(g)}`)}<div class="wrap stack school-secs">
    <p class="hint">حدّد الشعب اللي تدرّسها:</p>
    <div class="list">${rows}</div>
    <div class="sticky-save"><button type="button" class="btn primary lg block" data-act="school-save" ${n ? '' : 'disabled'}>${n ? T`حفظ ${ar(n)} شعبة في صفوفي` : tr('اختر شعبة أو أكثر')}</button></div>
  </div>`;
}
async function saveSchoolPick(p) {
  const r = S.meta.schoolRoster;
  if (!r || !p.grade || !p.pick || !p.pick.size) return;
  const mine = new Set(S.classes.map((c) => c.label));
  let added = 0;
  let found = 0;
  for (const x of sortedSections(r.grades[p.grade])) {
    if (!p.pick.has(x)) continue;
    const label = sectionLabel(p.grade, x);
    if (mine.has(label)) continue;
    if (C.role !== 'head' && reservedBy(`sec:${p.grade}-${x}`)) continue; // محجوزة لمعلم آخر
    const id = uid();
    const prev = S.share && S.share['sec:' + sectionOf(label)];
    if (prev) found++;
    S.classes.push({ id, label, names: (prev ? prev.names : r.grades[p.grade][x]).slice(0, MAX_STUDENTS) });
    S.grades[id] = prev ? localStore.sanitizeClassData(prev.data) : emptyClassData();
    await store.saveGrades(id, S.grades[id]);
    added++;
  }
  await saveClassesNow();
  { const sc = added === 1 ? tr('شعبة واحدة') : added === 2 ? tr('شعبتان') : added >= 3 && added <= 10 ? T`${ar(added)} شعب` : T`${ar(added)} شعبة`;
    toast(found ? T`أُضيفت ${sc} إلى صفوفك ✓ — ومعها درجاتها السابقة (${ar(found)})` : T`أُضيفت ${sc} إلى صفوفك ✓`); }
  S.stack = [{ name: 'home', p: {} }];
  render({ scrollTop: true });
  // طلاب نُقلوا للشعبة قبل ما يكون لها معلم: يصلون الآن (بلا انتظار إعادة فتح التطبيق)
  if (added && C.share) for (const k of shareOwn().keys()) await processInbox('xfer:' + k.slice(4));
}

// أول دخول (أو من الإعدادات): يختار المعلم اسم المستخدم وكلمة السر بنفسه
function openAccountSheet(first = false) {
  if (!C.sync || !C.session) return;
  const s = openSheet('<div data-ac></div>', { label: tr('اسم المستخدم وكلمة السر') });
  const paint = (err = '', vals = {}) => {
    s.sheet.querySelector('[data-ac]').innerHTML = T`<h2>${icon('user')} ${first ? tr('أهلًا! اختر اسمك وكلمة سرك') : tr('اسم المستخدم وكلمة السر')}</h2>
      <p class="hint">${first ? tr('دخلت بكلمة السر المبدئية. اختر الآن اسم مستخدم تتذكره وكلمة سر خاصة فيك — تستعملها في الجوال والكمبيوتر.') : tr('بعد التغيير تخرج الأجهزة الثانية، وتدخل فيها بالاسم وكلمة السر الجديدة.')}</p>
      <form class="stack" data-acform autocomplete="on">
        <div class="field"><label for="ac-u">اسم المستخدم (بالإنجليزي)</label><input id="ac-u" class="input" dir="ltr" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(vals.u ?? C.session.u)}" required><small class="hint">أحرف إنجليزية صغيرة وأرقام و . _ - مثل: ahmad أو t.sara</small></div>
        <div class="field"><label for="ac-p">كلمة السر الجديدة (٦ أحرف أو أرقام على الأقل)</label><input id="ac-p" class="input" dir="ltr" type="password" name="new-password" autocomplete="new-password" required></div>
        <div class="field"><label for="ac-p2">أعد كتابة كلمة السر</label><input id="ac-p2" class="input" dir="ltr" type="password" autocomplete="new-password" required></div>
        ${err ? `<p class="field-error" role="alert">${esc(err)}</p>` : ''}
        <button type="submit" class="btn primary lg block" data-acgo>حفظ</button>
      </form>`;
  };
  paint();
  s.sheet.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = (id) => (s.sheet.querySelector('#' + id) || {}).value || '';
    const u2 = cloud.normUser(q('ac-u')); const p1 = q('ac-p');
    if (!cloud.USER_RE.test(u2)) return paint(tr('اسم المستخدم: أحرف إنجليزية صغيرة وأرقام فقط (٣ أحرف على الأقل).'), { u: q('ac-u') });
    if (p1.length < 6) return paint(tr('كلمة السر قصيرة — ٦ أحرف أو أرقام على الأقل.'), { u: q('ac-u') });
    if (p1 !== q('ac-p2')) return paint(tr('كلمتا السر غير متطابقتين.'), { u: q('ac-u') });
    if (p1 === '12345678') return paint(tr('اختر كلمة سر غير الكلمة المبدئية.'), { u: q('ac-u') });
    const btn = s.sheet.querySelector('[data-acgo]');
    btn.disabled = true; btn.textContent = tr('جارٍ الحفظ والتشفير…');
    try {
      const r = await cloud.changeAccount(C.sync, { user2: u2, password: p1 });
      s.close();
      C.sync = null;
      if (r.session.eph) C.memMeta = null;
      else { await localStore.setMeta('cloudKey', r.key); await localStore.setMeta('cloudSync', null); S.meta.dataOwner = r.session.u; await localStore.setMeta('dataOwner', r.session.u).catch(() => {}); } // نفس المعلم باسم جديد
      await startCloud(r.session, r.key);
      render();
      toast(T`تم ✓ اسم المستخدم: ${r.session.u}`, { ms: 6000 });
      if (first) setTimeout(askDept, 400); // بعدها: اختيار القسم (لحساب جديد بلا قسم)
    } catch (err) {
      const code = err && err.code;
      paint(code === 'taken' ? tr('اسم المستخدم هذا مأخوذ — اختر اسمًا آخر.') : code === 'offline' ? tr('يحتاج اتصال بالإنترنت — حاول مرة ثانية.') : code === 'auth' ? tr('انتهت الجلسة — سجّل الدخول من جديد.') : tr('تعذّر الحفظ. حاول مرة ثانية.'), { u: q('ac-u') });
    }
  });
}

// إعادة رسم لا تقطع الكتابة
function softRender() {
  const a = document.activeElement;
  if (a && a.matches && a.matches('input, textarea, select') && main().contains(a)) { S.pendingRender = true; return; }
  render();
}
document.addEventListener('focusout', () => { if (S.pendingRender) { S.pendingRender = false; setTimeout(() => whenIdle(() => { if (!document.activeElement || !document.activeElement.matches('input, textarea, select')) render(); }), 50); } });

const CRIT = CONFIG.criteria.map((c) => ({ ...c, label: trCrit(c.label), short: trCrit(c.short) }));
// رصد ٤٠: البنود بعد التحويل (السلوك ٥، المشاركة ١٠، التطبيق ٢٥) بترتيب التقارير — k = فهرس البند في CRIT
const CONV = REPORT_ORDER.map((k) => ({ k, label: CRIT[k].label, short: CRIT[k].short, max: WEIGHTS[k] }));
const convCells = (d, i, cls = 'num muted-v') => { const cv = convertedCriteria(d, i); return CONV.map((x) => `<td class="${cls}" data-conv="${x.k}">${fmt(cv[x.k])}</td>`).join(''); };
/** يحدّث خانات البنود المحوّلة [data-conv] داخل عنصر بعد تعديل درجة */
const paintConv = (el, d, i) => { if (!el) return; const cv = convertedCriteria(d, i); el.querySelectorAll('[data-conv]').forEach((x) => { x.textContent = fmt(cv[+x.dataset.conv]); }); };
const FINS = CONFIG.finals.map((f) => ({ ...f, label: trCrit(f.label), short: f.short ? trCrit(f.short) : f.short }));
const WIDE = window.matchMedia('(min-width: 900px)');
const ASIDE = window.matchMedia('(min-width: 1181px)'); // عرض بطاقة الطالب بجانب الجدول

// ===================== الحالة =====================
const S = {
  classes: [],
  settings: { ...CONFIG.defaultSettings },
  grades: {},
  meta: {},
  share: {},          // بيانات الشعب المشتركة (مفكوكة برمز المدرسة) — للقسم ولمعلم جديد للشعبة
  sdocs: {},          // مستندات القسم المشتركة: المعلمون، سجل النقل، الطلاب المنقولون لكل شعبة
  pend: {},           // شعب نُقلت/حُرّرت من هذا الجهاز (تُرسل حالتها مرة)
  stack: [],          // [{name, p}]
  ui: { tab: {}, search: '', missingOnly: false, filter: 'all', fscope: 'week', selected: null, undo: null, sideHidden: deskPref('gfu-side') },
  saving: false,
  dirty: new Set(),
};

const cls = (id) => S.classes.find((c) => c.id === id);
const dataOf = (id) => (S.grades[id] ||= emptyClassData());
const uid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const route = () => S.stack[S.stack.length - 1] || { name: 'home', p: {} };
const ROOTS = ['home', 'dept', 'reports', 'live', 'tools', 'settings', 'classes']; // classes: تبويب «صفوفي» في تصميم الجوال الجديد فقط

function hasAnyGrades() {
  return S.classes.some((c) => progress(dataOf(c.id), c.names.length).filled > 0);
}
// الأسماء دائمًا بالترتيب الأبجدي: يرتّب الصف ويُنقل مع كل طالب درجاته وغيابه وملاحظاته. يرجع true إن تغيّر الترتيب
function sortClass(c) {
  const order = c.names.map((_, i) => i).sort((a, b) => arCompare(c.names[a], c.names[b]) || a - b);
  if (order.every((v, i) => v === i)) return false;
  c.names = order.map((i) => c.names[i]);
  S.grades[c.id] = remapData(dataOf(c.id), order);
  if (S.ui.selected && S.ui.selected.id === c.id) S.ui.selected = null;
  return true;
}
// كأس 🏆 عند اسم الأكثر نجومًا (تحدي بين الطلاب). يُحسب مرة لكل تغيير في بيانات الصف
const topCache = new WeakMap();
function isTopStar(d, n, i) {
  let h = topCache.get(d);
  if (!h || h.t !== d.t || h.n !== n) { h = { t: d.t, n, s: topStars(d, n) }; topCache.set(d, h); }
  return h.s.has(i);
}
const cupHTML = () => T`<span class="name-cup" title="الأكثر نجومًا" role="img" aria-label="الأكثر نجومًا">🏆</span>`;
function studentHasGrades(data, idx) {
  for (let w = 1; w <= ALL_WEEKS; w++) if (getItems(data, w, idx).some((v) => v != null)) return true;
  return getFin(data, idx).some((v) => v != null);
}
const haptic = (t) => { if (S.settings.haptics) platform.haptic(t); };

// ===================== الحفظ =====================
let saveTimer = null;
// يسجّل أن هناك درجات/تعديلات لم تدخل في نسخة احتياطية بعد
function noteChange() {
  S.sessionChanged = true;
  if (!S.meta.changedSinceBackup) {
    S.meta.changedSinceBackup = new Date().toISOString();
    store.setMeta('changedSinceBackup', S.meta.changedSinceBackup).catch(() => {});
  }
}
function markDirty(classId) {
  noteChange();
  S.dirty.add(classId);
  setSaveState('saving');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, CONFIG.saveDebounceMs);
  setTimeout(syncFilter, 0);
  ndRailDotsSoon();
}
async function flushSave() {
  const ids = [...S.dirty];
  S.dirty.clear();
  try {
    for (const id of ids) if (cls(id)) await store.saveGrades(id, dataOf(id));
    setSaveState(S.dirty.size ? 'saving' : 'saved');
  } catch {
    setSaveState('error');
    toast(tr('تعذّر الحفظ. تأكد من وجود مساحة كافية على الجهاز.'), { err: true });
  }
}
function setSaveState(st) {
  S.saving = st;
  document.querySelectorAll('[data-save-state]').forEach((el) => paintSave(el));
}
function paintSave(el) {
  const st = S.saving;
  el.className = 'save-state' + (st === 'saved' ? ' ok' : '');
  el.innerHTML = st === 'saving' ? tr('جارٍ الحفظ…') : st === 'error' ? T`${icon('warn')} لم يُحفظ` : st === 'saved' ? T`${icon('check')} محفوظ` : '';
}
async function saveClassesNow() { noteChange(); await store.saveClasses(S.classes); autoPlans(); if (S.meta.timetable) syncReminders().catch(() => {}); }

// ===== خطة توزيع المنهج: عنوان الدرس لكل أسبوع حسب الصف =====
// تملأ الأسابيع الفارغة فقط (أو كلها عند overwrite). ترجع عدد الأسابيع التي عُبّئت.
function fillLessons(c, overwrite = false) {
  const lessons = planFor(c.label);
  if (!lessons) return 0;
  const d = dataOf(c.id);
  let n = 0;
  lessons.forEach((text, i) => {
    const w = i + 1;
    if (w > ALL_WEEKS || !text) return;
    const cur = getWeekMeta(d, w).lesson;
    if (cur === text || (cur && !overwrite)) return;
    setWeekMeta(d, w, 'lesson', text);
    n++;
  });
  if (n) markDirty(c.id);
  return n;
}
// تلقائيًا: مرة واحدة لكل صف (الصفوف الجديدة أيضًا) — لا تعيد ما مسحه المعلم بنفسه
function autoPlans() {
  if (REMOTE || !S.booted) return 0;
  if (C.session && C.dept !== 'cs') return 0; // خطط الدروس الجاهزة لقسم الحاسوب فقط (أو بلا حساب)
  const done = new Set(Array.isArray(S.meta.planDone) ? S.meta.planDone : []);
  let n = 0; let changed = false;
  for (const c of S.classes) {
    if (done.has(c.id)) continue;
    done.add(c.id); changed = true;
    n += fillLessons(c, false);
  }
  if (changed) { S.meta.planDone = [...done]; store.setMeta('planDone', S.meta.planDone).catch(() => {}); }
  return n;
}
function openPlanSheet() {
  const rows = S.classes.map((c) => {
    const g = gradeOf(c.label);
    const ok = g && planFor(c.label);
    return `<div class="list-item"><span class="grow"><strong>${esc(c.label)}</strong><small>${ok ? `${tr('خطة الصف')} ${g}` : tr('لا توجد خطة لهذا الصف')}</small></span>${ok ? icon('check') : ''}</div>`;
  }).join('');
  const s = openSheet(T`<h2>عناوين الدروس من خطة المنهج</h2>
    <p>${esc(PLAN_NAME)} — الأسابيع ١ إلى ١٠. يُعرف الصف من اسمه (السادس، السابع، الثامن، التاسع).</p>
    <div class="list">${rows || `<p class="hint" style="padding:12px">${tr('لا توجد صفوف بعد')}</p>`}</div>
    <div class="actions" style="flex-direction:column">
      <button type="button" class="btn primary" data-pl="fill">تعبئة الأسابيع الفارغة</button>
      <button type="button" class="btn danger-ghost" data-pl="over">استبدال كل العناوين بالخطة</button>
    </div>`, { label: tr('خطة المنهج') });
  s.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pl]');
    if (!b) return;
    const over = b.dataset.pl === 'over';
    if (over && !(await confirmDialog({ title: tr('استبدال كل عناوين الدروس؟'), text: tr('ستُستبدل عناوين الأسابيع ١–١٠ بعناوين الخطة في كل الصفوف التي لها خطة، حتى التي كتبتها بنفسك.'), ok: tr('استبدال') }))) return;
    let n = 0;
    for (const c of S.classes) n += fillLessons(c, over);
    s.close();
    softRender();
    toast(n ? T`عُبّئ عنوان الدرس في ${ar(n)} أسبوع` : tr('كل العناوين معبّأة من قبل'));
  });
}
async function saveSettingsNow() { await store.saveSettings(S.settings); }
window.addEventListener('pagehide', () => { if (S.dirty.size) flushSave(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && S.dirty.size) flushSave(); });

// ===================== المظهر =====================
function applyTheme() {
  const r = document.documentElement;
  if (S.settings.theme === 'auto') delete r.dataset.theme; else r.dataset.theme = S.settings.theme;
  if (S.settings.textScale === 'large') r.dataset.text = 'large'; else delete r.dataset.text;
}

// ===================== التنقل =====================
function go(name, p = {}, { replace = false } = {}) {
  if (ROOTS.includes(name)) {
    S.stack = [{ name, p }];
    history.replaceState({ depth: 1 }, '');
  } else if (replace && S.stack.length > 1) {
    S.stack[S.stack.length - 1] = { name, p };
    history.replaceState({ depth: S.stack.length }, '');
  } else {
    S.stack.push({ name, p });
    history.pushState({ depth: S.stack.length }, '');
  }
  S.ui.search = '';
  render({ scrollTop: true });
}
function back() {
  if (S.stack.length > 1) { history.back(); return true; }
  return false;
}
window.addEventListener('popstate', () => {
  if (hasSheet()) closeTopSheet();
  if (S.stack.length > 1) {
    const leaving = route();
    if (leaving.name === 'editor' && leaving.p.dirty && !leaving.p.confirmedLeave) {
      // نمنع فقدان التعديلات: نرجع الحالة ونسأل
      history.pushState({ depth: S.stack.length }, '');
      confirmDialog({ title: tr('تجاهل التعديلات؟'), text: tr('لم تحفظ التغييرات على الصف.'), ok: tr('تجاهل'), danger: true }).then((yes) => {
        if (yes) { leaving.p.confirmedLeave = true; history.back(); }
      });
      return;
    }
    S.stack.pop();
    S.ui.search = '';
    render({ scrollTop: true });
    if (leaving.name === 'class' && S.sessionChanged && S.meta.changedSinceBackup) {
      S.sessionChanged = false;
      toast(tr('الدرجات محفوظة على الجهاز. احفظ نسخة احتياطية؟'), { ms: 7000, action: { label: tr('احفظ نسخة'), fn: doBackup } });
    }
  }
});
platform.onBack(() => {
  if (closeTopSheet()) return true;
  return back();
});

// ===================== الرسم =====================
const main = () => document.getElementById('main');

function render({ scrollTop = false } = {}) {
  const r = route();
  if ((IOS_WEB || (NATIVE_GATE && !S.meta.noAccount)) && !C.session && r.name !== 'guide') {
    main().className = 'main no-tabbar gate-main';
    document.body.classList.add('no-tabbar');
    document.getElementById('tabbar').classList.add('hide');
    main().innerHTML = LoginGate();
    bindLoginForm(main().querySelector('.gate-card'));
    renderNav();
    return;
  }
  const screens = { dept: Dept, school: School, schedule: Schedule, home: Home, reports: Reports, tools: Tools, class: ClassScreen, student: StudentScreen, editor: Editor, settings: Settings, live: Live, transferOut: TransferOut, transferIn: TransferIn, guide: Guide, classes: ClassesM };
  const fn = screens[r.name] || Home;
  const isRoot = ROOTS.includes(r.name);
  main().className = 'main' + (isRoot ? '' : ' no-tabbar') + (r.name === 'class' && WIDE.matches && cls(r.p.id) && cls(r.p.id).names.length ? ' desk-class' : '');
  document.body.classList.toggle('no-tabbar', !isRoot);
  document.getElementById('tabbar').classList.toggle('hide', !isRoot);
  main().innerHTML = shareBarHTML() + `<div class="screen-enter">${fn(r.p)}</div>`;
  renderNav();
  main().querySelectorAll('[data-save-state]').forEach(paintSave);
  if (scrollTop) window.scrollTo(0, 0);
  const after = afterRender[r.name];
  if (after) after(r.p);
  sendPresence();
}
const afterRender = {};

function shareBarHTML() {
  if (REMOTE || route().name === 'live' || !['connected', 'resuming', 'lost'].includes(L.phase)) return '';
  const txt = L.phase === 'connected' ? tr('الكمبيوتر متصل') : L.phase === 'resuming' && !resumeSlow() ? tr('جارٍ إعادة الاتصال بالكمبيوتر…') : tr('انقطع الاتصال بالكمبيوتر');
  return T`<div class="share-bar ${L.phase}" data-share-bar><span class="dot"></span><button type="button" class="share-txt" data-act="nav" data-to="live">${txt}</button><button type="button" class="share-stop" data-act="live-stop-quick">إيقاف المشاركة</button></div>`;
}
function renderShareBar() {
  const bar = document.querySelector('[data-share-bar]');
  const html = shareBarHTML();
  if (bar) { if (html) bar.outerHTML = html; else bar.remove(); }
  else if (html) main().insertAdjacentHTML('afterbegin', html);
}

// تفضيلات شكل سطح المكتب (إخفاء القائمة/لوحة الأدوات) — لهذا المتصفح فقط
function deskPref(k) { try { return localStorage.getItem(k) === '1'; } catch { return false; } }
function setDeskPref(k, on) { try { localStorage.setItem(k, on ? '1' : '0'); } catch { /* */ } }

function renderNav() {
  const cur = ROOTS.includes(route().name) ? route().name : (S.stack[0] || {}).name;
  const items = [['home', 'users', tr('الصفوف')], ...(C.role === 'head' && C.session ? [['dept', 'shield', tr('القسم')]] : []), ['reports', 'sheet', tr('التقارير')], ['live', 'monitor', REMOTE ? tr('عرض للطلاب') : IOS_WEB ? tr('الكمبيوتر') : tr('العرض')], ['tools', 'bolt', tr('الإدارة')], ['settings', 'gear', tr('الإعدادات')]];
  // رئيس القسم: بلا «الكمبيوتر/العرض» (يتابع من «القسم»)، والكمبيوتر بلا «العرض»
  const btns = ND_M && !REMOTE ? ndmTabs(cur) : items.filter(([n]) => !(n === 'live' && ((DESK_WEB && WIDE.matches) || (C.role === 'head' && C.session)))).map(([n, ic, label]) => `<button type="button" class="tab" data-act="nav" data-to="${n}" ${cur === n ? 'aria-current="page"' : ''} title="${esc(label)}"><span class="tab-ico">${icon(ic)}</span><span class="tab-label">${label}</span></button>`).join('');
  document.getElementById('tabbar').innerHTML = btns;
  document.getElementById('tabbar').classList.toggle('six', (btns.match(/data-act="nav"/g) || []).length > 5);
  const mini = deskPref('gfu-rail');
  document.body.classList.toggle('rail-mini', mini);
  // الترتيب: الشعار (وزر إخفاء صغير) ← التنقل (+ لوحة الأدوات في شاشة الصف) ← تحت: حالة الحفظ والحساب ثم رقم الإصدار
  const onClass = route().name === 'class' && WIDE.matches;
  const sideBtn = onClass && !ND ? T`<button type="button" class="tab rail-side" data-act="side-toggle" aria-pressed="${!S.ui.sideHidden}" title="${S.ui.sideHidden ? tr('إظهار لوحة الأدوات') : tr('إخفاء لوحة الأدوات')}"><span class="tab-ico">${icon('sidebar')}</span><span class="tab-label">لوحة الأدوات</span></button>` : '';
  document.body.classList.toggle('cloud-desk', !!(DESK_WEB && C.session));
  document.body.classList.toggle('cloud-on', !!C.session); // مؤشر حفظ واحد: حالة الحساب بدل «محفوظ» المحلي
  const user = C.session ? esc(C.session.u) : '';
  const acct = !CLOUD_ON ? '' : C.session
    ? T`<div class="rail-account">
        <div class="ra-sync s-${C.state}" data-ra-sync>${raSyncHTML()}</div>
        <div class="ra-row">
          <button type="button" class="ra-user" data-act="nav" data-to="settings" title="${user}"><span class="ra-avatar">${icon('user')}</span><span class="tab-label" dir="ltr">${user}</span></button>
          ${DESK_WEB ? T`<button type="button" class="ra-logout" data-act="cloud-logout" title="${tr('تسجيل الخروج')}" aria-label="${tr('تسجيل الخروج')}">${icon('logout')}</button>` : ''}
        </div>
        ${DESK_WEB ? T`<div class="ra-timer tab-label" title="${railTip()}"><span>خروج تلقائي بعد</span><b class="num" data-cloud-timer dir="ltr">${fmtLeft(cloudLeftMs())}</b></div>` : ''}
      </div>`
    : T`<button type="button" class="tab rail-acct login" data-act="cloud-login" title="${tr('تسجيل الدخول')}"><span class="tab-ico">${icon('user')}</span><span class="tab-label">تسجيل الدخول</span></button>`;
  const foot = REMOTE ? T`<span class="remote-note">${icon('phone')} <span><b>متصل بجوالك</b> — كل التعديلات تُحفظ في جوالك</span></span>`
    : platform.isNative ? T`الإصدار ${ar(CONFIG.version)}` : T`<button type="button" class="ver-check" data-act="update-check" title="${tr('ابحث عن تحديث')}">${icon('refresh')} الإصدار ${ar(CONFIG.version)} · تحديث</button>`;
  if (ndDesk()) { document.getElementById('rail').innerHTML = ndRailHTML({ items, foot, sideBtn, mini }); return; }
  document.getElementById('rail').innerHTML = T`<div class="brand"><img src="icons/icon-192.png" alt=""><span>${esc(tr(CONFIG.appName))}</span>
      <button type="button" class="rail-toggle" data-act="rail-toggle" aria-expanded="${!mini}" title="${mini ? tr('إظهار القائمة') : tr('إخفاء القائمة')}" aria-label="${mini ? tr('إظهار القائمة') : tr('إخفاء القائمة')}">${icon(mini ? 'menu' : 'sidebar')}</button></div>
    <nav class="rail-nav">${btns}${sideBtn}</nav>
    <div class="rail-bottom">${acct}<div class="rail-foot">${foot}</div></div>`;
}

// ===================== التصميم الجديد على الكمبيوتر: القائمة الجانبية و«اليوم» (الأنماط في nd-home.css) =====================
function ndDesk() { return ND && WIDE.matches && !document.documentElement.classList.contains('nd-m'); }
const ND_SVG = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
};
const ndIcon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ND_SVG[n]}</svg>`;
/** علامة «!» صغيرة: الشرح يطلع عند التأشير أو التركيز (النص مترجم مسبقًا) */
const ndHint = (t) => `<span class="tip" tabindex="0" role="note" aria-label="${esc(t)}" data-tip="${esc(t)}">!</span>`;
const ndHM = (hm) => String(hm).replace(/^0(\d)/, '$1');
const ND_ORD = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة', 'الحادية عشرة', 'الثانية عشرة'];
/** «الثالثة والرابعة» (بالإنجليزية: Periods 3–4) */
function ndPer(x) {
  if (!x.p) return ar(ndHM(x.t));
  if (lang() === 'en') return x.span === 2 ? `Periods ${x.p}–${x.p + 1}` : `Period ${x.p}`;
  return x.span === 2 ? `${ND_ORD[x.p - 1]} و${ND_ORD[x.p]}` : ND_ORD[x.p - 1];
}
const ndLessonName = (x) => (lang() === 'en' || !x.p ? ndPer(x) : `الحصة ${ndPer(x)}`);
/** أسبوع المعلم الحالي: آخر أسبوع رُصد فيه أي شيء في أي صف (وإلا الأول) */
function ndWeek() {
  let w = 0;
  for (const c of S.classes) {
    const d = S.grades[c.id];
    if (!d || !c.names.length) continue;
    for (let x = ALL_WEEKS; x > w; x--) if (c.names.some((_, i) => isAbsent(d, x, i) || getItems(d, x, i).some((v) => v !== null))) { w = x; break; }
  }
  return w || 1;
}
/** حالة صف في أسبوع: done مكتمل، part ناقص، none ما بدأ — مع نسبة الرصد والغياب والنجوم */
function ndWeekStat(c, w) {
  const n = c.names.length; const d = S.grades[c.id];
  let filled = 0; let abs = 0; let stars = 0;
  if (d) for (let i = 0; i < n; i++) { filled += getItems(d, w, i).filter((v) => v !== null).length; if (isAbsent(d, w, i)) abs++; if (isStar(d, w, i)) stars++; }
  const total = n * ITEMS;
  const st = !n || !filled ? 'none' : filled >= total ? 'done' : 'part';
  return { n, abs, stars, st, pct: st === 'done' ? 100 : total ? Math.min(99, Math.round((filled / total) * 100)) : 0 };
}
/** الحصة الجارية الآن (حصتي أو احتياط آخذه) */
function ndNowLesson() {
  if (REMOTE || C.loading) return null;
  const now = new Date();
  if (!isSchoolDay(now)) return null;
  const hm = nowHM(); const k = todayK();
  const covers = meU() ? myCovers().filter((r) => r.date === k).flatMap((r) => r.lessons) : [];
  return [...myLessons(k).filter((x) => !x.meet), ...covers].find((x) => x.t <= hm && hm < x.end) || null;
}
// تفاصيل الحصة (الصف، الوقت، الباقي، وقت الدخول) مخفية افتراضيًا: الطلاب قد يشوفون الشاشة — ولا تُحفظ
let ndEye = false;
function ndLessonCard() {
  const x = ndNowLesson();
  if (!x) return '';
  const mins = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
  const d = new Date(); const cur = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  const s = mins(x.t); const e = mins(x.end);
  const pct = Math.max(0, Math.min(100, Math.round(((cur - s) / Math.max(1, e - s)) * 100)));
  const left = Math.max(0, Math.ceil(e - cur));
  let inAt = '';
  const t0 = Number(C.session && C.session.t) || 0;
  if (t0) { const td = new Date(t0); const tm = td.getHours() * 60 + td.getMinutes(); if (dayKeyOf(td) === todayK() && tm >= s - 10 && tm < e) inAt = `${td.getHours()}:${pad2(td.getMinutes())}`; }
  const lbl = ndEye ? tr('إخفاء تفاصيل الحصة') : tr('إظهار تفاصيل الحصة');
  return `<div class="me-lesson" data-testid="rail-lesson">
    <div class="me-row me-head"><b>${esc(ndLessonName(x))}</b><button type="button" class="me-eye" data-act="lesson-eye" aria-pressed="${ndEye}" aria-label="${esc(lbl)}" title="${esc(lbl)}">${icon(ndEye ? 'eyeOff' : 'eye')}</button></div>
    <div class="bar ${x.span === 2 ? 'two' : ''}" role="progressbar" aria-label="${esc(tr('الوقت المنقضي من الحصة'))}" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
    <div class="me-det" ${ndEye ? '' : 'hidden'}>
      <div class="me-row"><span>${esc(x.label)}</span><span class="num">${ar(ndHM(x.t))} – ${ar(ndHM(x.end))}</span></div>
      <div class="me-row"><span class="num">${esc(T`باقي ${ar(left)} د`)}${ndHint(tr('وقت الحصة من جدول المدرسة. الشريط يبين كم مضى منها'))}</span></div>
      ${inAt ? `<div class="me-in num">${esc(T`دخلت الحصة ${ar(inAt)} ✓`)}</div>` : ''}
    </div></div>`;
}
function ndPaintLesson() { document.querySelectorAll('[data-rail-lesson]').forEach((el) => { el.innerHTML = ndLessonCard(); }); }
setInterval(() => { if (document.visibilityState === 'visible' && ndDesk()) ndPaintLesson(); }, 20 * 1000);
function ndIsDark() { const t = S.settings.theme; return t === 'dark' || (t !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches); }
function ndRailHTML({ items, foot, sideBtn, mini }) {
  const r = route();
  const curCls = r.p && r.p.id && cls(r.p.id) && ['class', 'student', 'editor', 'transferOut', 'transferIn'].includes(r.name) ? r.p.id : null;
  const root = ROOTS.includes(r.name) ? r.name : (S.stack[0] || {}).name;
  const navBtn = (n, ic, label) => `<button type="button" class="tab" data-act="nav" data-to="${n}" ${!curCls && root === n ? 'aria-current="page"' : ''} title="${esc(label)}"><span class="tab-ico">${ic}</span><span class="tab-label">${esc(label)}</span></button>`;
  const w = ndWeek();
  const stTxt = { done: tr('الأسبوع مكتمل'), part: tr('الأسبوع ناقص'), none: tr('ما بدأ') };
  const clsBtns = S.classes.map((c) => {
    const s = ndWeekStat(c, w);
    return `<button type="button" class="tab rail-cls" data-act="rail-class" data-id="${esc(c.id)}" ${curCls === c.id ? 'aria-current="page"' : ''} title="${esc(c.label)}"><span class="tab-ico rc-ico">${icon('users')}</span><span class="tab-label">${esc(c.label)}</span><span class="dot ${s.st}" role="img" aria-label="${esc(stTxt[s.st])}"></span></button>`;
  }).join('');
  const others = items.filter(([n]) => n !== 'home' && !(n === 'live' && ((DESK_WEB && WIDE.matches) || (C.role === 'head' && C.session)))).map(([n, ic, label]) => navBtn(n, icon(ic), label)).join('');
  const name = String(S.settings.teacher || (C.session && C.session.u) || '').trim();
  const nC = S.classes.length;
  const cc = nC === 1 ? tr('صف واحد') : nC === 2 ? tr('صفّان') : nC ? T`${ar(nC)} صفوف` : '';
  const unit = C.session && C.dept ? deptName(C.dept) : S.settings.subject ? subjectLabel(S.settings.subject) : '';
  const sub = [unit, cc].filter(Boolean).join(' · ');
  const dark = ndIsDark();
  const tl = dark ? tr('الوضع الفاتح') : tr('الوضع الداكن');
  // حالة الحفظ والحساب كما هي (data-ra-sync / data-cloud-timer / cloud-logout) — الشكل فقط جديد
  const acct = !CLOUD_ON ? '' : C.session
    ? `<div class="rail-account nd-acct"><div class="ra-sync s-${C.state}" data-ra-sync>${raSyncHTML()}</div>${DESK_WEB ? `<div class="ra-row"><div class="ra-timer" title="${esc(railTip())}"><span>${esc(tr('خروج تلقائي بعد'))}</span><b class="num" data-cloud-timer dir="ltr">${fmtLeft(cloudLeftMs())}</b></div><button type="button" class="ra-logout" data-act="cloud-logout" title="${esc(tr('تسجيل الخروج'))}" aria-label="${esc(tr('تسجيل الخروج'))}">${icon('logout')}</button></div>` : ''}</div>`
    : `<button type="button" class="tab rail-acct login" data-act="cloud-login" title="${esc(tr('تسجيل الدخول'))}"><span class="tab-ico">${icon('user')}</span><span class="tab-label">${esc(tr('تسجيل الدخول'))}</span></button>`;
  const me = REMOTE ? '' : `<div class="me"><div class="me-top"><div class="me-who">${name ? `<b dir="auto">${esc(name)}</b>` : ''}${sub ? `<div class="muted">${esc(sub)}</div>` : ''}</div><button type="button" class="theme-btn" data-act="theme-flip" aria-label="${esc(tl)}" title="${esc(tl)}">${ndIcon(dark ? 'sun' : 'moon')}</button></div><div data-rail-lesson>${ndLessonCard()}</div></div>`;
  const tglL = mini ? tr('إظهار القائمة') : tr('إخفاء القائمة');
  return `<div class="brand"><span class="brand-name">${esc(tr(CONFIG.appName))}</span>
      <button type="button" class="rail-toggle" data-act="rail-toggle" aria-expanded="${!mini}" title="${esc(tglL)}" aria-label="${esc(tglL)}">${icon(mini ? 'menu' : 'sidebar')}</button></div>
    <nav class="rail-nav">${navBtn('home', ndIcon('sun'), tr('اليوم'))}
      ${nC ? `<div class="rail-label">${esc(tr('صفوفي'))}${ndHint(tr('النقطة جنب الصف: أخضر = الأسبوع مكتمل، برتقالي = ناقص، رمادي = ما بدأ'))}</div>${clsBtns}` : ''}
      <div class="rail-label">${esc(tr('أخرى'))}</div>${others}${sideBtn}</nav>
    <div class="rail-bottom">${me}${acct}<div class="rail-foot">${foot}</div></div>`;
}
/** نقاط حالة الصفوف في القائمة بعد الرصد: تحديث خفيف (أصناف النقاط فقط، بلا إعادة رسم) بعد توقف الكتابة */
let ndDotsTimer = 0;
function ndRailDotsSoon() {
  if (!ND) return;
  clearTimeout(ndDotsTimer);
  ndDotsTimer = setTimeout(() => {
    const btns = document.querySelectorAll('#rail .rail-cls[data-id]');
    if (!btns.length) return;
    const w = ndWeek();
    const stTxt = { done: tr('الأسبوع مكتمل'), part: tr('الأسبوع ناقص'), none: tr('ما بدأ') };
    btns.forEach((b) => {
      const c = cls(b.dataset.id); const dot = b.querySelector('.dot');
      if (!c || !dot) return;
      const st = ndWeekStat(c, w).st;
      if (dot.classList.contains(st)) return;
      dot.className = `dot ${st}`; dot.setAttribute('aria-label', stTxt[st]);
    });
  }, 450);
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act="rail-class"], [data-act="theme-flip"], [data-act="lesson-eye"]');
  if (!el || el.disabled) return;
  const a = el.dataset.act;
  if (a === 'lesson-eye') {
    ndEye = !ndEye; ndPaintLesson();
    const b = document.querySelector('[data-act="lesson-eye"]'); if (b) b.focus({ preventScroll: true });
  } else if (a === 'theme-flip') {
    S.settings.theme = ndIsDark() ? 'light' : 'dark';
    applyTheme();
    if (route().name === 'settings') render(); else renderNav();
    const b = document.querySelector('[data-act="theme-flip"]'); if (b) b.focus({ preventScroll: true });
    saveSettingsNow().catch(() => {});
  } else if (a === 'rail-class') {
    const id = el.dataset.id; const r = route();
    if (!cls(id) || (r.name === 'class' && r.p.id === id)) return;
    S.ui.selected = null; setFilter('all');
    go('class', { id }, { replace: S.stack.length > 1 });
  }
});
/** «حصص اليوم» على الكمبيوتر: عنوان + أزرار الاحتياط، ثم مربعات الحصص، ثم الطلبات (بطاقات برتقالية) */
function ndDayHTML(o) {
  const { view, key, tK, nK, hm, todaySchool, mineOn, covers, hasTt, empty, openHTML, mineHTML, coversHTML, canAsk, absentLabel, leftFree } = o;
  const rows = (view === 'today' && !todaySchool ? [] : myLessons(key)).map((x) => {
    const r = mineOn.find((q) => q.lessons.some((y) => lessonId(y) === lessonId(x)));
    const done = key === tK && x.end <= hm; const now = key === tK && x.t <= hm && hm < x.end;
    let c = done ? 'done' : now ? 'now' : ''; let tag = done ? tr('تم ✓') : now ? tr('الحين') : '';
    if (x.meet) c += ' meet';
    else if (r && r.takenBy) { c += ' covered'; tag = T`يغطيها ${r.takenBy.name}`; } else if (r) { c += ' pending'; tag = tr('بانتظار معلم احتياط'); }
    const own = !x.meet && S.classes.find((k) => k.label === x.label);
    const inner = `<span class="sd-time num">${ar(ndHM(x.t))}</span><strong>${esc(x.label)}</strong><small>${esc(ndPer(x))}${tag ? ` · <b>${esc(tag)}</b>` : ''}</small>`;
    return { t: x.t, html: own ? `<button type="button" class="sd-row tl ${c}" data-t="${esc(x.t)}" data-act="open-class" data-id="${esc(own.id)}">${inner}</button>` : `<div class="sd-row tl ${c}" data-t="${esc(x.t)}">${inner}</div>` };
  });
  for (const r of covers.filter((q) => q.date === key)) {
    for (const x of r.lessons) {
      const done = key === tK && x.end <= hm;
      rows.push({ t: x.t, html: `<div class="sd-row tl cover ${done ? 'done' : ''}" data-t="${esc(x.t)}" data-testid="sd-cover"><span class="sd-time num">${ar(ndHM(x.t))}</span><strong>${esc(x.label)}</strong><small>${esc(ndPer(x))} · <b>${esc(T`احتياط: بتاخذ حصة ${r.from.name}`)}</b></small></div>` });
    }
  }
  rows.sort((a, b) => a.t.localeCompare(b.t));
  const list = hasTt || covers.length ? `<div class="sd-list tl-grid" data-day="${key}">${rows.length ? rows.map((x) => x.html).join('') : `<p class="hint sd-empty">${esc(empty)}</p>`}</div>` : '';
  C.myDaySeg = hasTt || covers.length ? `<div class="seg sd-seg" role="group" aria-label="${esc(tr('حصصي'))}"><button type="button" data-act="day-view" data-v="today" aria-pressed="${view === 'today'}">${esc(tr('اليوم'))}</button><button type="button" data-act="day-view" data-v="next" aria-pressed="${view === 'next'}">${esc(dayLabel(nK))}</button></div>` : '';
  const acts = canAsk ? `<div class="sd-actions"><button type="button" class="btn sd-btn" data-act="sub-absent">${esc(absentLabel)}</button>${leftFree.length ? `<button type="button" class="btn sd-btn sd-urgent" data-act="sub-urgent">${esc(tr('استئذان طارئ'))}</button>` : ''}</div>` : '';
  const title = T`حصص ${dayWord(key)}`; // «حصص اليوم» / «حصص بكرة» / «حصص الأحد»
  return `<section class="my-day nd-day" data-testid="my-day" aria-label="${esc(tr('حصصي'))}">
    <div class="h2row"><h2>${esc(title)}${list ? ndHint(tr('من جدول المدرسة. الإطار = الحصة الحين، والبرتقالي = حصة احتياط')) : ''}</h2>${acts}</div>
    ${list}${openHTML}${mineHTML}${coversHTML}</section>`;
}
function ndClassCard(c) {
  const w = ndWeek(); const s = ndWeekStat(c, w);
  let nextT = '';
  if (s.n && s.st === 'none' && isSchoolDay(new Date())) { const hm = nowHM(); const x = myLessons(todayK()).find((y) => !y.meet && y.label === c.label && y.t > hm); if (x) nextT = T`الحصة ${ar(ndHM(x.t))}`; }
  const left = !s.n ? `${icon('plus')} ${esc(tr('أضف الطلاب'))}` : esc(s.st === 'done' ? tr('مكتمل ✓') : s.st === 'part' ? T`الرصد ${ar(s.pct)}%` : tr('ما بدأ'));
  const right = s.n && s.st !== 'none' ? T`غياب ${ar(s.abs)} · نجوم ${ar(s.stars)}` : nextT;
  return `<article class="card class-card tap nd-cc" data-act="open-class" data-id="${c.id}" role="button" tabindex="0" aria-label="${esc(c.label)}">
    <h3>${esc(c.label)}</h3>
    <div class="cc-meta">${s.n ? `${esc(students(s.n))} · ${esc(T`الأسبوع ${ar(w)}`)}` : esc(tr('بلا طلاب بعد'))}</div>
    <div class="progress ${s.st}" role="progressbar" aria-label="${esc(tr('نسبة الرصد'))}" aria-valuenow="${s.pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${s.pct}%"></span></div>
    <div class="cc-foot"><span class="cc-where ${s.st}">${left}</span>${right ? `<span class="num">${esc(right)}</span>` : ''}</div>
  </article>`;
}
function ndHomeHTML(body) {
  C.myDaySeg = '';
  const day = myDayCard();
  const tName = String(S.settings.teacher || '').replace(/^\s*(أ\.|أ\s|الأستاذ|استاذ|أستاذ)\s*/, '').trim();
  const d = new Date();
  let dm = '';
  try { dm = d.toLocaleDateString(lang() === 'en' ? 'en-GB' : 'ar-KW-u-nu-latn', { day: 'numeric', month: 'long' }); } catch { dm = `${d.getDate()}/${d.getMonth() + 1}`; }
  const date = `${tr(DAYS[d.getDay()])} ${dm}${S.classes.length ? ' · ' + T`الأسبوع ${ar(ndWeek())}` : ''}`;
  const g = d.getHours() < 12 ? tr('صباح الخير') : tr('مساء الخير');
  const hello = tName ? T`${g}، أ. ${tName}` : g;
  return `<header class="appbar nd-hero"><div class="appbar-row">
      <div class="nd-hello"><div class="nd-date">${esc(date)}</div><h1>${esc(hello)}</h1></div>
      <div class="nd-hero-acts">${C.myDaySeg}${bellBtn()}</div>
    </div></header>
    <div class="wrap stack home-wrap nd-home">
      ${movedHTML()}
      ${day}
      ${S.classes.length ? `<h2 class="nd-h2">${esc(tr('صفوفي'))}</h2>` : ''}
      ${body}
      <p class="hint version-line num" data-testid="app-version">${platform.isNative || REMOTE ? T`الإصدار ${ar(CONFIG.version)}` : T`<button type="button" class="ver-check" data-act="update-check">${icon('refresh')} الإصدار ${ar(CONFIG.version)} · ابحث عن تحديث</button>`}</p>
    </div>`;
}

function appbar({ title, sub = '', backBtn = true, actions = '', save = false }) {
  return `<header class="appbar"><div class="appbar-row">
    ${backBtn ? T`<button type="button" class="icon-btn" data-act="back" aria-label="رجوع">${icon('back')}</button>` : ''}
    <h1>${esc(title)}${sub ? `<span class="sub">${sub}</span>` : ''}</h1>
    ${save ? (C.session ? cloudChip() : '<span data-save-state></span>') : ''}
    ${actions}
    ${REMOTE ? `<div class="host-ctl" data-host>${hostCtlHTML()}</div>` : ''}
  </div></header>`;
}

window.addEventListener('scroll', () => {
  const bar = document.querySelector('.appbar');
  if (bar) bar.classList.toggle('scrolled', window.scrollY > 4);
}, { passive: true });

// ===================== رسوم الحالات الفارغة =====================
const ART_EMPTY = `<svg class="art" viewBox="0 0 200 150" aria-hidden="true">
  <rect x="38" y="20" width="124" height="110" rx="14" fill="var(--primary-soft)"/>
  <rect x="56" y="38" width="88" height="10" rx="5" fill="var(--primary)" opacity=".85"/>
  <rect x="56" y="60" width="70" height="8" rx="4" fill="var(--border)"/>
  <rect x="56" y="78" width="80" height="8" rx="4" fill="var(--border)"/>
  <rect x="56" y="96" width="56" height="8" rx="4" fill="var(--border)"/>
  <circle cx="150" cy="112" r="22" fill="var(--success)"/>
  <path d="M140 112l7 7 13-14" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
const ART_USERS = `<svg class="art" viewBox="0 0 200 150" aria-hidden="true">
  <circle cx="100" cy="58" r="26" fill="var(--primary-soft)"/><circle cx="100" cy="52" r="12" fill="var(--primary)"/>
  <path d="M78 78c4-12 40-12 44 0" fill="var(--primary)"/>
  <circle cx="52" cy="80" r="18" fill="var(--chip)"/><circle cx="148" cy="80" r="18" fill="var(--chip)"/>
  <rect x="40" y="112" width="120" height="12" rx="6" fill="var(--border)"/>
</svg>`;

// =====================================================================
// الشاشة ١ — الرئيسية
// =====================================================================
// ===================== التنبيهات (الجرس في رأس الرئيسية) =====================
// كل ما كان يظهر فوق الصفوف صار في نافذة الجرس، مع وقت ظهوره أول مرة، ورقم على الجرس للجديد منها
function homeAlerts() {
  const st = S.settings;
  const alerts = [];
  if (!REMOTE) for (const r of openSubsForMe()) alerts.push(['sub-' + r.id, subAlertHTML(r)]); // طلبات احتياط من زملاء القسم
  if (!REMOTE && platform.isIOS && !platform.isStandalone) {
    alerts.push(['install-ios', T`<div class="alert warn">${icon('warn')}<div class="grow"><strong>ثبّت التطبيق على الشاشة الرئيسية</strong><p>في وضع المتصفح قد يمسح آيفون البيانات. أضِفه للشاشة الرئيسية لحماية أفضل.</p><button type="button" class="btn sm soft" data-act="go" data-to="guide">اعرض الطريقة</button></div></div>`]);
  }
  if (platform.isNative && (!st.teacher || !st.subject)) { // أندرويد فقط — الآيفون والكمبيوتر لا يُسألان
    alerts.push(['name-subject', T`<div class="alert info">${icon('info')}<div class="grow"><strong>أضف اسمك والمادة</strong><p>تظهر في كشف الإكسل وبطاقة الطالب.</p><button type="button" class="btn sm soft" data-act="nav" data-to="settings">إضافة الآن</button></div></div>`]);
  }
  if (!REMOTE && !platform.isNative && platform.isIOS && ttList().length && !S.meta.ttCalDone) {
    // آيفون: التنبيه عن طريق تقويم الجوال (لا إشعارات من المتصفح والتطبيق مغلق)
    alerts.push(['tt-cal', T`<div class="alert info" data-testid="tt-cal">${icon('bell')}<div class="grow"><strong>حصصك جاهزة من جدول المدرسة</strong><p>أضفها لتقويم جوالك مرة واحدة، ويصلك تنبيه قبل كل حصة كل أسبوع.</p><div class="row" style="gap:8px"><button type="button" class="btn sm primary" data-act="slot-ics">${icon('calendar')} أضفها للتقويم</button><button type="button" class="btn sm ghost" data-act="go" data-to="schedule">اعرض حصصي</button></div></div></div>`]);
  }
  if (C.session && C.dept === '' && !REMOTE) {
    alerts.push(['dept-nudge', T`<div class="alert info" data-testid="dept-nudge">${icon('users')}<div class="grow"><strong>اختر قسمك</strong><p>كل قسم له شعبه — تظهر لك شعب قسمك بعد ما تختاره.</p><button type="button" class="btn sm primary" data-act="dept">${icon('users')} اختر القسم</button></div></div>`]);
  }
  if (C.session && !S.meta.schoolCode && !REMOTE) {
    alerts.push(['school-code-nudge', T`<div class="alert info" data-testid="school-code-nudge">${icon('lock')}<div class="grow"><strong>أدخل رمز المدرسة</strong><p>مرة واحدة: تُحفظ بيانات شعبك للشعبة نفسها، فلو تغيّر المعلم لا تضيع، ويتابعها رئيس القسم.</p><button type="button" class="btn sm primary" data-act="school-code">${icon('lock')} رمز المدرسة</button></div></div>`]);
  }
  if (NATIVE_GATE && !C.session && S.meta.noAccount) {
    alerts.push(['login-nudge', T`<div class="alert info" data-testid="login-nudge">${icon('user')}<div class="grow"><strong>سجّل الدخول بحسابك</strong><p>تُحفظ درجاتك مشفّرة في حسابك، وتبقى لو ضاع الجوال أو تغيّر معلم الشعبة.</p><button type="button" class="btn sm primary" data-act="cloud-login">${icon('user')} تسجيل الدخول</button></div></div>`]);
  }
  const last = S.meta.lastBackupAt ? new Date(S.meta.lastBackupAt) : null;
  const days = last ? (Date.now() - last.getTime()) / 86400000 : Infinity;
  const pending = !!S.meta.changedSinceBackup && hasAnyGrades();
  if (REMOTE) { /* النسخ الاحتياطي من الجوال */ } else if (hasAnyGrades() && days > CONFIG.backupReminderDays) {
    alerts.push(['backup-reminder', T`<div class="alert warn" data-testid="backup-reminder">${icon('shield')}<div class="grow"><strong>احفظ نسخة احتياطية</strong><p>${last ? T`آخر نسخة قبل ${ar(Math.floor(days))} يومًا.` : tr('لم تحفظ أي نسخة بعد.')} احفظها في «الملفات» أو أرسلها لنفسك.</p><button type="button" class="btn sm soft" data-act="backup">احفظ نسخة الآن</button></div></div>`]);
  } else if (pending) {
    alerts.push(['backup-nudge', T`<div class="alert info" data-testid="backup-nudge">${icon('shield')}<div class="grow"><strong>عندك درجات جديدة بدون نسخة احتياطية</strong><p>ضغطة واحدة تحفظها في iCloud Drive أو ترسلها لنفسك، فلا تضيع لو ضاع الجوال.</p><button type="button" class="btn sm soft" data-act="backup">${icon('download')} احفظ نسخة الآن</button></div></div>`]);
  }

  if (CLOUD_ON && !C.session && !S.classes.length && !C.loading) {
    alerts.push(['cloud-invite', T`<div class="alert info cloud-invite">${icon('cloud')}<div class="grow"><strong>عندك حساب؟</strong><p>سجّل الدخول وتظهر صفوفك ودرجاتك هنا، وأي تعديل يوصل لجوالك تلقائيًا.</p><button type="button" class="btn sm primary" data-act="cloud-login">${icon('user')} تسجيل الدخول</button></div></div>`]);
  }
  const backupOk = last && !pending && hasAnyGrades()
    ? T`<p class="hint" data-testid="backup-ok" style="color:var(--success);font-weight:700">${icon('checkCircle')} نسختك الاحتياطية محدّثة (${days < 1 ? tr('اليوم') : T`قبل ${ar(Math.floor(days))} يوم`})</p>` : '';
  // وقت ظهور كل تنبيه أول مرة (يُنسى إذا اختفى التنبيه، فيُعدّ جديدًا لو رجع)
  const at = { ...(S.meta.notifAt || {}) };
  const seen = { ...(S.meta.notifSeen || {}) };
  const ids = new Set(alerts.map(([id]) => id));
  let changed = false;
  for (const id of ids) if (!at[id]) { at[id] = Date.now(); changed = true; }
  for (const id of Object.keys(at)) if (!ids.has(id)) { delete at[id]; delete seen[id]; changed = true; }
  if (changed && !REMOTE) { S.meta.notifAt = at; S.meta.notifSeen = seen; store.setMeta('notifAt', at).catch(() => {}); store.setMeta('notifSeen', seen).catch(() => {}); }
  return { list: alerts.map(([id, html]) => ({ id, html, at: at[id] || Date.now() })).sort((x, y) => y.at - x.at), backupOk, unread: alerts.filter(([id]) => !seen[id]).length };
}
// ===================== الاحتياط: «حصصي» اليوم/بكرة، «بغيب بكرة؟»، «استئذان طارئ» =====================
// تنسيق فقط (لا ينقل درجات ولا شعب). مستند مشترك مشفّر برمز المدرسة (مثل dept:staff): dept:subs = {id: طلب}
// الطلب: {id, kind:'absent'|'urgent', from:{u,name}, date:'YYYY-MM-DD', lessons:[{p,span,t,end,label,sec}], to:{u,name}|null,
//         reason, at, takenBy:{u,name,at}|null, declined:[u], cancelled}
// أول من يقبل يأخذه: الدمج في cloud.js (mergeSubs) يُبقي «أخذها» الموجود في الخادم، وبعد القبول ننتظر تأكيد الخادم ثم نتحقق.
const SUBS = 'dept:subs';
const SUBS_KEEP_DAYS = 3;
const SUBS_BUSY = new Set();
// ما لم يصل الخادم بعد (بلا إنترنت): طلبات أرسلتها، وقبول ينتظر التأكيد — نبلّغ بالنتيجة أول ما يوصل
const SUBS_PEND = { sent: new Set(), accept: new Set() };
const pad2 = (n) => String(n).padStart(2, '0');
const dayKeyOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dateOfKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const isSchoolDay = (d) => SCHOOL_DAYS.includes(d.getDay());
function nextSchoolDay(d) { let x = addDays(d, 1); for (let i = 0; i < 7 && !isSchoolDay(x); i++) x = addDays(x, 1); return x; }
const nowHM = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const todayK = () => dayKeyOf(new Date());
const listSep = () => (lang() === 'en' ? ', ' : '، ');
/** «اليوم» / «بكرة» / اسم اليوم */
function dayWord(key) {
  const t = new Date();
  if (key === dayKeyOf(t)) return tr('اليوم');
  if (key === dayKeyOf(addDays(t, 1))) return tr('بكرة');
  return tr(DAYS[dateOfKey(key).getDay()]);
}
/** عنوان اليوم في الاختيار: «اليوم» / «بكرة · الأحد» / «الأحد» */
function dayLabel(key) {
  const t = new Date();
  const wd = tr(DAYS[dateOfKey(key).getDay()]);
  if (key === dayKeyOf(t)) return tr('اليوم');
  if (key === dayKeyOf(addDays(t, 1))) return T`بكرة · ${wd}`;
  return wd;
}
function hmPlus(hm, min) { const [h, m] = String(hm).split(':').map(Number); const x = h * 60 + m + min; return `${pad2(Math.floor(x / 60) % 24)}:${pad2(x % 60)}`; }
function lessonEnd(e) {
  if (e.end) return e.end;
  const b = e.period ? CONFIG.bells[e.period + (e.span === 2 ? 2 : 1) - 2] : null;
  return b ? b[1] : hmPlus(e.time, LESSON_MINUTES);
}
const lessonId = (x) => x.t + '|' + x.label;
/** حصصي في يوم: من جدول المدرسة والمضافة يدويًا (الاجتماع يظهر بلا طلب احتياط) */
function myLessons(key) {
  const wd = dateOfKey(key).getDay();
  return allEntries().filter((e) => e.day === wd).map((e) => {
    const c = e.classId ? cls(e.classId) : null;
    return { p: e.period || null, span: e.span === 2 ? 2 : 1, t: e.time, end: lessonEnd(e), label: entryLabel(e), sec: c ? sectionOf(c.label) || '' : '', meet: e.kind === 'meeting' };
  }).sort((a, b) => a.t.localeCompare(b.t));
}
const lessonPer = (x) => (x.p ? periodText({ period: x.p, span: x.span }) : ar(x.t));
const lessonsText = (ls) => ls.map((x) => `${x.label} · ${lessonPer(x)}`).join(listSep());
function countText(n) { return n === 1 ? tr('حصة واحدة') : n === 2 ? tr('حصتين') : T`${ar(n)} حصص`; }
const subSpan = (r) => r.lessons.reduce((a, x) => a + (x.span || 1), 0);
const clipWho = (o) => (o && typeof o === 'object' && o.u ? { u: String(o.u).slice(0, 40), name: String(o.name || o.u).slice(0, 80) } : null);
const HM_RE = /^\d{2}:\d{2}$/;
/** كل الطلبات (منظّفة — المستند يكتبه أكثر من جهاز) */
function subsList() {
  const doc = S.sdocs && S.sdocs[SUBS];
  if (!doc || typeof doc !== 'object') return [];
  const out = [];
  for (const [id, r] of Object.entries(doc)) {
    if (!r || typeof r !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) || !Array.isArray(r.lessons)) continue;
    const from = clipWho(r.from);
    const lessons = r.lessons.slice(0, 12).filter((x) => x && HM_RE.test(String(x.t))).map((x) => ({ p: Number.isInteger(Number(x.p)) && Number(x.p) > 0 ? Math.min(12, Number(x.p)) : null, span: Number(x.span) === 2 ? 2 : 1, t: String(x.t), end: HM_RE.test(String(x.end)) ? String(x.end) : String(x.t), label: String(x.label || '').slice(0, 100), sec: String(x.sec || '').slice(0, 8) }));
    if (!from || !lessons.length) continue;
    const round = Number.isInteger(r.round) && r.round > 0 ? r.round : 0; // يزيد مع كل «أعتذر عنها» بعد القبول
    const taker = r.takenBy && typeof r.takenBy === 'object' && (Number(r.takenBy.round) || 0) >= round ? clipWho(r.takenBy) : null;
    out.push({ id: String(id).slice(0, 40), kind: r.kind === 'urgent' ? 'urgent' : 'absent', from, date: String(r.date), lessons, to: clipWho(r.to), reason: String(r.reason || '').slice(0, 120), at: Number(r.at) || 0, round, takenBy: taker, declined: Array.isArray(r.declined) ? r.declined.map(String) : [], cancelled: !!r.cancelled });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.lessons[0].t.localeCompare(b.lessons[0].t) || a.at - b.at);
}
/** انتهى وقته: يوم مضى، أو اليوم وكل حصصه خلصت */
const subOver = (r) => r.date < todayK() || (r.date === todayK() && !r.lessons.some((x) => x.end > nowHM()));
/** طلبات مفتوحة لي: من زميل، لم يأخذها أحد ولم تُلغَ — والموجّهة لزميل محدد تظهر له وحده. من اعتذر عنها لا تظهر له
 *  مرة ثانية (حتى بعد «افتحها للكل» أو بعد ما اعتذر عن حصة قبلها) */
function openSubsForMe() {
  const me = meU();
  if (!me) return [];
  return subsList().filter((r) => !r.cancelled && !r.takenBy && r.from.u !== me && !subOver(r) && !r.declined.includes(me) && (!r.to || r.to.u === me));
}
/** حصص زملاء آخذها احتياطًا (ما خلصت) */
const myCovers = () => subsList().filter((r) => !r.cancelled && r.takenBy && r.takenBy.u === meU() && r.from.u !== meU() && !subOver(r));
const mySubs = () => subsList().filter((r) => r.from.u === meU() && !r.cancelled && !subOver(r));
/** حصص طلبتُ لها احتياطًا في يوم (لا تُطلب مرتين) */
function requestedIds(key) { const s = new Set(); for (const r of mySubs()) if (r.date === key) for (const x of r.lessons) s.add(lessonId(x)); return s; }
/** الحصص اللي أقدر أطلب لها احتياطًا: حصص صفوف (لا اجتماعات)، ما خلصت، وما طلبتها قبل */
function requestableLessons(key) {
  const req = requestedIds(key);
  const now = key === todayK() ? nowHM() : '';
  return myLessons(key).filter((x) => !x.meet && (!now || x.end > now) && !req.has(lessonId(x)));
}
/** حصص الاستئذان الطارئ: الحصة الجارية الآن فقط عليها «(الحين)» */
function urgentLessonsText(r) {
  const hm = nowHM(); const today = r.date === todayK();
  return r.lessons.map((x) => `${x.label} · ${lessonPer(x)}${today && x.t <= hm && hm < x.end ? ' ' + tr('(الحين)') : ''}`).join(listSep());
}
/** forMe=false: نص لرئيس القسم (الطلب ليس موجّهًا له) */
function subAlertText(r, forMe = true) {
  const ls = lessonsText(r.lessons);
  if (r.kind === 'urgent') return r.to && forMe ? T`استئذان طارئ: ${r.from.name} يطلب منك تغطي حصته — ${urgentLessonsText(r)}` : T`استئذان طارئ: ${r.from.name} — ${urgentLessonsText(r)}`;
  return r.to && forMe ? T`${r.from.name} يطلب منك تاخذ حصته ${dayWord(r.date)} — ${ls}` : T`طلب احتياط مفتوح: ${r.from.name} غايب ${dayWord(r.date)} — ${ls}`;
}
function subBtns(r) {
  const busy = SUBS_BUSY.has(r.id);
  return `<button type="button" class="btn primary sub-btn" data-act="sub-accept" data-id="${esc(r.id)}" ${busy ? 'disabled' : ''}>${busy ? esc(tr('جارٍ التأكيد…')) : `${icon('check')} ${esc(tr('أقبلها'))}`}</button>`
    + (r.to ? `<button type="button" class="btn sub-btn" data-act="sub-decline" data-id="${esc(r.id)}">${esc(tr('أعتذر'))}</button>` : '');
}
function subAlertHTML(r) {
  // عندي حصة (أو احتياط قبلته) في نفس الوقت؟ (تنبيه فقط — القرار للمعلم)
  const over = (ls) => r.lessons.some((y) => ls.some((x) => x.t < y.end && y.t < x.end));
  const clash = over(myLessons(r.date).filter((x) => !x.meet));
  const clashCover = !clash && over(myCovers().filter((q) => q.date === r.date && q.id !== r.id).flatMap((q) => q.lessons));
  const note = clash ? tr('عندك حصة في نفس الوقت.') : clashCover ? tr('عندك احتياط قبلته في نفس الوقت.') : '';
  return `<div class="alert ${r.kind === 'urgent' ? 'err' : 'warn'} sub-alert" data-testid="sub-alert" data-sub="${esc(r.id)}">${icon(r.kind === 'urgent' ? 'bolt' : 'calendar')}<div class="grow"><strong>${esc(subAlertText(r))}</strong>${r.reason ? `<p>${esc(r.reason)}</p>` : ''}${note ? `<p class="sub-clash">${esc(note)}</p>` : ''}<div class="row wrap-row sub-btns">${subBtns(r)}</div></div></div>`;
}
/** حالة طلبي: «بانتظار…» / «أخذها…» / «اعتذر…» */
function subStatus(r) {
  if (r.cancelled) return { cls: 'off', text: tr('أُلغي') };
  if (r.takenBy) return { cls: 'ok', text: T`أخذها ${r.takenBy.name}` };
  if (subOver(r)) return { cls: 'off', text: tr('انتهت') }; // خلص وقتها بلا معلم: لا «بانتظار»
  if (r.to && r.declined.includes(r.to.u)) return { cls: 'no', text: T`اعتذر ${r.to.name}` };
  if (r.to) return { cls: 'wait', text: T`بانتظار ${r.to.name}` };
  return { cls: 'wait', text: tr('بانتظار معلم') };
}
/** كتابة في مستند الطلبات + حذف القديم (أقدم من ٣ أيام) */
function subsWrite(fn) {
  // أول كتابة قبل أي سحب ناجح: ما نعرفه الآن «مقروء»، وما يصل بعدها (قبول زميل لطلبي مثلًا) يستحق رسالة
  if (!C.subsPrimed) { noteSubs(false); C.subsPrimed = true; }
  const cur = S.sdocs[SUBS];
  const doc = cur && typeof cur === 'object' ? { ...cur } : {};
  fn(doc);
  const old = dayKeyOf(addDays(new Date(), -SUBS_KEEP_DAYS));
  for (const [id, r] of Object.entries(doc)) if (!r || typeof r !== 'object' || String(r.date || '') < old) delete doc[id];
  const ids = Object.keys(doc).sort((a, b) => (Number(doc[a].at) || 0) - (Number(doc[b].at) || 0));
  for (const id of ids.slice(0, Math.max(0, ids.length - 200))) delete doc[id];
  sdocTouch(SUBS, doc);
}
/** رسائل الطلبات الجديدة (وصل طلب، أخذ زميل طلبي، اعتذر زميل) — show=false: يسجّل الموجود بلا رسائل */
function noteSubs(show) {
  const me = meU();
  if (!me || REMOTE) return;
  const seen = C.subsSeen || (C.subsSeen = new Set());
  const taken = C.subsTaken instanceof Map ? C.subsTaken : (C.subsTaken = new Map()); // id ← من أخذ طلبي
  const declined = C.subsDeclined || (C.subsDeclined = new Set());
  const gone = C.subsGone || (C.subsGone = new Set()); // كنت آخذها وألغاها صاحبها (رسالة مرة واحدة)
  const list = subsList();
  // وصل طلب لي — ورئيس القسم يُبلَّغ بكل استئذان طارئ (حتى الموجّه لزميل)
  const open = openSubsForMe();
  const head = C.role === 'head' ? list.filter((r) => r.kind === 'urgent' && !r.cancelled && !r.takenBy && r.from.u !== me && !subOver(r)) : [];
  for (const r of [...open, ...head]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    if (!show) continue;
    const forMe = open.includes(r);
    toast(subAlertText(r, forMe), { ms: r.kind === 'urgent' ? 20000 : 9000, ...(forMe ? { action: { label: tr('أقبلها'), fn: () => acceptSub(r.id) } } : {}) });
  }
  for (const r of list) {
    // أنا آخذ حصته وألغى طلبه (القبول الجاري أو المعلّق يبلّغ بنفسه)
    if (r.cancelled && r.takenBy && r.takenBy.u === me && r.from.u !== me && !gone.has(r.id)) {
      gone.add(r.id);
      if (show && !subOver(r) && !SUBS_BUSY.has(r.id) && !SUBS_PEND.accept.has(r.id)) toast(T`${r.from.name} لغى طلب الاحتياط — الحصة ما عادت عليك`, { ms: 12000 });
    }
    if (r.from.u !== me || r.cancelled) continue;
    const was = taken.get(r.id);
    if (r.takenBy && (!was || was.u !== r.takenBy.u)) { taken.set(r.id, r.takenBy); if (show) toast(T`${r.takenBy.name} أخذ حصتك ✓ — ${lessonsText(r.lessons)}`, { ms: 9000 }); }
    else if (!r.takenBy && was) {
      // اللي أخذها اعتذر عنها: يرجع الطلب (للزميل المحدد ← «اعتذر» وأقدر أفتحه للكل، أو مفتوح للقسم)
      taken.delete(r.id);
      const target = r.to && r.to.u === was.u;
      if (target) declined.add(r.id);
      if (show && !subOver(r)) toast(target ? T`${was.name} اعتذر عن حصتك — تقدر تفتح الطلب لكل القسم` : T`${was.name} اعتذر عن حصتك — رجع الطلب مفتوح لزملائك`, { ms: 12000 });
    }
    if (r.to && r.declined.includes(r.to.u) && !declined.has(r.id)) { declined.add(r.id); if (show && !r.takenBy) toast(T`${r.to.name} اعتذر عن حصتك — تقدر تفتح الطلب لكل القسم`, { ms: 9000 }); }
  }
}
let subsWatchT = 0;
function subsWatch() { if (!subsWatchT) subsWatchT = setInterval(subsCheckPending, 3000); }
/** وصل مستند الطلبات للخادم؟ (يحاول الرفع حتى ms) */
async function subsUpload(ms = 10000) {
  if (!C.share) return false;
  try { await C.share.settle(ms); } catch { /* */ }
  return !!C.share && !C.share.dirty.has(SUBS);
}
function subsCheckPending() {
  if (!SUBS_PEND.sent.size && !SUBS_PEND.accept.size && !C.subsLogoutWanted) { clearInterval(subsWatchT); subsWatchT = 0; return; }
  if (!C.share || C.share.dirty.has(SUBS)) return;
  for (const id of SUBS_PEND.accept) subsAcceptResult(id);
  SUBS_PEND.accept.clear();
  if (SUBS_PEND.sent.size) {
    const urgent = subsList().some((r) => SUBS_PEND.sent.has(r.id) && r.kind === 'urgent');
    SUBS_PEND.sent.clear();
    subsSentToast(tr('وصل طلب الاحتياط لزملائك ✓'), urgent);
  }
  if (C.subsLogoutWanted) { const w = C.subsLogoutWanted; C.subsLogoutWanted = null; cloudLogout(true, w.ended); return; }
  softRender();
}
/** الكمبيوتر المشترك: «خروج الآن» يظهر فقط بعد ما يوصل الطلب */
function subsSentToast(msg, urgent) {
  if (urgent && DESK_WEB && C.session) toast(msg, { ms: 15000, action: { label: tr('خروج الآن'), fn: () => cloudLogout(true, false) } });
  else toast(msg, { ms: 6000 });
}
/** الخروج يمسح الجلسة المؤقتة: طلب احتياط لم يصل بعد يضيع — نرفض الخروج حتى يصل (retry: نخرج تلقائيًا بعد ما يوصل) */
async function subsBlockLogout(retry = null) {
  if (!C.share || !C.share.dirty.has(SUBS)) return false;
  if (await subsUpload(8000)) return false;
  if (retry) { C.subsLogoutWanted = retry; subsWatch(); }
  if (Date.now() - (C.subsHoldMsg || 0) > 20000) {
    C.subsHoldMsg = Date.now();
    toast(tr('طلب الاحتياط ما وصل بعد — ما تقدر تطلع قبل ما يوصل وإلا يضيع. تأكد من الإنترنت.'), { err: true, ms: 12000 });
  }
  return true;
}
/** نتيجة القبول بعد ما يوصل الخادم */
function subsAcceptResult(id) {
  const now = subsList().find((x) => x.id === id);
  if (now && now.takenBy && now.takenBy.u !== meU()) toast(T`سبقك ${now.takenBy.name} وأخذها`, { ms: 8000 });
  else if (!now || now.cancelled) toast(tr('صاحب الطلب ألغاه — ما تحتاج تغطيها.'), { ms: 8000 });
  else if (!now.takenBy) toast(tr('ما تأكد قبولك — الطلب رجع مفتوح، جرّب مرة ثانية.'), { ms: 8000, err: true });
  else toast(T`صارت لك ✓ — ${dayWord(now.date)}: ${lessonsText(now.lessons)}`, { ms: 8000 });
}
async function acceptSub(id) {
  if (!C.share) { toast(tr('أدخل رمز المدرسة أولًا (الإعدادات ← رمز المدرسة).'), { err: true, ms: 6000 }); return; }
  if (SUBS_BUSY.has(id)) return;
  const r = subsList().find((x) => x.id === id);
  if (!r || r.cancelled) { toast(tr('صاحب الطلب ألغاه — ما تحتاج تغطيها.'), { ms: 7000 }); softRender(); return; }
  if (r.takenBy) { toast(r.takenBy.u === meU() ? tr('هذي الحصة صارت لك ✓') : T`سبقك ${r.takenBy.name} وأخذها`, { ms: 7000 }); softRender(); return; }
  SUBS_BUSY.add(id);
  subsWrite((doc) => { const x = doc[id]; if (x && typeof x === 'object') doc[id] = { ...x, takenBy: { u: meU(), name: meName(), at: Date.now(), ...(Number.isInteger(x.round) && x.round > 0 ? { round: x.round } : {}) } }; });
  softRender();
  // أول من يصل الخادم يأخذها: ننتظر حتى يُرفع قبولنا (أو يرجع تعارض فيه قبول زميل سبقنا) ثم نتحقق
  const ok = await subsUpload(15000);
  SUBS_BUSY.delete(id);
  if (!ok) {
    // بلا إنترنت: النتيجة (صارت لك / سبقك…) تُبلَّغ أول ما يوصل القبول للخادم
    SUBS_PEND.accept.add(id); subsWatch();
    toast(tr('سُجّل قبولك — يتأكد أول ما يرجع الإنترنت.'), { ms: 8000, warn: true });
  } else subsAcceptResult(id);
  softRender();
}
/** المغطّي يعتذر بعد القبول: يرجع الطلب مفتوحًا (أو للزميل المحدد كـ«اعتذر») ويُبلَّغ صاحبه */
async function withdrawSub(id) {
  const r = subsList().find((x) => x.id === id);
  if (!r || r.cancelled || !r.takenBy || r.takenBy.u !== meU()) { softRender(); return; }
  if (!(await confirmDialog({ title: tr('تعتذر عن هذي الحصة؟'), text: T`يرجع الطلب ويوصل ${r.from.name} إنك اعتذرت.`, ok: tr('أعتذر عنها'), cancel: tr('رجوع'), danger: true }))) return;
  subsWrite((doc) => {
    const x = doc[id];
    if (!x || typeof x !== 'object' || !x.takenBy || x.takenBy.u !== meU()) return;
    const round = (Number.isInteger(x.round) && x.round > 0 ? x.round : 0) + 1; // «أخذها» القديم لا يرجع بالدمج
    doc[id] = { ...x, round, takenBy: null, declined: [...new Set([...(Array.isArray(x.declined) ? x.declined : []), meU()])] };
  });
  SUBS_PEND.accept.delete(id);
  toast(tr('تم — يوصل اعتذارك لزميلك.'));
  softRender();
}
function declineSub(id) {
  subsWrite((doc) => { const x = doc[id]; if (x && typeof x === 'object') doc[id] = { ...x, declined: [...new Set([...(Array.isArray(x.declined) ? x.declined : []), meU()])] }; });
  toast(tr('تم — يوصل اعتذارك لزميلك.'));
  softRender();
}
async function cancelSub(id) {
  let r = subsList().find((x) => x.id === id);
  for (;;) {
    if (!r || r.cancelled) { softRender(); return; }
    const who = r.takenBy ? r.takenBy.u : '';
    const text = r.takenBy ? T`${r.takenBy.name} قبل يغطيها — يوصله إن الحصة ما عادت عليه.` : tr('يختفي الطلب عند زملائك.');
    if (!(await confirmDialog({ title: tr('إلغاء طلب الاحتياط؟'), text, ok: tr('إلغاء الطلب'), cancel: tr('رجوع'), danger: true }))) return;
    // تغيّر أثناء السؤال (قبلها زميل الحين): نسأل من جديد بالمعلومة الجديدة
    const now = subsList().find((x) => x.id === id);
    if (!now || now.cancelled || (now.takenBy ? now.takenBy.u : '') === who) break;
    r = now;
  }
  subsWrite((doc) => { if (doc[id] && typeof doc[id] === 'object') doc[id] = { ...doc[id], cancelled: true }; });
  toast(tr('أُلغي الطلب'));
  softRender();
}
/** زميل اعتذر: الطلب يصير مفتوحًا لكل القسم */
function reopenSub(id) {
  subsWrite((doc) => { if (doc[id] && typeof doc[id] === 'object') doc[id] = { ...doc[id], to: null }; });
  toast(tr('صار الطلب مفتوحًا لكل معلمي القسم ✓'));
  softRender();
}
/** «بغيب بكرة؟» (kind='absent') و«استئذان طارئ» (kind='urgent' — اليوم، الحصص الباقية فقط) */
function openSubSheet(kind) {
  if (!C.share) { toast(tr('أدخل رمز المدرسة أولًا (الإعدادات ← رمز المدرسة).'), { err: true, ms: 6000 }); return; }
  const urgent = kind === 'urgent';
  const now = new Date();
  const days = [];
  if (urgent) days.push(dayKeyOf(now));
  else {
    if (isSchoolDay(now)) days.push(dayKeyOf(now));
    let d = now;
    while (days.length < (isSchoolDay(now) ? 3 : 2)) { d = nextSchoolDay(d); days.push(dayKeyOf(d)); }
  }
  // لا شيء يُطلب له احتياط: رسالة بدل نافذة فاضية
  const withLessons = days.filter((k) => requestableLessons(k).length);
  if (!withLessons.length) { toast(urgent ? tr('ما عندك حصص باقية اليوم تحتاج احتياط.') : tr('ما عندك حصص تحتاج احتياط في الأيام الجاية.'), { ms: 6000 }); softRender(); return; }
  const first = urgent ? days[0] : dayKeyOf(nextSchoolDay(now));
  const st = { day: withLessons.includes(first) ? first : withLessons[0], picked: null, to: null, reason: '' };
  let avail = [];
  const paint = () => {
    avail = requestableLessons(st.day);
    // عليها احتياط لزميل في هذا اليوم: تنبيه (تعتذر عنه من «حصصي» قبل ما تغيب)
    const cov = myCovers().filter((q) => q.date === st.day);
    const covHTML = cov.length ? `<div class="alert warn sb-covers" data-testid="sb-covers">${icon('warn')}<div class="grow"><strong>${esc(tr('عليك احتياط لزملائك في هذا اليوم — إذا بتغيب اعتذر عنه من «حصصي»:'))}</strong>${cov.map((q) => `<p>${esc(T`حصة ${q.from.name}: ${lessonsText(q.lessons)}`)}</p>`).join('')}</div></div>` : '';
    if (!st.picked) st.picked = new Set(avail.map(lessonId));
    const n = avail.filter((x) => st.picked.has(lessonId(x))).length;
    if (ND_M) return ndmSubBody({ urgent, days, st, avail, n, covHTML }); // تصميم الجوال الجديد (نفس الحقول)
    const rows = avail.map((x, i) => `<label class="list-item sb-row"><input type="checkbox" class="check" data-sb-l="${i}" ${st.picked.has(lessonId(x)) ? 'checked' : ''}><span class="grow"><strong>${esc(x.label)}</strong><small class="num">${esc(lessonPer(x))} · ${ar(x.t)}–${ar(x.end)}</small></span></label>`).join('');
    return `<h2>${icon(urgent ? 'bolt' : 'calendar')} ${esc(urgent ? tr('استئذان طارئ') : tr('بغيب — طلب احتياط'))}</h2>
      <p class="hint">${esc(urgent ? tr('حصصك الباقية اليوم — الحصص اللي خلصت ما تظهر. يوصل الطلب لزملائك في القسم الحين.') : tr('اختر اليوم والحصص، ويوصل الطلب لزملائك في القسم.'))}</p>
      ${urgent ? '' : `<div class="field"><span class="label">${esc(tr('اليوم'))}</span><div class="seg sd-seg" role="group">${days.map((k) => `<button type="button" data-sb-day="${k}" aria-pressed="${k === st.day}">${esc(dayLabel(k))}</button>`).join('')}</div></div>`}
      ${covHTML}
      <div class="field"><span class="label">${esc(tr('الحصص اللي تحتاج احتياط'))}</span>${rows ? `<div class="list sb-list">${rows}</div>` : `<p class="hint" data-testid="sb-none">${esc(tr('ما عندك حصص تحتاج احتياط في هذا اليوم.'))}</p>`}</div>
      <div class="field"><span class="label">${esc(tr('مين يغطيها؟'))}</span><div class="seg sd-seg" role="group">
        <button type="button" data-sb-mode="any" aria-pressed="${!st.to}">${esc(urgent ? tr('أي معلم فاضي الحين') : tr('أي معلم فاضي يقبلها'))}</button>
        <button type="button" data-sb-mode="pick" aria-pressed="${!!st.to}">${esc(st.to ? T`زميل: ${st.to.name}` : tr('اختار زميل'))}</button></div>
        <small class="hint">${esc(st.to ? tr('يوصل الطلب لهذا الزميل فقط.') : tr('يشوفه كل معلمي القسم، وأول واحد يقبله ياخذه.'))}</small></div>
      <div class="field"><label for="sb-reason">${esc(tr('السبب (اختياري)'))}</label><input id="sb-reason" class="input" maxlength="80" data-sb-reason value="${esc(st.reason)}" autocomplete="off"></div>
      <div class="actions"><button type="button" class="btn" data-sb-act="cancel">${esc(tr('إلغاء'))}</button><button type="button" class="btn ${urgent ? 'danger' : 'primary'}" data-sb-act="send" ${n ? '' : 'disabled'}>${icon('send')} ${esc(n ? T`إرسال (${countText(n)})` : tr('إرسال'))}</button></div>`;
  };
  const s = openSheet('<div data-sb-body></div>', { label: urgent ? tr('استئذان طارئ') : tr('بغيب — طلب احتياط') });
  const body = s.sheet.querySelector('[data-sb-body]');
  const draw = () => { body.innerHTML = paint(); };
  if (ND_M) s.sheet.classList.add('ndm-sheet');
  draw();
  s.sheet.addEventListener('input', (e) => { if (e.target.matches('[data-sb-reason]')) st.reason = e.target.value.slice(0, 80); });
  s.sheet.addEventListener('change', (e) => {
    const i = e.target.dataset && e.target.dataset.sbL;
    if (i === undefined || !avail[+i]) return;
    if (e.target.checked) st.picked.add(lessonId(avail[+i])); else st.picked.delete(lessonId(avail[+i]));
    draw();
  });
  s.sheet.addEventListener('click', async (e) => {
    const dayB = e.target.closest('[data-sb-day]');
    if (dayB) { st.day = dayB.dataset.sbDay; st.picked = null; draw(); return; }
    const rc = e.target.closest('[data-sb-rc]'); // أزرار السبب السريعة (تصميم الجوال الجديد)؛ «غيره» يُظهر خانة الكتابة
    if (rc) {
      const v = rc.dataset.sbRc;
      if (v) { st.other = false; st.reason = st.reason === v ? '' : v; } else { st.other = true; if (NDM_REASONS().includes(st.reason)) st.reason = ''; }
      draw();
      if (!v) { const inp = body.querySelector('[data-sb-reason]'); if (inp) inp.focus(); }
      return;
    }
    const m = e.target.closest('[data-sb-mode]');
    if (m) {
      if (m.dataset.sbMode === 'any') { st.to = null; draw(); return; }
      const x = await pickStaff(tr('مين يغطي حصصك؟'));
      if (x) st.to = x;
      draw();
      return;
    }
    const b = e.target.closest('[data-sb-act]');
    if (!b || b.disabled) return;
    if (b.dataset.sbAct === 'cancel') { s.close(); return; }
    const lessons = requestableLessons(st.day).filter((x) => st.picked.has(lessonId(x))).map(({ p, span, t, end, label, sec }) => ({ p, span, t, end, label, sec }));
    if (!lessons.length) { draw(); return; }
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const to = st.to;
    subsWrite((doc) => { doc[id] = { id, kind: urgent ? 'urgent' : 'absent', from: { u: meU(), name: meName() }, date: st.day, lessons, to: to ? { u: to.u, name: to.name } : null, reason: st.reason.trim().slice(0, 80), at: Date.now(), takenBy: null, declined: [], cancelled: false }; });
    s.close();
    softRender();
    // «أُرسل» فقط بعد ما يوصل الخادم فعلًا؛ بلا إنترنت: محفوظ ويوصل لاحقًا (ونبلّغ لما يوصل)
    if (!(await subsUpload(10000))) {
      SUBS_PEND.sent.add(id); subsWatch();
      toast(tr('محفوظ — بيوصل أول ما يرجع الإنترنت'), { warn: true, ms: 12000 });
      softRender();
      return;
    }
    const msg = urgent ? (to ? T`أُرسل الاستئذان إلى ${to.name} ✓` : tr('أُرسل الاستئذان لمعلمي القسم ✓')) : (to ? T`أُرسل طلب الاحتياط إلى ${to.name} ✓` : tr('أُرسل طلب الاحتياط لمعلمي القسم ✓'));
    // الكمبيوتر المشترك: «خروج الآن» (بلا إجبار) بعد ما يوصل الطلب
    subsSentToast(msg, urgent);
    softRender();
  });
}
/** بطاقة «حصصي» في الرئيسية: اليوم | بكرة، مع الاحتياط (لي وعليّ) والطلبات المفتوحة.
 *  آخر نسخة مرسومة تُحفظ: مؤقّت يعيد رسم الرئيسية لما تبدأ/تخلص حصة (فلا يبقى «استئذان طارئ» قديم) */
function myDayCard() { C.myDayLast = myDayCardHTML(); return C.myDayLast; }
setInterval(() => {
  if (document.visibilityState !== 'visible' || REMOTE || route().name !== 'home') return;
  if (document.querySelector('#overlay-root .sheet')) return; // نافذة مفتوحة: لا نقطعها
  if (myDayCardHTML() !== C.myDayLast) softRender();
}, 30 * 1000);
function myDayCardHTML() {
  if (REMOTE || C.loading) return '';
  const me = meU();
  const now = new Date();
  const tK = dayKeyOf(now);
  const todaySchool = isSchoolDay(now);
  const nK = dayKeyOf(nextSchoolDay(now));
  const hasTt = allEntries().length > 0;
  const open = openSubsForMe();
  const mine = mySubs();
  const covers = me ? myCovers() : [];
  if (!hasTt && !open.length && !mine.length && !covers.length) return ''; // بلا جدول ولا طلبات: الرئيسية تبقى نظيفة
  const hm = nowHM();
  const leftToday = todaySchool ? myLessons(tK).filter((x) => !x.meet && x.end > hm) : [];
  const coverToday = covers.some((r) => r.date === tK);
  let view = S.ui.dayView;
  if (view !== 'today' && view !== 'next') view = leftToday.length || coverToday ? 'today' : 'next';
  const key = view === 'today' ? tK : nK;
  // صفوف اليوم المختار: حصصي (ومن يغطيها لو طلبت احتياط) + حصص زملاء آخذها احتياطًا
  const mineOn = mine.filter((r) => r.date === key);
  const rows = (view === 'today' && !todaySchool ? [] : myLessons(key)).map((x) => {
    const r = mineOn.find((q) => q.lessons.some((y) => lessonId(y) === lessonId(x)));
    const done = key === tK && x.end <= hm;
    let tag = ''; let c = done ? 'done' : '';
    if (ND_M && key === tK && !done && x.t <= hm) c += ' now'; // الحصة الحالية (إطار في التصميم الجديد للجوال)
    if (x.meet) c += ' meet';
    else if (r && r.takenBy) { c += ' covered'; tag = T`يغطيها ${r.takenBy.name}`; } else if (r) { c += ' pending'; tag = tr('بانتظار معلم احتياط'); }
    return { t: x.t, html: `<div class="sd-row ${c}" data-t="${esc(x.t)}"><span class="sd-time num">${ar(x.t)}</span><span class="grow"><strong>${esc(x.label)}</strong><small>${esc(lessonPer(x))}${tag ? ` · <b>${esc(tag)}</b>` : ''}</small></span></div>` };
  });
  for (const r of covers.filter((q) => q.date === key)) {
    for (const x of r.lessons) {
      const done = key === tK && x.end <= hm;
      rows.push({ t: x.t, html: `<div class="sd-row cover ${done ? 'done' : ''}" data-t="${esc(x.t)}" data-testid="sd-cover"><span class="sd-time num">${ar(x.t)}</span><span class="grow"><strong>${esc(x.label)}</strong><small>${esc(lessonPer(x))} · <b>${esc(T`احتياط: بتاخذ حصة ${r.from.name}`)}</b></small></span></div>` });
    }
  }
  rows.sort((a, b) => a.t.localeCompare(b.t));
  const empty = view === 'today' && !todaySchool ? tr('ما في دوام اليوم.') : tr('ما عندك حصص في هذا اليوم.');
  const list = hasTt || covers.length ? `<div class="sd-list" data-day="${key}">${rows.length ? rows.map((x) => x.html).join('') : `<p class="hint sd-empty">${esc(empty)}</p>`}</div>` : '';
  const seg = hasTt || covers.length ? `<div class="seg sd-seg" role="group" aria-label="${esc(tr('حصصي'))}"><button type="button" data-act="day-view" data-v="today" aria-pressed="${view === 'today'}">${esc(tr('اليوم'))}</button><button type="button" data-act="day-view" data-v="next" aria-pressed="${view === 'next'}">${esc(dayLabel(nK))}</button></div>` : '';
  const openHTML = open.length ? `<div class="sd-sub-title">${esc(tr('طلبات احتياط من زملائك'))}</div>${open.map(subAlertHTML).join('')}` : '';
  const mineHTML = mine.length ? `<div class="sd-sub-title">${esc(tr('طلباتي'))}</div><div class="sd-mine">${mine.map((r) => {
    const s = subStatus(r);
    // الإلغاء متاح دائمًا (حتى بعد القبول — يُبلَّغ من أخذها)
    const btns = `${!r.takenBy && r.to && r.declined.includes(r.to.u) ? `<button type="button" class="btn sub-btn" data-act="sub-reopen" data-id="${esc(r.id)}">${esc(tr('افتحها للكل'))}</button>` : ''}<button type="button" class="btn danger-ghost sub-btn" data-act="sub-cancel" data-id="${esc(r.id)}">${esc(tr('إلغاء الطلب'))}</button>`;
    const unsent = SUBS_PEND.sent.has(r.id) ? ` <span class="sd-st no" data-testid="sub-unsent">${esc(tr('ما وصل بعد — بلا إنترنت'))}</span>` : '';
    return `<div class="sd-req ${r.kind}" data-testid="my-sub" data-sub="${esc(r.id)}"><div class="grow"><strong>${esc(r.kind === 'urgent' ? tr('استئذان طارئ') : dayWord(r.date))} — ${esc(lessonsText(r.lessons))}</strong><span class="sd-st ${s.cls}" data-st="${s.cls}">${esc(s.text)}</span>${unsent}</div><div class="row wrap-row sub-btns">${btns}</div></div>`;
  }).join('')}</div>` : '';
  // احتياط عليّ: أقدر أعتذر عنه بعد القبول (يرجع الطلب ويُبلَّغ صاحبه)
  const coversHTML = covers.length ? `<div class="sd-sub-title">${esc(tr('احتياط عليّ'))}</div><div class="sd-mine">${covers.map((r) => `<div class="sd-req cover" data-testid="my-cover" data-sub="${esc(r.id)}"><div class="grow"><strong>${esc(dayWord(r.date))} — ${esc(lessonsText(r.lessons))}</strong><span class="sd-st wait">${esc(T`حصة ${r.from.name}`)}</span></div><div class="row wrap-row sub-btns"><button type="button" class="btn danger-ghost sub-btn" data-act="sub-withdraw" data-id="${esc(r.id)}">${esc(tr('أعتذر عنها'))}</button></div></div>`).join('')}</div>` : '';
  const canAsk = !!C.share && hasTt;
  const leftFree = canAsk && todaySchool ? requestableLessons(tK) : [];
  // الخميس/الجمعة: «بغيب الأحد؟» (يوم الدوام الجاي) بدل «بكرة»
  const absentLabel = nK === dayKeyOf(addDays(now, 1)) ? tr('بغيب بكرة؟') : T`بغيب ${tr(DAYS[dateOfKey(nK).getDay()])}؟`;
  const acts = canAsk ? `<div class="sd-actions"><button type="button" class="btn sd-btn" data-act="sub-absent">${icon('calendar')} ${esc(absentLabel)}</button>${leftFree.length ? `<button type="button" class="btn sd-btn sd-urgent" data-act="sub-urgent">${icon('bolt')} ${esc(tr('استئذان طارئ'))}</button>` : ''}</div>` : '';
  if (ndDesk()) return ndDayHTML({ view, key, tK, nK, hm, todaySchool, mineOn, covers, hasTt, empty, openHTML, mineHTML, coversHTML, canAsk, absentLabel, leftFree });
  if (ND_M) return ndmDayHTML({ view, key, tK, nK, hm, todaySchool, mineOn, covers, hasTt, empty, open, mineHTML, coversHTML, canAsk, absentLabel, leftFree });
  return `<section class="card my-day" data-testid="my-day" aria-label="${esc(tr('حصصي'))}">
    <div class="sd-head"><strong class="sd-title">${icon('calendar')} ${esc(tr('حصصي'))}</strong>${seg}</div>
    ${list}${openHTML}${mineHTML}${coversHTML}${acts}</section>`;
}
/** رئيس القسم: طلبات اليوم والدوام الجاي وحالتها — الطارئ بلا معلم بالأحمر */
function deptSubsBody() {
  const now = new Date();
  const tK = dayKeyOf(now); const nK = dayKeyOf(nextSchoolDay(now));
  const all = subsList();
  // بلا معلم والوقت ما خلص: الطارئ بالأحمر، وغياب اليوم بالبرتقالي
  const isHot = (r) => r.kind === 'urgent' && !r.takenBy && !r.cancelled && !subOver(r);
  const isWarm = (r) => r.kind !== 'urgent' && r.date === tK && !r.takenBy && !r.cancelled && !subOver(r);
  const block = (key, title) => {
    const list = all.filter((r) => r.date === key).sort((a, b) => Number(isHot(b)) - Number(isHot(a)) || Number(isWarm(b)) - Number(isWarm(a)) || a.lessons[0].t.localeCompare(b.lessons[0].t));
    const rows = list.map((r) => {
      const st = subStatus(r);
      const hot = isHot(r); const warm = isWarm(r);
      const at = new Date(r.at || Date.now());
      const head = r.kind === 'urgent'
        ? (hot ? T`استأذن ${ar(`${pad2(at.getHours())}:${pad2(at.getMinutes())}`)} — ${countText(subSpan(r))} بلا معلم` : T`استأذن ${ar(`${pad2(at.getHours())}:${pad2(at.getMinutes())}`)}`)
        : warm ? T`غياب — ${countText(subSpan(r))} بلا معلم` : tr('غياب');
      return `<div class="list-item dept-subreq ${hot ? 'hot' : ''} ${warm ? 'warm' : ''} ${r.cancelled ? 'off' : ''}" data-testid="dept-sub" data-sub="${esc(r.id)}" data-kind="${r.kind}"><span class="grow"><strong>${esc(r.from.name)} — <span class="dsr-what">${esc(head)}</span></strong><small>${esc(lessonsText(r.lessons))}${r.to ? ` · ${esc(T`طلبها من ${r.to.name}`)}` : ''}${r.reason ? ` · ${esc(r.reason)}` : ''}</small></span><span class="sd-st ${st.cls}" data-st="${st.cls}">${esc(st.text)}</span></div>`;
    }).join('');
    return `<div class="section-title">${esc(title)}</div><div class="list">${rows || `<p class="hint" style="padding:8px 4px">${esc(tr('لا توجد طلبات احتياط.'))}</p>`}</div>`;
  };
  // اليوم والدوام الجاي دائمًا، ثم كل يوم قادم فيه طلبات (مجمّعة باليوم)
  const later = [...new Set(all.map((r) => r.date).filter((k) => k > nK))].sort();
  return block(tK, isSchoolDay(now) ? tr('اليوم') : tr('اليوم — لا دوام')) + block(nK, dayLabel(nK)) + later.map((k) => block(k, dayLabel(k))).join('')
    + `<p class="hint">${icon('info')} ${esc(tr('المعلم يطلب احتياط من «حصصي» في صفحة الصفوف، وأول زميل يقبله ياخذه. الطلبات مشفّرة برمز المدرسة.'))}</p>`;
}
function notifTime(t) {
  const d = new Date(t);
  const L = lang() === 'en' ? 'en-GB' : 'ar-KW-u-nu-latn';
  try { return d.toLocaleDateString(L, { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' }) + ' · ' + d.toLocaleTimeString(L, { hour: 'numeric', minute: '2-digit' }); } catch { return d.toLocaleString(); }
}
function bellBtn() {
  if (REMOTE) return '';
  const h = homeAlerts(); const n = h.unread;
  return T`<button type="button" class="icon-btn bell-btn" data-alerts="${h.list.map((x) => x.id).join(' ')}" data-act="notif" aria-label="التنبيهات${n ? T` (${ar(n)} جديد)` : ''}" title="${tr('التنبيهات')}">${icon('bell')}${n ? `<b class="bell-n num" data-bell-n>${ar(n)}</b>` : ''}</button>`;
}
function openNotif() {
  const a = homeAlerts();
  const items = a.list.map((x) => `<div class="notif-item" data-notif="${x.id}"><div class="notif-time num">${icon('calendar')} ${esc(notifTime(x.at))}</div>${x.html}</div>`).join('');
  const sh = openSheet(T`<h2>${icon('bell')} التنبيهات</h2>
    ${a.backupOk}
    ${items || T`<div class="notif-empty">${icon('checkCircle')}<p>لا توجد تنبيهات — كل شي تمام.</p></div>`}
    <div class="actions"><button type="button" class="btn" data-x>إغلاق</button></div>`, { label: tr('التنبيهات') });
  // كل التنبيهات الظاهرة صارت «مقروءة»
  const seen = { ...(S.meta.notifSeen || {}) };
  for (const x of a.list) seen[x.id] = Date.now();
  S.meta.notifSeen = seen; store.setMeta('notifSeen', seen).catch(() => {});
  document.querySelectorAll('[data-bell-n]').forEach((el) => el.remove());
  sh.sheet.addEventListener('click', (e) => { if (e.target.closest('[data-act]') || e.target.closest('[data-x]')) setTimeout(() => sh.close(), 0); });
}

// الرابط القديم: ندعو المعلم للرابط الجديد (درجاته ترجع من حسابه بعد الدخول هناك)
const ON_OLD_HOST = !platform.isNative && (CONFIG.oldHosts || []).includes(location.hostname);
function movedHTML() {
  if (!ON_OLD_HOST || !CONFIG.siteUrl) return '';
  return T`<div class="alert warn moved" data-testid="moved">${icon('info')}<div class="grow"><strong>التطبيق انتقل لرابط جديد</strong><p>افتح الرابط الجديد وأضفه للشاشة الرئيسية، ثم سجّل دخولك بنفس حسابك — درجاتك ترجع تلقائيًا.</p><a class="btn primary sm" href="${esc(CONFIG.siteUrl)}" dir="ltr">${esc(CONFIG.siteUrl.replace(/^https:\/\//, '').replace(/\/$/, ''))}</a></div></div>`;
}
// الجوال بالتصميم الجديد: سطر التاريخ فوق التحية («الثلاثاء ٨ ديسمبر»)
function ndDateLine() {
  try { return new Date().toLocaleDateString(lang() === 'en' ? 'en-GB' : 'ar-KW-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' }); } catch { return ''; }
}
function Home() {
  const st = S.settings;
  const tName = String(st.teacher || '').replace(/^\s*(أ\.|أ\s|الأستاذ|استاذ|أستاذ)\s*/, '').trim(); // بلا «أ.» مكرر لو كتبها المعلم
  const helloTitle = tName ? T`أهلًا أ. ${tName}` : tr('أهلًا بك');
  const helloSub = `${st.subject ? esc(subjectLabel(st.subject)) + ' · ' : ''}${S.classes.length === 1 ? tr('صف واحد') : S.classes.length === 2 ? tr('صفّان') : S.classes.length ? T`${ar(S.classes.length)} صفوف` : tr('لنبدأ')}`;
  const loginBtn = CLOUD_ON && !C.session && !WIDE.matches ? T`<button type="button" class="btn sm soft" data-act="cloud-login">${icon('user')} دخول</button>` : '';
  const addBtn = loginBtn; // «أضف صف» صارت بطاقة بين الصفوف، وحالة الحساب في الرأس (save)
  if (C.loading) {
    return T`${appbar({ title: helloTitle, sub: '', backBtn: false })}<div class="wrap"><div class="live-wait card"><span class="spinner-lg" aria-hidden="true"></span><h3>جارٍ تحميل درجاتك من حسابك…</h3></div></div>`;
  }

  let body;
  if (!S.classes.length) {
    body = T`<div class="empty card">${ART_EMPTY}<h2>ابدأ بثلاث خطوات</h2>
      <ol class="steps">
        <li><span class="n">${ar(1)}</span><span>اضغط «أضف صفك»</span></li>
        <li><span class="n">${ar(2)}</span><span>اختر شعبك من قائمة المدرسة — أو استورد ملف الأسماء</span></li>
        <li><span class="n">${ar(3)}</span><span>ارصد الدرجات ثم صدّر الكشف</span></li>
      </ol>
      <button type="button" class="btn primary lg block" data-act="new-class">${icon('plus')} أضف صفك</button>
      <p class="hint" style="margin-top:12px">لديك نسخة احتياطية؟ <button type="button" class="btn ghost sm" data-act="restore">استرجاع نسخة</button></p></div>`;
  } else {
    body = (ND_M ? `<h2 class="nd-m-title">${esc(tr('صفوفي'))}</h2>` : '') + `<div class="home-grid stack">${S.classes.map(classCard).join('')}${REMOTE && false ? '' : T`<button type="button" class="card add-card" data-act="new-class">${icon('plus')}<span>أضف صفًا</span></button>`}</div>`
      + (S.classes.filter((c) => c.names.length).length >= 2 ? T`<button type="button" class="card challenge-card" data-act="challenge"><span class="ch-ico" aria-hidden="true">⚔️</span><span class="grow"><strong>تحدي الشعب</strong><small>أي شعبة أكثر نجوم وحضور؟ اعرضها للطلاب</small></span>${icon('next')}</button>` : '');
  }
  if (ndDesk()) return ndHomeHTML(body);
  if (ND_M) return ndmHomeHTML(body, addBtn);

  return T`${appbar({ title: helloTitle, sub: ND_M ? `${esc(ndDateLine())} · ${helloSub}` : helloSub, backBtn: false, save: true, actions: addBtn + bellBtn() })}
  <div class="wrap stack home-wrap">
    ${movedHTML()}
    ${myDayCard()}
    ${body}
    <p class="hint version-line num" data-testid="app-version">${platform.isNative || REMOTE ? T`الإصدار ${ar(CONFIG.version)}` : T`<button type="button" class="ver-check" data-act="update-check">${icon('refresh')} الإصدار ${ar(CONFIG.version)} · ابحث عن تحديث</button>`}</p>
  </div>`;
}

// =====================================================================
// تبويب «الأدوات»: إنشاء الصفوف من ملف، النقل والتسليم، النسخ الاحتياطي
// =====================================================================
// ===================== جدول الحصص والتذكير =====================
function remindMinutes() { const n = Number(S.settings.remindBefore); return REMIND_CHOICES.includes(n) ? n : 10; }
function scheduleList() { return sanitizeSchedule(S.settings.schedule).filter((s) => cls(s.classId)); }

function Schedule() {
  const list = allEntries();
  const tt = ttApplies() ? S.meta.timetable : null;
  const mins = remindMinutes();
  const on = S.settings.remindersOn !== false;
  const st = S.ui.remState;
  let status = '';
  if (platform.isNative) {
    if (!on) status = T`<p class="hint">${icon('bell')} التذكير متوقف.</p>`;
    else if (st && st.reason === 'denied') status = T`<div class="alert warn">${icon('warn')}<div class="grow"><strong>الإشعارات غير مسموحة</strong><p>اسمح للتطبيق بالإشعارات من إعدادات الجوال حتى يصلك التنبيه.</p><button type="button" class="btn sm soft" data-act="rem-retry">حاول مرة ثانية</button></div></div>`;
    else if (st && st.ok && st.count) status = T`<p class="hint rem-ok">${icon('checkCircle')} مفعّل — يصلك تنبيه قبل كل حصة بـ ${minutesText(mins)}</p>`;
  }
  // الحصة القادمة
  let next = null;
  for (const s of list) { const at = nextOccurrence(s.day, s.time); if (!next || at < next.at) next = { s, at }; }
  const nextHTML = next ? T`<div class="next-lesson"><small>${next.s.kind === 'meeting' ? tr('الموعد القادم') : tr('الحصة القادمة')}</small><strong>${esc(entryLabel(next.s))}</strong><span>${tr(DAYS[next.s.day])} · ${ar(next.s.time)}${next.s.period ? ' · ' + periodText(next.s) : ''}</span></div>` : '';
  // الحصص حسب اليوم
  const days = [...new Set(list.map((s) => s.day))].sort((a, b) => ((a + 7) % 7) - ((b + 7) % 7));
  const groups = days.map((d) => T`<div class="section-title">${tr(DAYS[d])}</div><div class="list">${list.filter((s) => s.day === d).map((s) => {
    const fromTt = s.id.startsWith('tt');
    const sub = s.period ? periodText(s) : '';
    const open = s.classId && cls(s.classId);
    const main = T`<span class="slot-time num">${ar(s.time)}${s.end ? T`<small>${ar(s.end)}</small>` : ''}</span><span class="grow"><strong>${esc(entryLabel(s))}</strong>${sub ? `<small>${sub}</small>` : ''}</span>`;
    return fromTt
      ? (open ? T`<button type="button" class="list-item slot tt" data-act="open-class" data-id="${s.classId}">${main}${icon('fwd')}</button>` : T`<div class="list-item slot tt ${s.kind === 'meeting' ? 'meet' : ''}">${main}</div>`)
      : T`<div class="list-item slot">${main}<button type="button" class="icon-btn" data-act="slot-del" data-sid="${s.id}" aria-label="حذف الحصة">${icon('trash')}</button></div>`;
  }).join('')}</div>`).join('');
  // جدول المدرسة: أوقات حصص الصفوف تلقائيًا (ومفتاح لإيقافه)
  const off = tt ? unmatchedClasses(tt, S.classes) : [];
  const ttCard = !tt ? '' : T`<div class="card tt-card">
      <label class="list-item" style="padding:0;min-height:48px">${icon('calendar')}<span class="grow"><strong>أوقات الحصص من جدول المدرسة</strong><small>كل صف تضيفه يأخذ وقت حصته تلقائيًا</small></span><input type="checkbox" class="switch" data-setting-bool="ttAuto" ${S.settings.ttAuto !== false ? 'checked' : ''}></label>
      ${S.settings.ttAuto !== false && off.length ? T`<p class="hint" style="margin:8px 0 0">${icon('info')} صفوف ليست في جدول المدرسة: ${off.map((c) => esc(c.label)).join('، ')} — أضف وقتها بنفسك من «إضافة حصة».</p>` : ''}
    </div>`;
  const minSeg = `<div class="seg" role="group" aria-label="${tr('قبل الحصة بـ')}">${REMIND_CHOICES.map((n) => `<button type="button" data-act="remind-min" data-v="${n}" aria-pressed="${n === mins}">${minutesText(n)}</button>`).join('')}</div>`;
  const icsBtn = list.length ? T`<button type="button" class="btn ${platform.isNative ? '' : 'primary'} block" data-act="slot-ics">${icon('calendar')} أضف الجدول لتقويم الجوال</button>` : '';
  return T`${appbar({ title: tr('جدول الحصص والتذكير') })}
  <div class="wrap stack">
    ${ttCard}
    ${!S.classes.length && !list.length ? T`<div class="empty card"><h2>أضف صفًا أولًا</h2><p>بعدها تقدر تضيف أوقات حصصه هنا.</p><button type="button" class="btn primary" data-act="new-class">${icon('plus')} إضافة صف</button></div>` : T`
    <div class="card stack">
      ${platform.isNative ? T`<label class="list-item" style="padding:0;min-height:48px"><span class="grow"><strong>تذكير قبل الحصة</strong><small>إشعار على الجوال حتى لو التطبيق مغلق</small></span><input type="checkbox" class="switch" data-setting-bool="remindersOn" ${on ? 'checked' : ''}></label>` : T`<div class="alert info">${icon('info')}<div class="grow"><strong>التنبيه عن طريق تقويم الجوال</strong><p style="margin:0">بعد إضافة حصصك اضغط «أضف الجدول لتقويم الجوال» ثم «إضافة الكل» — يصلك تنبيه قبل كل حصة كل أسبوع، حتى بدون إنترنت.</p></div></div>`}
      <div class="field"><span class="label">التنبيه قبل الحصة بـ</span>${minSeg}</div>
      ${status}
    </div>
    ${nextHTML}
    ${list.length ? groups : T`<p class="hint" style="text-align:center;padding:12px 0">لا توجد حصص بعد. أضف أوقات حصص صفوفك ليصلك تنبيه قبل كل حصة.</p>`}
    ${S.classes.length ? T`<button type="button" class="btn ${ttList().length ? '' : 'primary'} lg block" data-act="slot-add">${icon('plus')} إضافة حصة</button>` : ''}
    ${icsBtn}
    <p class="hint">${icon('shield')} الجدول والتنبيهات على جهازك فقط — لا شيء يُرسل لأي مكان.</p>`}
  </div>`;
}

// نافذة إضافة حصة: الصف، اليوم، الوقت، رقم الحصة (اختياري)
function openSlotSheet() {
  const last = scheduleList().slice(-1)[0];
  const d = { classId: (S.classes[0] || {}).id, day: last ? last.day : 0, time: last ? last.time : '07:30', period: '' };
  const days = [...SCHOOL_DAYS, 5, 6];
  const paint = () => T`<h2>إضافة حصة</h2>
    <div class="field"><label for="sl-class">الصف</label><select id="sl-class" class="select" data-sl="classId">${S.classes.map((c) => `<option value="${c.id}" ${c.id === d.classId ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></div>
    <div class="field" style="margin-top:12px"><span class="label">اليوم</span><div class="day-grid">${days.map((x) => `<button type="button" class="day-btn ${SCHOOL_DAYS.includes(x) ? '' : 'weekend'}" data-sl-day="${x}" aria-pressed="${x === d.day}">${tr(DAYS[x])}</button>`).join('')}</div></div>
    <div class="row" style="gap:12px;margin-top:12px;align-items:flex-end">
      <div class="field grow"><label for="sl-time">وقت بداية الحصة</label><input id="sl-time" class="input" type="time" data-sl="time" value="${d.time}" required></div>
      <div class="field grow"><label for="sl-period">رقم الحصة</label><select id="sl-period" class="select" data-sl="period"><option value="">—</option>${Array.from({ length: 8 }, (_, i) => `<option value="${i + 1}" ${String(i + 1) === String(d.period) ? 'selected' : ''}>${ar(i + 1)}</option>`).join('')}</select></div>
    </div>
    <div class="actions"><button type="button" class="btn" data-sl-act="cancel">إلغاء</button><button type="button" class="btn primary" data-sl-act="save">حفظ الحصة</button></div>`;
  const s = openSheet('<div data-sl-body></div>', { label: tr('إضافة حصة') });
  const body = s.sheet.querySelector('[data-sl-body]');
  const draw = () => { body.innerHTML = paint(); };
  draw();
  s.sheet.addEventListener('change', (e) => { const k = e.target.dataset && e.target.dataset.sl; if (k) d[k] = e.target.value; });
  s.sheet.addEventListener('input', (e) => { const k = e.target.dataset && e.target.dataset.sl; if (k) d[k] = e.target.value; });
  s.sheet.addEventListener('click', async (e) => {
    const day = e.target.closest('[data-sl-day]');
    if (day) { d.day = Number(day.dataset.slDay); body.querySelectorAll('[data-sl-day]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.slDay) === d.day))); return; }
    const b = e.target.closest('[data-sl-act]');
    if (!b) return;
    if (b.dataset.slAct === 'cancel') return s.close();
    if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(d.time || '')) { toast(tr('اختر وقت الحصة'), { err: true }); return; }
    const list = sanitizeSchedule(S.settings.schedule);
    if (list.some((x) => x.classId === d.classId && x.day === d.day && x.time === d.time)) { toast(tr('هذه الحصة مضافة من قبل'), { err: true }); return; }
    list.push({ id: 'r' + Math.random().toString(36).slice(2, 9), classId: d.classId, day: d.day, time: d.time, period: d.period ? Number(d.period) : null });
    S.settings.schedule = sortSchedule(list);
    await saveSettingsNow();
    s.close();
    toast(tr('أُضيفت الحصة ✓'));
    await syncReminders();
    render();
  });
}

// أندرويد: يعيد جدولة الإشعارات حسب الجدول الحالي
async function syncReminders() {
  if (!platform.isNative || REMOTE) return null;
  const r = await syncNativeReminders(platform.plugin('LocalNotifications'), {
    schedule: allEntries(), classes: S.classes, minutesBefore: remindMinutes(), enabled: S.settings.remindersOn !== false,
  });
  S.ui.remState = r;
  return r;
}

// ملف التقويم (آيفون/المتصفح، وأندرويد كخيار إضافي)
async function exportScheduleICS() {
  const text = buildICS(allEntries(), S.classes, remindMinutes());
  S.meta.ttCalDone = true; store.setMeta('ttCalDone', true).catch(() => {});
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const name = tr('جدول-الحصص') + '.ics';
  if (platform.isIOS && !platform.isNative) {
    // آيفون: فتح الملف يعرض «إضافة الكل» لتقويم الجوال
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (!w) location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return;
  }
  await platform.saveFile(name, blob, 'text/calendar');
}

function Tools() {
  const item = (act, ic, t, sub, extra = '') => `<button type="button" class="list-item" data-act="${act}" ${extra}>${icon(ic)}<span class="grow"><strong>${t}</strong><small>${sub}</small></span>${icon('fwd')}</button>`;
  const has = S.classes.length > 0;
  return T`${appbar({ title: tr('الإدارة'), backBtn: false })}
  <div class="wrap stack">
    <div class="section-title">الصفوف</div>
    <div class="list">
      ${item('new-class', 'plus', tr('إضافة صف'), tr('بإدخال الأسماء أو لصقها'))}
      ${item('import-classes', 'upload', tr('إنشاء صفوف من ملف'), tr('كشف Excel أو PDF فيه صف أو أكثر — حتى الممسوح ضوئيًا'))}
    </div>
    ${REMOTE || !S.classes.length ? '' : T`<div class="section-title">خطة المنهج</div>
    <div class="list">
      ${item('plan-sheet', 'calendar', tr('عناوين الدروس من خطة المنهج'), tr('تعبئة عنوان كل أسبوع (١–١٠) حسب الصف'))}
    </div>`}
    ${REMOTE ? '' : T`<div class="section-title">الحصص</div>
    <div class="list">
      ${item('go', 'bell', tr('جدول الحصص والتذكير'), platform.isNative ? tr('تنبيه قبل كل حصة بالوقت الذي تختاره') : tr('أضف حصصك لتقويم الجوال مع تنبيه قبل كل حصة'), 'data-to="schedule"')}
    </div>`}
    <div class="section-title">النقل بين المعلمين</div>
    <div class="list">
      ${has ? item('handover-pick', 'send', tr('تسليم صف كامل لمعلم آخر'), tr('كل الطلاب مع الدرجات والغياب والملاحظات في ملف واحد')) : ''}
      ${has ? item('transfer-pick', 'move', tr('نقل طلاب'), tr('طالب أو أكثر لمعلم آخر أو لصف آخر عندك')) : ''}
      ${has && !REMOTE ? item('delete-pick', 'trash', tr('حذف صف'), tr('اختر الصف — يُحذف مع درجاته، وتقدر تتراجع بعدها')) : ''}
      ${item('go', 'inbox', tr('استقبال صف أو طلاب'), tr('من ملف أرسله معلم آخر'), 'data-to="transferIn"')}
    </div>
    ${REMOTE ? T`<p class="hint">${icon('shield')} النسخ الاحتياطي والاسترجاع وحذف البيانات تتم من الجوال (البيانات محفوظة فيه).</p>` : T`<div class="section-title">النسخ الاحتياطي</div>
    <div class="list">
      <div class="list-item"><span class="grow"><strong>آخر نسخة احتياطية</strong><small class="num">${S.meta.lastBackupAt ? ar(new Date(S.meta.lastBackupAt).toLocaleDateString('en-GB')) : tr('لم تُحفظ بعد')}</small></span>${S.meta.persist === 'granted' ? T`<span class="status-pill ok">${icon('shield')} التخزين محمي</span>` : ''}</div>
      ${item('backup', 'download', tr('حفظ نسخة احتياطية'), tr('كل الصفوف والدرجات في ملف — على الجوال وفي iCloud'))}
      ${item('restore', 'upload', tr('استرجاع نسخة'), tr('من ملف نسخة احتياطية سابق (يستبدل البيانات الحالية)'))}
    </div>`}
    ${REMOTE ? '' : T`<div class="section-title">منطقة الخطر</div>
    <div class="list">
      <button type="button" class="list-item" data-act="wipe">${icon('trash')}<span class="grow"><strong style="color:var(--error)">حذف كل البيانات</strong><small>كل الصفوف والدرجات من هذا الجهاز — احفظ نسخة أولًا</small></span></button>
    </div>`}
  </div>`;
}

// اختيار صف (لتسليمها أو نقل طلاب منها)
function pickClass(title) {
  return new Promise((resolve) => {
    let res = null;
    const s = openSheet(T`<h2>${esc(title)}</h2><div class="list">${S.classes.map((c) => `<button type="button" class="list-item" data-pc="${c.id}">${icon('users')}<span class="grow"><strong>${esc(c.label)}</strong><small>${students(c.names.length)}</small></span>${icon('fwd')}</button>`).join('')}</div>
      <div class="actions"><button type="button" class="btn" data-pc="">إلغاء</button></div>`, { label: title, onClose: () => resolve(res) });
    s.sheet.addEventListener('click', (e) => { const b = e.target.closest('[data-pc]'); if (!b) return; res = b.dataset.pc ? cls(b.dataset.pc) : null; s.close(); });
  });
}

// =====================================================================
// تبويب «التقارير»: كشوف PDF للطباعة وكشف Excel
// =====================================================================
function Reports() {
  if (!S.classes.length) {
    return T`${appbar({ title: tr('التقارير'), backBtn: false })}<div class="wrap"><div class="empty card">${ART_EMPTY}<h2>لا توجد صفوف بعد</h2><p>أضف صفًا وارصد الدرجات، ثم اطبع كشوفه من هنا.</p><button type="button" class="btn primary" data-act="new-class">${icon('plus')} إضافة صف</button></div></div>`;
  }
  if (!S.ui.reportClass || !cls(S.ui.reportClass)) S.ui.reportClass = S.classes[0].id;
  const c = cls(S.ui.reportClass);
  const d = dataOf(c.id);
  const n = c.names.length;
  const pr = progress(d, n);
  const card = (act, ic, t, sub) => `<button type="button" class="report-card" data-act="${act}" data-id="${c.id}">${icon(ic)}<span><strong>${t}</strong><small>${sub}</small></span></button>`;
  return T`${appbar({ title: tr('التقارير'), backBtn: false })}
  <div class="wrap stack">
    <button type="button" class="pick-btn" data-act="report-class-pick" aria-haspopup="dialog"><span class="pick-ico">${icon('users')}</span><span class="grow"><small>الصف</small><strong>${esc(c.label)}</strong><span class="pick-meta">${students(n)} · رصد ${ar(Math.round(pr.ratio * 100))}%</span></span><span class="pick-chev" aria-hidden="true">تغيير</span></button>
    <p class="hint">التقارير تُطبع أو تُحفظ PDF من نافذة الطباعة.</p>
    <div class="report-grid">
      ${card('report-grades', 'sheet', tr('كشف الدرجات'), tr('الشامل، أو كل فترة بالتفصيل، أو الدرجات النهائية — PDF'))}
      ${card('report-4060', 'checkCircle', tr('رصد 40 + 60'), tr('السلوك 5، المشاركة 10، التطبيق 25، والمشاريع والعملي — Excel وPDF'))}
      ${card('report-attendance', 'calendar', tr('كشف الحضور والغياب'), tr('غياب كل طالب في كل أسبوع — PDF'))}
      ${card('export-xlsx-official', 'download', tr('كشف Excel الرسمي'), tr('ملف xlsx بأوراق المتابعة والطباعة والرصد — بعد اكتمال الرصد'))}
      ${card('report-student', 'users', tr('تقرير طالب'), tr('درجات طالب واحد مع ملاحظاته — PDF'))}
    </div>
  </div>`;
}

// ===================== القسم (رئيس القسم): كل الشعب وكل المعلمين =====================
const DEPT_TABS = [['now', 'الآن'], ['subs', 'الاحتياط'], ['teachers', 'المعلمون'], ['sections', 'الشعب'], ['log', 'السجل'], ['reports', 'التقارير']];
const KIND_TEXT = { absent: 'يرصد الغياب', grades: 'يرصد الدرجات', star: 'يضع نجوم التميّز', notes: 'يكتب ملاحظات' };
const SCREEN_TEXT = { home: 'في صفحة الصفوف', reports: 'في التقارير', settings: 'في الإعدادات', tools: 'في الإدارة', live: 'في العرض', dept: 'في صفحة القسم', schedule: 'في جدول الحصص', school: 'يضيف صفوفًا' };
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
function agoText(t) {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? tr('الآن') : m < 60 ? T`قبل ${ar(m)} د` : T`قبل ${ar(Math.round(m / 60))} س`;
}
// كل الشعب المعروفة: المخزن المشترك + صفوف رئيس القسم + قائمة المدرسة
function deptSections() {
  const share = S.share || {};
  const own = shareOwn();
  const keys = new Set(Object.keys(share).filter((k) => k.startsWith('sec:')));
  for (const k of own.keys()) keys.add(k);
  const r = S.meta.schoolRoster;
  if (r) for (const g of sortedGrades(r)) for (const x of sortedSections(r.grades[g])) keys.add(`sec:${g}-${x}`);
  return [...keys].map((k) => {
    const [g, x] = k.slice(4).split('-');
    const sh = share[k];
    const c = own.get(k);
    const names = c ? c.names : sh ? sh.names : (r && r.grades[g] && r.grades[g][x]) || [];
    const data = c ? dataOf(c.id) : sh ? sh.data : null;
    const pr = data && names.length ? Math.round(progress(data, names.length).ratio * 100) : 0;
    const owner = sh && sh.owner ? sh.owner : null;
    return { k, g, x, label: sectionLabel(g, x), names, data, n: names.length, pr, who: owner ? (owner.name || owner.u) : '', ou: owner ? owner.u : '', has: !!(sh || c) };
  }).sort((a, b) => Number(a.g) - Number(b.g) || Number(a.x) - Number(b.x));
}
// توفر المعلمين اليوم (يحدده رئيس القسم) — مستند مشترك مشفّر
const awayToday = () => { const v = S.deptAvail; return v && v.date === todayKey() && Array.isArray(v.away) ? v.away : []; };
async function setAway(name, away) {
  const list = new Set(awayToday());
  if (away) list.add(name); else list.delete(name);
  S.deptAvail = { date: todayKey(), away: [...list].slice(0, 100) };
  if (C.share) C.share.touch('dept:avail');
  render();
}
// المعلمون الفاضون في حصة معيّنة اليوم (من جدول المدرسة)، بلا الغائبين
function freeTeachers(tt, day, p, away) {
  return Object.keys(tt.teachers).filter((n) => !away.includes(n) && !tt.teachers[n].some((x) => x.d === day && p >= x.p && p < x.p + x.n)).sort((a, b) => a.localeCompare(b, 'ar'));
}
// حسابات المعلمين (لرئيس القسم): من خرج من المدرسة يُوقف حسابه، وبياناته تبقى
function sinceText(t) { const d = Math.floor((Date.now() - t) / 86400000); return d < 1 ? agoText(t) : d === 1 ? tr('أمس') : T`قبل ${ar(d)} يوم`; }
const staffName = (u) => { const st = S.sdocs['dept:staff'] || {}; return st[u] && st[u].name ? st[u].name : ''; };
function deptAccounts() {
  if (!C.headAcc && !C.headAccBusy && C.session) {
    C.headAccBusy = true;
    cloud.headAccounts(C.session).then((a) => { C.headAcc = a || []; C.headAccErr = !a; }).finally(() => { C.headAccBusy = false; if (route().name === 'dept') render(); });
  }
  if (!C.headAcc) return T`<div class="section-title">حسابات المعلمين</div><p class="hint">جارٍ التحميل…</p>`;
  if (C.headAccErr) return T`<div class="section-title">حسابات المعلمين</div><p class="hint">تعذّر تحميل الحسابات — تأكد من الاتصال بالإنترنت.</p>`;
  const rows = [...C.headAcc].sort((a, b) => (staffName(a.u) || a.u).localeCompare(staffName(b.u) || b.u, 'ar')).map((a) => {
    const nm = staffName(a.u);
    const state = a.disabled ? T`<span class="badge warn">موقوف</span>` : a.lastLogin ? T`آخر دخول ${sinceText(a.lastLogin)}` : T`<span class="acc-new">ما دخل للحين</span>`;
    const btn = a.role === 'head' ? T`<span class="badge">رئيس القسم</span>` : a.u === meU() ? '' : a.disabled
      ? T`<button type="button" class="btn sm primary" data-act="acc-toggle" data-u="${esc(a.u)}" data-v="0">تفعيل</button>`
      : T`<button type="button" class="btn sm" data-act="acc-toggle" data-u="${esc(a.u)}" data-v="1">إيقاف</button>`;
    return T`<div class="list-item acc-row ${a.disabled ? 'off' : ''}" data-u="${esc(a.u)}"><span class="grow"><strong>${esc(nm || a.u)}</strong>${a.resetter ? T` <span class="badge">كلمات السر</span>` : ''}<small><span dir="ltr">${esc(a.u)}</span> · ${state}</small></span>${btn}</div>`;
  }).join('');
  const rs = C.headAcc.find((a) => a.resetter);
  const resetBox = T`<div class="section-title">مسؤول كلمات السر</div>
    <div class="list"><button type="button" class="list-item" data-act="pick-resetter">${icon('lock')}<span class="grow"><strong>${rs ? esc(staffName(rs.u) || rs.u) : tr('لا أحد')}</strong><small>المعلم اللي يقدر يسوي كلمة سر جديدة لمعلم نساها</small></span>${icon('fwd')}</button></div>`;
  return T`${resetBox}<div class="section-title">حسابات المعلمين</div><div class="list">${rows}</div><p class="hint">معلم خرج من المدرسة؟ اضغط «إيقاف»: ما يقدر يدخل بعدها، وشعبه ودرجاتها تبقى عندك في «القسم».</p>`;
}
/** رئيس القسم يختار «مسؤول كلمات السر» من المعلمين */
function pickResetter() {
  const list = (C.headAcc || []).filter((a) => a.role !== 'head' && !a.disabled).map((a) => ({ u: a.u, name: staffName(a.u) || a.u, on: !!a.resetter })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const rows = list.map((x) => T`<button type="button" class="list-item ${x.on ? 'on' : ''}" data-ru="${esc(x.u)}"><span class="ra-avatar">${icon('user')}</span><span class="grow"><strong>${esc(x.name)}</strong><small dir="ltr" style="text-align:start">${esc(x.u)}</small></span>${x.on ? icon('check') : ''}</button>`).join('');
  const s = openSheet(T`<h2>مسؤول كلمات السر</h2><p class="hint">اختر معلمًا واحدًا: يقدر يسوي كلمة سر جديدة لأي معلم نسى كلمة سره. أنت ما تحتاج تسويها.</p>
    <div class="list" style="max-height:55vh;overflow:auto">${rows || T`<p class="hint">لا يوجد معلمون بعد.</p>`}</div>
    ${list.some((x) => x.on) ? T`<button type="button" class="btn block" data-ru="">بدون مسؤول</button>` : ''}`, { label: tr('مسؤول كلمات السر') });
  s.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ru]');
    if (!b) return;
    const u = b.dataset.ru;
    s.close();
    if (!(await cloud.headSetResetter(C.session, u))) { toast(tr('تعذّر — تأكد من الاتصال بالإنترنت.'), { err: true }); return; }
    for (const a of C.headAcc || []) a.resetter = a.u === u;
    toast(u ? T`صار ${staffName(u) || u} مسؤول كلمات السر` : tr('ما في مسؤول كلمات سر'));
    render();
  });
}
/** «مسؤول كلمات السر»: يسوي كلمة سر جديدة لمعلم نساها */
async function openResetSheet() {
  const acc = await cloud.headAccounts(C.session);
  if (!acc) { toast(tr('تعذّر — تأكد من الاتصال بالإنترنت.'), { err: true }); return; }
  const list = acc.filter((a) => a.role !== 'head' && !a.disabled && a.u !== meU()).map((a) => ({ u: a.u, name: staffName(a.u) || a.u })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const rows = list.map((x) => T`<button type="button" class="list-item" data-rp="${esc(x.u)}"><span class="ra-avatar">${icon('user')}</span><span class="grow"><strong>${esc(x.name)}</strong><small dir="ltr" style="text-align:start">${esc(x.u)}</small></span>${icon('fwd')}</button>`).join('');
  const s = openSheet(T`<h2>كلمة سر جديدة لمعلم</h2><p class="hint">اختر المعلم اللي نسى كلمة سره.</p><div class="list" style="max-height:60vh;overflow:auto">${rows || T`<p class="hint">لا يوجد معلمون بعد.</p>`}</div>`, { label: tr('كلمة سر جديدة لمعلم') });
  s.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rp]');
    if (!b) return;
    const x = list.find((y) => y.u === b.dataset.rp);
    s.close();
    if (!x) return;
    const ok = await confirmDialog({ title: T`كلمة سر جديدة لـ ${x.name}؟`, text: tr('كلمة سره القديمة توقف ويطلع من أجهزته. درجاته باقية في جواله وفي «القسم»، وترجع لحسابه أول ما يدخل بكلمة السر الجديدة.'), ok: tr('سوِّ كلمة سر جديدة') });
    if (!ok) return;
    const pass = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    const r = await cloud.resetPassword(C.session, x.u, pass, S.meta.schoolCode || '');
    if (r !== 'ok') { toast(r === 'offline' ? tr('تعذّر — تأكد من الاتصال بالإنترنت.') : tr('ما تقدر تسوي كلمة سر لهذا الحساب.'), { err: true }); return; }
    openSheet(T`<h2>${icon('check')} كلمة السر الجديدة</h2><p>اسم المستخدم: <b dir="ltr">${esc(x.u)}</b></p><p class="reset-pass num" dir="ltr" data-testid="new-pass">${pass}</p><p class="hint">أعطها للمعلم. يدخل فيها من جديد، ويقدر يغيّرها من الإعدادات. هذي الكلمة ما تنحفظ عندك ولا تطلع مرة ثانية.</p>`, { label: tr('كلمة السر الجديدة') });
  });
}
async function toggleAccount(u, on) {
  const nm = staffName(u) || u;
  if (on && !(await confirmDialog({ title: T`إيقاف حساب ${nm}؟`, text: tr('ما يقدر يدخل التطبيق بعدها، ويخرج من كل أجهزته. شعبه ودرجاتها تبقى في «القسم» وتقدر تنقلها لمعلم ثاني، وتقدر تعيد تفعيل حسابه متى ما تبي.'), ok: tr('إيقاف'), danger: true }))) return;
  if (!(await cloud.headDisable(C.session, u, on))) { toast(tr('تعذّر — تأكد من الاتصال بالإنترنت.'), { err: true }); return; }
  const a = (C.headAcc || []).find((x) => x.u === u);
  if (a) a.disabled = on;
  toast(on ? T`أُوقف حساب ${nm}` : T`فُعّل حساب ${nm}`);
  render();
}
function Dept() {
  if (C.role !== 'head' || !C.session) return Home();
  const head = appbar({ title: C.dept ? T`قسم ${deptName(C.dept)}` : tr('القسم'), backBtn: false });
  if (!S.meta.schoolCode) {
    return T`${head}<div class="wrap"><div class="empty card">${ART_USERS}<h2>أدخل رمز المدرسة</h2><p>بعدها تظهر لك كل الشعب ودرجاتها، وتقدر تفتح أي شعبة وتعدّلها.</p><button type="button" class="btn primary lg" data-act="school-code">${icon('lock')} رمز المدرسة</button></div></div>`;
  }
  const tab = DEPT_TABS.some(([k]) => k === S.ui.deptTab) ? S.ui.deptTab : 'now';
  const secs = deptSections();
  const withData = secs.filter((x) => x.has);
  const online = (C.presence || []).filter((x) => !(C.session && x.u === C.session.u));
  const onlineU = new Set(online.map((x) => x.u));
  const away = awayToday();
  const urgentOpen = subsList().filter((r) => r.kind === 'urgent' && !r.cancelled && !r.takenBy && !subOver(r)).length;
  const tabs = T`<div class="seg dept-tabs" role="tablist">${DEPT_TABS.map(([k, t]) => T`<button type="button" role="tab" data-act="dept-tab" data-v="${k}" aria-pressed="${tab === k}">${tr(t)}${k === 'now' && online.length ? T` <b class="num dept-dotn">${ar(online.length)}</b>` : ''}${k === 'subs' && urgentOpen ? ` <b class="num dept-dotn urgent" data-testid="subs-urgent-n">${ar(urgentOpen)}</b>` : ''}</button>`).join('')}</div>`;
  const sum = T`<div class="dept-sum">
      <div><b class="num">${ar(online.length)}</b><span>متصل الآن</span></div>
      <div><b class="num">${ar(withData.length)}</b><span>شعبة فيها بيانات</span></div>
      <div><b class="num">${ar(withData.length ? Math.round(withData.reduce((a, x) => a + x.pr, 0) / withData.length) : 0)}%</b><span>متوسط الرصد</span></div>
    </div>`;
  let body = '';
  if (tab === 'now') {
    const onl = online.length ? online.sort((a, b) => (b.at || b.t) - (a.at || a.t)).map((x) => {
      const doing = x.cls ? T`${x.kind ? tr(KIND_TEXT[x.kind] || '') : tr('فاتح الصف')} — <b>${esc(x.cls)}</b>${x.w ? T` · الأسبوع ${ar(x.w)}` : ''}` : tr(SCREEN_TEXT[x.screen] || 'في التطبيق');
      return T`<div class="list-item dept-on"><span class="dot-on"></span><span class="grow"><strong>${esc(x.name)}</strong><small>${doing}${x.at ? T` · آخر نشاط ${agoText(x.at)}` : ''}</small></span>${x.role === 'head' ? T`<span class="badge">رئيس القسم</span>` : ''}</div>`;
    }).join('') : T`<p class="hint" style="padding:8px 4px">لا يوجد معلم متصل الآن.</p>`;
    // التوفر والبدلاء (من جدول المدرسة)
    const tt = S.meta.timetable;
    const day = new Date().getDay();
    let avail = '';
    if (tt) {
      const names = Object.keys(tt.teachers).sort((a, b) => a.localeCompare(b, 'ar'));
      const rows = names.map((n) => {
        const isAway = away.includes(n);
        const today = tt.teachers[n].filter((x) => x.d === day);
        const subs = isAway && today.length ? T`<div class="dept-subs">${today.map((x) => {
          const free = freeTeachers(tt, day, x.p, away).filter((m) => m !== n);
          const lab = x.g ? sectionLabel(x.g, x.s) : tr(x.t);
          return T`<div class="dept-sub"><span class="num">${x.n > 1 ? T`الحصتان ${ar(x.p)}–${ar(x.p + 1)}` : T`الحصة ${ar(x.p)}`}</span><strong>${esc(lab)}</strong><small>فاضي: ${free.length ? free.map(esc).join('، ') : tr('لا أحد')}</small></div>`;
        }).join('')}</div>` : isAway ? T`<p class="hint" style="margin:6px 0 0">لا حصص له اليوم.</p>` : '';
        return T`<div class="dept-av-row ${isAway ? 'away' : ''}"><div class="row" style="gap:8px;align-items:center"><span class="grow"><strong>${esc(n)}</strong>${isAway ? T` <span class="badge warn">غير متوفر</span>` : ''}<small>${(() => { const k = today.filter((x) => x.g).length; return !k ? tr('لا حصص اليوم') : k === 1 ? tr('حصة واحدة اليوم') : k === 2 ? tr('حصتان اليوم') : T`${ar(k)} حصص اليوم`; })()}</small></span>
          <button type="button" class="btn sm ${isAway ? 'primary' : ''}" data-act="dept-away" data-n="${esc(n)}" data-v="${isAway ? '0' : '1'}">${isAway ? tr('متوفر') : tr('غير متوفر')}</button></div>${subs}</div>`;
      }).join('');
      avail = T`<div class="section-title">توفر المعلمين اليوم</div><div class="card dept-avail">${rows}</div><p class="hint">اضغط «غير متوفر» عند المعلم الغائب، وتظهر حصصه اليوم ومن هو فاضي يقدر ياخذ مكانه.</p>`;
    }
    body = T`<div class="section-title">المتصلون الآن</div><div class="list">${onl}</div>${avail}`;
  } else if (tab === 'subs') {
    body = deptSubsBody();
  } else if (tab === 'teachers') {
    const byT = new Map();
    for (const x of withData) { const t = x.who || tr('بدون معلم'); if (!byT.has(t)) byT.set(t, { list: [], u: x.ou }); byT.get(t).list.push(x); }
    const cards = [...byT.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ar')).map(([t, o]) => {
      const avgP = Math.round(o.list.reduce((a, x) => a + x.pr, 0) / o.list.length);
      const isOn = o.u && onlineU.has(o.u);
      const isAway = away.includes(t);
      return T`<div class="dept-t card"><div class="row" style="gap:8px;align-items:center"><span class="dept-av">${icon('user')}${isOn ? '<i class="dot-on"></i>' : ''}</span><span class="grow"><strong>${esc(t)}</strong>${isAway ? T` <span class="badge warn">غير متوفر</span>` : ''}<small>${ar(o.list.length)} شعبة · رصد ${ar(avgP)}%${isOn ? T` · <span class="on-txt">متصل</span>` : ''}</small></span></div>
        <div class="dept-chips">${o.list.map((x) => T`<button type="button" class="dept-chip" data-act="dept-open" data-k="${x.k}"><span>${esc(x.label)}</span><b class="num">${ar(x.pr)}%</b></button>`).join('')}</div></div>`;
    }).join('');
    body = T`${cards ? T`<div class="dept-teachers">${cards}</div>` : T`<p class="hint">لا توجد بيانات بعد.</p>`}${deptAccounts()}`;
  } else if (tab === 'sections') {
    body = [...new Set(secs.map((x) => x.g))].map((g) => T`<div class="section-title">الصف ${gradeName(g)}</div>
    <div class="dept-grid">${secs.filter((x) => x.g === g).map((x) => T`<button type="button" class="card dept-sec ${x.has ? (x.pr < 20 ? 'low' : '') : 'empty'}" data-act="dept-sec" data-k="${x.k}">
      <strong>${esc(x.label)}</strong><small>${x.who ? esc(x.who) : (x.has ? tr('بدون معلم') : tr('لا توجد بيانات بعد'))}</small>
      <span class="dept-bar"><i style="width:${x.pr}%"></i></span><span class="dept-meta num">${students(x.n)} · ${ar(x.pr)}%</span></button>`).join('')}</div>`).join('') || T`<p class="hint">لا توجد شعب بعد.</p>`;
  } else if (tab === 'log') {
    const who = (o) => (o ? esc(o.name || o.u) : tr('بدون معلم'));
    const log = S.sdocs['dept:log'] || {};
    const entries = Object.values(log).filter((e) => e && e.at).sort((a, b) => b.at - a.at).slice(0, 100).map((e) => {
      const what = e.type === 'class' ? T`نقل «<b>${esc(e.label)}</b>» من ${who(e.from)} إلى ${who(e.to)}`
        : e.type === 'students' ? T`نقل ${students(e.n || 0)} من «<b>${esc(e.label)}</b>» إلى «<b>${esc(e.toSec || '')}</b>»`
        : e.type === 'free' ? T`تحرير «<b>${esc(e.label)}</b>» (كانت لـ ${who(e.from)})`
        : T`${who(e.from)} أزال «<b>${esc(e.label)}</b>» من صفوفه — صارت متاحة`;
      return T`<div class="list-item dept-log"><span class="grow"><span>${what}</span><small>${e.by ? T`بواسطة ${esc(e.by.name || e.by.u)} · ` : ''}${agoText(e.at)}</small></span></div>`;
    }).join('');
    const waiting = Object.entries(S.sdocs).filter(([k, v]) => k.startsWith('xfer:') && v && Object.keys(v).length).map(([k, v]) => {
      const n = Object.values(v).reduce((a, x) => a + ((x && x.t && x.t.students) ? x.t.students.length : 0), 0);
      const [g, x] = k.slice(5).split('-');
      return T`<div class="list-item"><span class="dot-wait"></span><span class="grow"><strong>${students(n)} بانتظار الاستلام في «${esc(sectionLabel(g, x))}»</strong><small>يصلون لمعلم الشعبة أول ما يفتح التطبيق</small></span></div>`;
    }).join('');
    body = T`${waiting ? T`<div class="section-title">بانتظار الاستلام</div><div class="list">${waiting}</div>` : ''}
      <div class="section-title">سجل النقل والحجز</div><div class="list">${entries || T`<p class="hint" style="padding:8px 4px">لا توجد عمليات نقل بعد.</p>`}</div>`;
  } else {
    const item = (act, ic, t, sub) => `<button type="button" class="list-item" data-act="${act}">${icon(ic)}<span class="grow"><strong>${t}</strong><small>${sub}</small></span>${icon('fwd')}</button>`;
    body = T`<div class="list">
      ${item('dept-report', 'sheet', tr('تقرير القسم'), tr('كل الشعب: المعلم، نسبة الرصد، المتوسطات، دون النصف، الغياب — PDF'))}
      ${item('dept-sec-report', 'users', tr('تقرير شعبة'), tr('أي شعبة: كشف الدرجات (الشامل أو كل فترة)، الحضور والغياب، أو تقرير طالب'))}
      ${item('dept-sec-excel', 'download', tr('كشف Excel الرسمي لشعبة'), tr('ملف xlsx لأي شعبة'))}
    </div>`;
  }
  return T`${head}
  <div class="wrap wide stack dept">
    ${sum}
    ${tabs}
    ${C.share && C.share.state === 'offline' ? T`<p class="hint">${icon('cloudOff')} بدون إنترنت — تظهر آخر بيانات وصلت.</p>` : ''}
    ${body}
    <p class="hint">${icon('shield')} بيانات الشعب مشفّرة برمز المدرسة — الخادم لا يقرؤها. أي تعديل منك يصل لمعلم الشعبة فورًا.</p>
  </div>`;
}
// اختيار شعبة (رئيس القسم) ثم نوع التقرير
function deptPickSection(title, filter = () => true) {
  return new Promise((resolve) => {
    let res = null;
    const secs = deptSections().filter((x) => x.n && filter(x));
    const s = openSheet(T`<h2>${esc(title)}</h2><div class="list" style="max-height:60vh;overflow:auto">${secs.map((x) => T`<button type="button" class="list-item" data-pk="${x.k}"><span class="grow"><strong>${esc(x.label)}</strong><small>${x.who ? esc(x.who) + ' · ' : ''}${students(x.n)} · ${ar(x.pr)}%</small></span>${icon('fwd')}</button>`).join('')}</div>`, { label: title, onClose: () => resolve(res) });
    s.sheet.addEventListener('click', (e) => { const b = e.target.closest('[data-pk]'); if (!b) return; res = secs.find((x) => x.k === b.dataset.pk) || null; s.close(); });
  });
}
const virtualClass = (x) => ({ id: x.k, label: x.label, names: x.names.slice(), data: x.data ? localStore.sanitizeClassData(x.data) : emptyClassData() });
// رئيس القسم: خيارات الشعبة
function deptSecSheet(k) {
  const x = deptSections().find((y) => y.k === k);
  if (!x) return;
  const item = (act, ic, t, sub, extra = '') => `<button type="button" class="list-item" data-act="${act}" data-k="${k}" ${extra}>${icon(ic)}<span class="grow"><strong>${t}</strong><small>${sub}</small></span></button>`;
  const sh = openSheet(T`<h2>${esc(x.label)}</h2><p class="hint">${x.who ? T`محجوزة لـ <b>${esc(x.who)}</b>` : tr('غير محجوزة — متاحة لأي معلم')} · ${students(x.n)} · رصد ${ar(x.pr)}%</p>
    <div class="list">
      ${item('dept-open', 'users', tr('افتح الشعبة'), tr('اعرض الدرجات وعدّلها'))}
      ${x.has ? item('dept-assign', 'send', x.who ? tr('انقلها لمعلم آخر') : tr('أسندها لمعلم'), tr('تصله فورًا بكل بياناتها')) : ''}
      ${x.who ? item('dept-release', 'x', tr('حرّر الحجز'), tr('تصبح متاحة لأي معلم يختارها')) : ''}
    </div>
    <div class="actions"><button type="button" class="btn" data-x>إغلاق</button></div>`, { label: x.label });
  sh.sheet.addEventListener('click', (e) => { if (e.target.closest('[data-act]') || e.target.closest('[data-x]')) setTimeout(() => sh.close(), 0); });
}
async function deptSectionReport() {
  const x = await deptPickSection(tr('تقرير أي شعبة؟'));
  if (!x) return;
  const c = virtualClass(x);
  const opt = (v, t, sub) => `<button type="button" class="list-item" data-rk="${v}"><span class="grow"><strong>${t}</strong><small>${sub}</small></span>${icon('fwd')}</button>`;
  const sh = openSheet(T`<h2>${icon('sheet')} ${esc(c.label)}</h2><div class="list">
    ${opt('all', tr('كشف الدرجات الشامل'), tr('مجموع كل أسبوع والبنائي والنهائي'))}
    ${opt('p1', tr('الفترة الأولى بالتفصيل'), tr('الأسابيع 1–5 بالبنود'))}
    ${opt('p2', tr('الفترة الثانية بالتفصيل'), tr('الأسابيع من 6 بالبنود'))}
    ${opt('r4060', tr('رصد 40 + 60'), tr('البنائي 40 + المشاريع والعملي 60 — بعد اكتمال الرصد'))}
    ${opt('final', tr('رصد الدرجات النهائية'), tr('البنائي والمشاريع والاختبار — بعد اكتمال الرصد'))}
    ${opt('attendance', tr('كشف الحضور والغياب'), tr('غياب كل طالب في كل أسبوع'))}
    ${opt('student', tr('تقرير طالب'), tr('طالب واحد مع ملاحظاته'))}
  </div>`, { label: tr('نوع التقرير') });
  sh.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rk]');
    if (!b) return;
    sh.close();
    const k = b.dataset.rk;
    if (k === 'attendance') printReport('attendance', c);
    else if (k === 'student') { if (!c.names.length) { toast(tr('لا يوجد طلاب في هذا الصف')); return; } const i = await pickStudent(c, tr('تقرير أي طالب؟')); if (i != null) printReport('student', c, i); }
    else printReport('grades', c, null, k);
  });
}
async function deptReport() {
  let R;
  try { R = await import('./reports.js'); } catch { toast(tr('تعذّر تجهيز التقرير'), { err: true }); return; }
  const sections = deptSections().filter((x) => x.has).map((x) => ({ label: x.label, names: x.names, data: x.data, teacher: x.who, pr: x.pr }));
  await printHTML(R, R.deptReportHTML({ sections, settings: S.settings }), tr('تقرير_القسم'));
}

// فتح شعبة من القسم: إن لم تكن عند رئيس القسم تُضاف لصفوفه (ببياناتها) ثم تُفتح
async function deptOpen(k, extra = {}) { // extra: { tab, scrollTo } — لفتح أسبوع معيّن (من نافذة «الرصد لم يكتمل»)
  const own = shareOwn().get(k);
  if (own) { go('class', { id: own.id, ...extra }); return; }
  const [g, x] = k.slice(4).split('-');
  const sh = S.share && S.share[k];
  const r = S.meta.schoolRoster;
  const names = sh ? sh.names : (r && r.grades[g] && r.grades[g][x]) || [];
  const id = uid();
  S.classes.push({ id, label: sectionLabel(g, x), names: names.slice(0, MAX_STUDENTS) });
  S.grades[id] = sh ? localStore.sanitizeClassData(sh.data) : emptyClassData();
  await store.saveGrades(id, S.grades[id]);
  await saveClassesNow();
  go('class', { id, ...extra });
}

// اختيار صف من نافذة سفلية بنفس هوية التطبيق (بدل القائمة المنسدلة)
function pickClassSheet(current, done) {
  const items = S.classes.map((o) => {
    const p = Math.round(progress(dataOf(o.id), o.names.length).ratio * 100);
    return T`<button type="button" role="radio" class="cp" aria-checked="${o.id === current}" data-pick="${o.id}"><span class="cp-dot" aria-hidden="true"></span><span class="grow"><strong>${esc(o.label)}</strong><small>${students(o.names.length)} · رصد ${ar(p)}%</small></span></button>`;
  }).join('');
  const s = openSheet(T`<h2>اختر الصف</h2><div class="class-pick" role="radiogroup" aria-label="الصفوف">${items}</div>`, { label: tr('اختر الصف') });
  s.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    s.close();
    done(b.dataset.pick);
  });
}

function classCard(c) {
  if (ndDesk()) return ndClassCard(c);
  const n = c.names.length;
  const d = dataOf(c.id);
  const pr = progress(d, n);
  const pct = Math.round(pr.ratio * 100);
  const fw = n ? firstIncompleteWeek(d, n) : null;
  const where = fw == null ? '' : fw === 'fin' ? (finalsRemaining(d, n) ? tr('الدرجات النهائية') : tr('اكتمل كل شيء ✓')) : T`الأسبوع ${ar(fw)}`;
  // البطاقة كلها تفتح الصف (بلا زر منفصل) — بطاقتان في كل سطر على الجوال
  return T`<article class="card class-card tap" data-act="open-class" data-id="${c.id}" role="button" tabindex="0" aria-label="${esc(c.label)}">
    <h3>${esc(c.label)}</h3>
    <div class="cc-meta">${n ? students(n) : tr('بلا طلاب بعد')}</div>
    <div class="cc-where ${pct === 100 ? 'done' : ''}">${n ? (where || '') : T`${icon('plus')} أضف الطلاب`}</div>
    <div class="cc-foot"><div class="progress ${pct === 100 ? 'done' : ''}" role="progressbar" aria-label="نسبة الرصد" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div><b class="num">${ar(pct)}%</b></div>
  </article>`;
}

// =====================================================================
// الشاشة ٢ — الصف (إدخال الدرجات)
// =====================================================================
function ClassScreen(p) {
  const c = cls(p.id);
  if (!c) return Home();
  const n = c.names.length;
  const d = dataOf(c.id);
  if (p.tab == null) p.tab = S.ui.tab[c.id] ?? (n ? firstIncompleteWeek(d, n) : 1);
  S.ui.tab[c.id] = p.tab;

  const wide = WIDE.matches;
  // على الكمبيوتر: الأزرار ظاهرة. على الجوال: قائمة «⋯» واحدة حتى تبقى الشاشة للرصد فقط
  const tools = wide ? T`<div class="toolbar wrap" style="padding-top:0;padding-bottom:0">
    <button type="button" class="btn sm" data-act="edit-class" data-id="${c.id}">${icon('users')} الطلاب</button>
    <button type="button" class="btn sm" data-act="export-xlsx" data-id="${c.id}">${icon('sheet')} تصدير Excel</button>
    ${REMOTE ? T`<button type="button" class="btn sm primary" data-act="present" data-id="${c.id}">${icon('monitor')} اعرض للطلاب وارصد</button>` : T`<button type="button" class="btn sm" data-act="go-live" data-id="${c.id}">${icon('monitor')} عرض على الكمبيوتر</button>`}
    <button type="button" class="btn sm" data-act="go" data-to="transferOut" data-id="${c.id}">${icon('send')} نقل طلاب</button>
  </div>` : '';
  const menuBtn = wide ? '' : T`<button type="button" class="icon-btn labeled" data-act="class-menu" aria-label="خيارات الصف">${icon('more')}</button>`;
  const weekLabel = p.tab === 'fin' ? tr('الدرجات النهائية') : T`الأسبوع ${ar(p.tab)}`;
  const weekSub = !n ? '' : p.tab === 'fin'
    ? (finalsRemaining(d, n) ? T`باقي ${ar(finalsRemaining(d, n))}` : tr('مكتملة ✓'))
    : (weekComplete(d, p.tab, n) ? tr('مكتمل ✓') : T`باقي ${ar(weekRemaining(d, p.tab, n))} من ${ar(n)}`);
  const weekbar = T`<div class="weekbar">
    <button type="button" class="icon-btn" data-act="week-step" data-dir="-1" aria-label="الأسبوع السابق" ${p.tab === 1 ? 'disabled' : ''}>${icon('prev')}</button>
    <button type="button" class="week-btn" data-act="week-pick" aria-label="اختر الأسبوع"><b>${weekLabel} ▾</b><small id="week-sub">${weekSub}</small></button>
    <button type="button" class="icon-btn" data-act="week-step" data-dir="1" aria-label="الأسبوع التالي" ${p.tab === 'fin' ? 'disabled' : ''}>${icon('next')}</button>
  </div>`;

  const chips = T`<div class="chips" role="tablist" aria-label="الأسابيع">${Array.from({ length: ALL_WEEKS }, (_, i) => {
    const w = i + 1;
    const done = n && weekComplete(d, w, n);
    return T`<button type="button" role="tab" class="chip ${done ? 'done' : ''}" aria-selected="${p.tab === w}" data-act="tab" data-tab="${w}">${done ? icon('check') : ''}أسبوع ${ar(w)}</button>`;
  }).join('')}<button type="button" role="tab" class="chip ${n && !finalsRemaining(d, n) ? 'done' : ''}" aria-selected="${p.tab === 'fin'}" data-act="tab" data-tab="fin">${n && !finalsRemaining(d, n) ? icon('check') : ''}الدرجات النهائية</button></div>`;

  let body;
  if (!n) {
    body = T`<div class="wrap"><div class="empty card">${ART_USERS}<h2>لا يوجد طلاب في هذا الصف</h2><p>أضف الأسماء بلصقها أو استوردها من ملف Excel أو PDF.</p>
      <button type="button" class="btn primary lg" data-act="edit-class" data-id="${c.id}">${icon('plus')} أضف الطلاب</button>
      <button type="button" class="btn lg ghost" data-act="go" data-to="transferIn" data-id="${c.id}">${icon('inbox')} استقبال طلاب منقولين</button></div></div>`;
  } else {
    body = wide
      ? `<section id="cls-body" class="desk-body">${n > 30 && !p.painted ? skeleton() : (p.tab === 'fin' ? finTab(c, d) : weekTab(c, d, p.tab))}</section>`
      : `<div class="wrap wide"><section id="cls-body">${n > 30 && !p.painted ? skeleton() : (p.tab === 'fin' ? finTab(c, d) : weekTab(c, d, p.tab))}</section></div>`;
  }

  void tools; void chips;
  // الكمبيوتر: الرأس فيه كل بيانات الصف (والأسابيع في بطاقة «الأسبوع والتاريخ» باللوحة)
  const statusNow = !n ? '' : p.tab === 'fin'
    ? (finalsRemaining(d, n) ? T`<span class="status-pill">${icon('warn')} باقي ${ar(finalsRemaining(d, n))} من ${ar(n)} طالب</span>` : T`<span class="status-pill ok">${icon('checkCircle')} اكتملت الدرجات النهائية</span>`)
    : weekStatusHTML(d, p.tab, n);
  // اللوحة مخفية: الأسابيع تظهر مختصرة في الرأس (لا طريقة أخرى لتغيير الأسبوع)
  const miniWeeks = S.ui.sideHidden ? `<select class="select hdr-week" data-week-select aria-label="${tr('الأسبوع')}">${Array.from({ length: ALL_WEEKS }, (_, k) => k + 1).map((x) => `<option value="${x}" ${p.tab === x ? 'selected' : ''}>${T`الأسبوع ${ar(x)}`}</option>`).join('')}<option value="fin" ${p.tab === 'fin' ? 'selected' : ''}>${tr('الدرجات النهائية')}</option></select>` : '';
  const lessonTxt = wide && n && typeof p.tab === 'number' ? getWeekMeta(d, p.tab).lesson : '';
  const hdr = wide && n ? T`${miniWeeks}<span class="lesson-center" title="عنوان الدرس">${esc(lessonTxt)}</span>
    <div class="search hdr-search">${icon('search')}<input class="input" type="search" data-search placeholder="ابحث باسم الطالب أو رقمه" value="${esc(S.ui.search)}" aria-label="بحث"></div>` : '';
  // الكمبيوتر: عنوان درس الأسبوع (من خطة المنهج) يظهر تلقائيًا تحت اسم الصف — للعرض فقط
  // الكمبيوتر: تحت اسم الصف «باقي X من Y» (بدل عدد الطلاب)، وعنوان الدرس في وسط الرأس
  const sub = wide && n ? `<span id="week-status" class="hdr-status">${statusNow}</span>` : students(n);
  const taken = C.role !== 'head' && secKey(c) ? reservedBy(secKey(c)) : '';
  const takenHTML = taken ? T`<div class="wrap" style="padding-bottom:0"><div class="alert warn" data-testid="reserved">${icon('warn')}<div class="grow"><strong>هذه الشعبة محجوزة لـ ${esc(taken)}</strong><p>بياناتها عنده. أزلها من صفوفك إن لم تكن تدرّسها.</p><button type="button" class="btn sm" data-act="delete-class-id" data-id="${c.id}">${icon('trash')} أزلها من صفوفي</button></div></div></div>` : '';
  if (ND && wide && n) {
    // التصميم الجديد (الكمبيوتر): الاسم والعدد، وتحته عنوان الدرس (اختياري) والإحصاءات، والأسابيع في الجهة المقابلة
    ndOpen = null;
    return `<div class="ndc-head">
      <button type="button" class="btn ndc-back" data-act="back" aria-label="${tr('رجوع')}" title="${tr('رجوع')}">${icon('back')}</button>
      <h1 title="${esc(c.label)}"><bdi>${esc(c.label)}</bdi> <small class="cnt">${students(n)}</small></h1>
      ${ndWeeksHTML(c, d, p.tab)}
      <div class="ndc-sub">${typeof p.tab === 'number' ? `<span class="ndc-ltw" id="nd-lt">${ndLessonBtn(d, p.tab)}</span>` : ''}<span class="ndc-stats" id="nd-stats">${ndStatsHTML(c, d, p.tab)}</span>${C.session ? '' : '<span data-save-state></span>'}</div>
      <span id="week-status" class="hdr-status" hidden>${statusNow}</span>
      ${REMOTE ? `<div class="host-ctl" data-host>${hostCtlHTML()}</div>` : ''}
    </div>${takenHTML}${body}`;
  }
  if (ND_M && n && !wide) return `${ndmClassHead(c, d, p)}${takenHTML}${body}`;
  return `<div class="cls-head">${appbar({ title: c.label, sub, save: true, actions: wide ? hdr : menuBtn })}${n && !wide ? weekbar : ''}</div>${takenHTML}${body}`;
}
afterRender.class = (p) => {
  if (!p.painted) {
    p.painted = true;
    const c = cls(p.id);
    if (c && c.names.length > 30) requestAnimationFrame(() => { const b = document.getElementById('cls-body'); if (b) { b.innerHTML = p.tab === 'fin' ? finTab(c, dataOf(c.id)) : weekTab(c, dataOf(c.id), p.tab); afterRender.class(p); } });
  }
  const sel = main().querySelector('.chip[aria-selected="true"]');
  if (sel) sel.scrollIntoView({ inline: 'center', block: 'nearest' });
  if (p.scrollTo != null) {
    const target = main().querySelector(`[data-stu="${p.scrollTo}"]`);
    p.scrollTo = null;
    if (target) setTimeout(() => scrollToStu(target), 60);
  }
};

function skeleton() {
  return `<div class="stack" aria-busy="true">${'<div class="skel" style="height:120px"></div>'.repeat(5)}</div>`;
}

// =====================================================================
// التصميم الجديد — شاشة الصف على الكمبيوتر (ND): رأس + شريط أدوات زجاجي بقوائم + الجدول + بطاقة الطالب في الوسط
// =====================================================================
let ndOpen = null; // القائمة المفتوحة: qf (تعبئة سريعة) · more (المزيد) · f (الفلتر) · wk (الأسابيع الإضافية)
function ndMenu(m) {
  ndOpen = m && ndOpen !== m ? m : null;
  document.querySelectorAll('[data-ndm]').forEach((el) => el.classList.toggle('open', el.dataset.ndm === ndOpen));
  document.querySelectorAll('[data-act="nd-menu"]').forEach((b) => b.setAttribute('aria-expanded', String(b.dataset.m === ndOpen)));
}
// ضغطة خارج القائمة أو على أحد بنودها تغلقها (إلا بنود data-keep مثل نطاق الفلتر)
document.addEventListener('click', (e) => {
  if (!ndOpen || e.target.closest('[data-act="nd-menu"]')) return;
  const inMenu = e.target.closest('[data-ndm]');
  if (inMenu && (!e.target.closest('[data-act]') || e.target.closest('[data-keep]'))) return;
  ndMenu(null);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !ndOpen) return;
  const b = document.querySelector(`[data-act="nd-menu"][data-m="${ndOpen}"]`);
  ndMenu(null);
  if (b) b.focus();
});
const ndTip = (t) => `<span class="nd-tip" tabindex="0" role="note" aria-label="${esc(t)}" data-tip="${esc(t)}">!</span>`;
const ndOpenCls = (m) => (ndOpen === m ? 'open' : '');
const ndMean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
// حالة الأسبوع لزر الأسبوع: done مكتمل · part بدأ ولم يكتمل · '' لم يبدأ
function ndWeekState(c, d, w) {
  const n = c.names.length;
  if (weekComplete(d, w, n)) return 'done';
  return c.names.some((_, i) => isAbsent(d, w, i) || getItems(d, w, i).some((v) => v != null)) ? 'part' : '';
}
function ndWeeksHTML(c, d, tab) {
  const n = c.names.length;
  const b = (w, extra = '') => `<button type="button" role="tab" class="nd-wk ${ndWeekState(c, d, w)} ${extra} ${tab === w ? 'on' : ''}" aria-selected="${tab === w}" data-act="tab" data-tab="${w}" aria-label="${T`الأسبوع ${ar(w)}`}"${extra ? ` title="${tr('أسبوع إضافي — يدخل في المجموع إذا رُصد')}"` : ''}>${ar(w)}</button>`;
  const main10 = Array.from({ length: WEEKS }, (_, j) => b(j + 1)).join('');
  const ext = Array.from({ length: ALL_WEEKS - WEEKS }, (_, j) => b(WEEKS + j + 1, 'extra')).join('');
  const exOn = typeof tab === 'number' && tab > WEEKS;
  const finDone = n && !finalsRemaining(d, n);
  return `<div class="nd-weeks" role="tablist" aria-label="${tr('الأسابيع')}">${main10}
    ${ext ? `<span class="nd-wsep" aria-hidden="true"></span><div class="nd-mwrap"><button type="button" class="nd-wk wide more ${exOn ? 'on' : ''}" data-act="nd-menu" data-m="wk" aria-haspopup="true" aria-expanded="false" aria-label="${tr('أسابيع إضافية')}">${exOn ? ar(tab) : `${ar(WEEKS + 1)}–${ar(ALL_WEEKS)}`} <span class="caret" aria-hidden="true">▾</span></button><div class="nd-pop nd-wmenu" data-ndm="wk"><span class="cap">${tr('أسابيع إضافية')}</span>${ext}</div></div>` : ''}
    <button type="button" role="tab" class="nd-wk wide fin ${finDone ? 'done' : ''} ${tab === 'fin' ? 'on' : ''}" aria-selected="${tab === 'fin'}" data-act="tab" data-tab="fin">${tr('النهائية')}</button>
    ${ndTip(tr('أخضر = الأسبوع مكتمل، برتقالي = ناقص، والمحدّد = الأسبوع المفتوح. الأسابيع الإضافية تدخل في المجموع إذا رُصدت'))}
  </div>`;
}
// عنوان الدرس: اختياري لكل أسبوع — يظهر إن وُجد (اضغطه للتعديل)، وإلا رابط خفيف لإضافته
function ndLessonBtn(d, w) {
  const t = getWeekMeta(d, w).lesson;
  return t
    ? `<button type="button" class="nd-lt" data-act="lesson-edit" title="${esc(T`عنوان درس الأسبوع ${ar(w)} — اضغط للتعديل`)}">${esc(t)}</button>`
    : `<button type="button" class="nd-lt empty" data-act="lesson-edit" title="${esc(T`اكتب عنوان درس الأسبوع ${ar(w)} (اختياري)`)}">${tr('+ عنوان الدرس (اختياري)')}</button>`;
}
function ndLessonEdit(p) {
  const box = document.getElementById('nd-lt');
  const c = cls(p.id);
  if (!box || !c || typeof p.tab !== 'number') return;
  const w = p.tab;
  const inp = document.createElement('input');
  inp.className = 'nd-lt-in';
  inp.value = getWeekMeta(dataOf(c.id), w).lesson || '';
  inp.placeholder = tr('عنوان الدرس');
  inp.maxLength = 120;
  inp.autocomplete = 'off';
  inp.setAttribute('aria-label', T`عنوان درس الأسبوع ${ar(w)}`);
  let done = false;
  const finish = (save, refocus) => {
    if (done) return;
    done = true;
    const dd = dataOf(c.id);
    if (save) {
      const v = inp.value.trim();
      if (v !== (getWeekMeta(dd, w).lesson || '')) { setWeekMeta(dd, w, 'lesson', v); markDirty(c.id); livePatchMeta(c.id, w); }
    }
    const b = document.getElementById('nd-lt');
    if (b) { b.innerHTML = ndLessonBtn(dataOf(c.id), w); if (refocus) { const x = b.querySelector('button'); if (x) x.focus({ preventScroll: true }); } }
  };
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true, true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false, true); }
  });
  inp.addEventListener('blur', () => finish(true, false));
  box.replaceChildren(inp);
  inp.focus();
  inp.select();
}
// الإحصاءات تحت اسم الصف: نسبة الرصد (خانات هذا الأسبوع)، المتوسط، الغياب
function ndStatsHTML(c, d, w) {
  const n = c.names.length;
  const totals = c.names.map((_, i) => finalTotal(d, i)).filter((v) => v != null);
  const sep = '<span class="sep" aria-hidden="true">·</span>';
  const avgFin = ndMean(totals);
  if (w === 'fin') {
    return `<span>${tr('اكتمل النهائي')} <b class="num">${ar(totals.length)}/${ar(n)}</b></span>${sep}<span>${tr('المتوسط')} <b class="num">${fmt(avgFin)}</b>${ndTip(tr('متوسط المجموع النهائي للصف من ١٠٠'))}</span>`;
  }
  let filled = 0; let abs = 0;
  c.names.forEach((_, i) => {
    if (isAbsent(d, w, i)) { abs++; filled += ITEMS; } else filled += getItems(d, w, i).filter((v) => v != null).length;
  });
  const pct = n ? Math.round((filled / (n * ITEMS)) * 100) : 0;
  const wk = ndMean(c.names.map((_, i) => (isAbsent(d, w, i) ? null : weekTotal(d, w, i))).filter((v) => v != null));
  // قبل اكتمال أي مجموع نهائي: متوسط مجموع هذا الأسبوع (من ١٥) بدل «—»
  const avg = totals.length ? avgFin : wk;
  const avgTip = totals.length ? tr('متوسط المجموع النهائي للصف من ١٠٠') : T`متوسط مجموع هذا الأسبوع من ${ar(CONFIG.itemMax * ITEMS)} للطلاب المكتملين`;
  return `<span>${tr('الرصد')} <b class="num">${ar(pct)}%</b>${ndTip(tr('كم خانة رُصدت من درجات هذا الأسبوع (الغائب يُحسب مرصودًا)'))}</span>${sep}<span>${tr('المتوسط')} <b class="num">${fmt(avg)}</b>${ndTip(avgTip)}</span>${sep}<span>${tr('غياب')} <b class="num">${ar(abs)}</b></span>`;
}
function paintNdHead() {
  const r = route();
  if (!ND || r.name !== 'class') return;
  const c = cls(r.p.id);
  if (!c) return;
  const d = dataOf(c.id);
  if (ND_M) ndmPaintHead(c, d, r.p.tab);
  const s = document.getElementById('nd-stats');
  if (s) s.innerHTML = ndStatsHTML(c, d, r.p.tab);
  const lt = document.getElementById('nd-lt');
  if (lt && typeof r.p.tab === 'number' && !lt.querySelector('input')) lt.innerHTML = ndLessonBtn(d, r.p.tab);
}
// شريط الأدوات الزجاجي فوق الجدول
function ndToolbar(c, d, w) {
  const fin = w === 'fin';
  const f = S.ui.filter || 'all';
  const undoOn = S.ui.undo && S.ui.undo.classId === c.id && S.ui.undo.week === w;
  const live = REMOTE ? `<button type="button" class="btn" data-act="present" data-id="${c.id}">${icon('monitor')} ${tr('اعرض للطلاب')}</button>`
    : DESK_WEB ? '' : `<button type="button" class="btn" data-act="go-live" data-id="${c.id}">${icon('monitor')} ${tr('اعرض للطلاب')}</button>`;
  const item = (attrs, label, sub = '', ic = '', cls2 = '') => `<button type="button" role="menuitem" class="${cls2}" ${attrs}>${ic ? icon(ic) : ''}<span class="lbl">${label}${sub ? `<small>${sub}</small>` : ''}</span></button>`;
  const qf = fin
    ? `<div class="ttl">${tr('الخانات الفارغة فقط')}</div>
      ${item('data-act="fill-fin" data-k="all"', tr('الكل كامل'), tr('كل الدرجات النهائية'), 'plus')}<hr>
      ${FINS.map((x, k) => item(`data-act="fill-fin" data-k="${k}"`, `${esc(x.label)} <span class="num muted">${ar(x.max)}</span>`)).join('')}`
    : `<div class="ttl">${T`للأسبوع ${ar(w)} فقط — الخانات الفارغة للحاضرين`}</div>
      ${item('data-act="fill" data-k="all"', tr('الكل كامل'), tr('كل البنود'), 'plus')}<hr>
      <div class="ttl">${tr('الكل كامل في بند واحد')}</div>
      ${CRIT.map((cr, k) => item(`data-act="fill" data-k="${k}"`, esc(cr.label))).join('')}<hr>
      ${item('data-act="nd-present"', tr('الكل حاضر'), tr('يرجّع الغائبين حاضرين'), 'check')}<hr>
      ${item('data-act="nd-clear"', tr('امسح درجات الأسبوع'), tr('تقدر تتراجع بعدها'), '', 'danger')}`;
  const meta = fin ? null : getWeekMeta(d, w);
  const more = `${item(`data-act="add-student" data-id="${c.id}"`, tr('طالب جديد'), '', 'plus')}
    ${item(`data-act="edit-class" data-id="${c.id}"`, tr('قائمة الطلاب'), '', 'users')}
    ${item(`data-act="go" data-to="transferOut" data-id="${c.id}"`, tr('نقل طلاب'), '', 'send')}<hr>
    ${item(`data-act="export-xlsx" data-id="${c.id}"`, tr('تصدير Excel (متابعة)'), tr('غير نهائي — الرسمي من التقارير'), 'sheet')}
    ${item(`data-act="report-grades" data-id="${c.id}"`, tr('طباعة كشف'), '', 'file')}
    ${meta ? item('data-act="week-tools"', tr('تاريخ الأسبوع'), meta.date ? esc(meta.date) : tr('لم يُكتب بعد'), 'calendar') : ''}
    ${REMOTE ? '' : `<hr>${item(`data-act="delete-class-id" data-id="${c.id}"`, tr('حذف الصف'), '', 'trash', 'danger')}`}`;
  const fopts = fin
    ? `<div class="ttl">${tr('اعرض الطلاب')}</div>
      <button type="button" role="menuitemradio" class="fopt f-all" data-act="filter" data-f="all" aria-checked="${!S.ui.missingOnly}"><span class="lbl">${tr('الكل')}</span></button>
      <button type="button" role="menuitemradio" class="fopt f-missing" data-act="missing-toggle" aria-checked="${!!S.ui.missingOnly}"><span class="lbl">${tr('لم يُرصد فقط')}</span><span class="fc-n num">${ar(finalsRemaining(d, c.names.length))}</span></button>`
    : filterBar(c, d, w);
  const fOn = fin ? !!S.ui.missingOnly : f !== 'all';
  const pill = !fOn ? '' : fin
    ? `<button type="button" class="nd-fpill" data-act="missing-toggle" title="${tr('إلغاء الفلتر')}">${tr('لم يُرصد')} <span class="fc-n num">${ar(finalsRemaining(d, c.names.length))}</span> ${icon('x')}</button>`
    : `<button type="button" class="nd-fpill" data-act="filter" data-f="all" title="${tr('إلغاء الفلتر')}">${fLabel(f)} <span class="fc-n num">${ar(filterCount(c, d, w, f))}</span> ${icon('x')}</button>`;
  return `<div class="ndc-tb" role="toolbar" aria-label="${tr('أدوات الصف')}">
    <div class="nd-mwrap"><button type="button" class="btn nd-qf" data-act="nd-menu" data-m="qf" aria-haspopup="true" aria-expanded="${ndOpen === 'qf'}">${icon('plus')} ${tr('تعبئة سريعة')} <span class="caret" aria-hidden="true">▾</span></button>
      <div class="nd-pop nd-menu nd-qmenu ${ndOpenCls('qf')}" data-ndm="qf" role="menu" aria-label="${tr('تعبئة سريعة')}">${qf}</div></div>
    ${ndTip(tr('تعبّئ الخانات الفارغة فقط — وتقدر تتراجع بعدها'))}
    ${fin ? '' : `<button type="button" class="btn" data-act="random-pick">${icon('shuffle')} ${tr('عشوائي')}</button>`}
    ${live}
    <button type="button" class="btn" data-act="undo-bulk" ${undoOn ? `title="${esc(T`تراجع عن «${S.ui.undo.label}»`)}"` : 'disabled'}>${icon('undo')} ${tr('تراجع')}</button>
    ${ndTip(tr('يرجّع آخر «تعبئة سريعة» أو «الكل حاضر» أو «مسح درجات الأسبوع»'))}
    <div class="nd-mwrap"><button type="button" class="btn" data-act="nd-menu" data-m="more" aria-haspopup="true" aria-expanded="${ndOpen === 'more'}">${icon('more')} ${tr('المزيد')}</button>
      <div class="nd-pop nd-menu nd-mmenu ${ndOpenCls('more')}" data-ndm="more" role="menu" aria-label="${tr('المزيد')}">${more}</div></div>
    <div class="search ndc-search ${fOn ? 'f-on' : ''}">${icon('search')}<input class="input" type="search" data-search placeholder="${tr('ابحث عن طالب')}" value="${esc(S.ui.search)}" aria-label="${tr('ابحث عن طالب')}" autocomplete="off">${pill}<span class="vsep" aria-hidden="true"></span>
      <div class="nd-mwrap"><button type="button" class="nd-fbtn ${fOn ? 'on' : ''}" data-act="nd-menu" data-m="f" aria-haspopup="true" aria-expanded="${ndOpen === 'f'}" aria-label="${tr('فلتر الطلاب')}" title="${tr('فلتر الطلاب')}">${icon('filter')}</button>
        <div id="fbar" class="nd-pop nd-fmenu ${ndOpenCls('f')}" data-ndm="f" role="menu" aria-label="${tr('فلتر الطلاب')}">${fopts}</div></div>
    </div>
  </div>`;
}
function ndKeys(fin = false) {
  const en = lang() === 'en';
  return `<div class="ndc-keys"><span><kbd>Enter</kbd> ${tr('الخانة التالية')}</span><span><kbd>↑</kbd><kbd>↓</kbd> ${tr('بين الطلاب')}</span><span><kbd>${en ? '←' : '→'}</kbd><kbd>${en ? '→' : '←'}</kbd> ${tr('بين الخانات')}</span>${fin ? '' : `<span><kbd>${en ? 'F' : 'ك'}</kbd> ${tr('كامل')}</span><span><kbd>${en ? 'A' : 'غ'}</kbd> ${tr('غياب')}</span>`}<span>${tr('اضغط اسم الطالب لبطاقته')}</span></div>`;
}
const ndTotText = (d, w, i) => { if (isAbsent(d, w, i)) return '—'; const t = weekTotal(d, w, i); return t == null ? '…' : fmt(t); };
function ndGrid(c, d, w, idxs) {
  const max = CONFIG.itemMax * ITEMS;
  const rows = idxs.map((i) => {
    const vals = getItems(d, w, i);
    const abs = isAbsent(d, w, i);
    const star = isStar(d, w, i);
    const t = weekTotal(d, w, i);
    const nm = esc(c.names[i]);
    return `<tr data-stu="${i}" class="nd-row ${studentComplete(d, w, i) ? 'complete' : ''} ${abs ? 'absent' : ''}">
      <td class="idx num">${ar(i + 1)}</td>
      <td class="name"><button type="button" class="stu-name" data-act="open-student" data-idx="${i}">${weekIssues(d, w, i).length ? `<span class="issue-mark" title="${tr('تنبيه هذا الأسبوع')}">!</span>` : ''}${nm}${isTopStar(d, c.names.length, i) ? cupHTML() : ''}</button></td>
      ${CRIT.map((cr, k) => `<td class="nd-c"><input class="score-input" inputmode="decimal" autocomplete="off" data-score="item" data-idx="${i}" data-k="${k}" value="${vals[k] == null ? '' : ar(vals[k])}" placeholder="—" aria-label="${esc(cr.label)} — ${nm}"><span class="cell-err" data-err></span></td>`).join('')}
      <td class="total num ${!abs && t === max ? 'full' : ''}"><span class="tot-v" data-total>${ndTotText(d, w, i)}</span><button type="button" class="btn-full" data-act="full" data-idx="${i}" aria-label="${T`كامل: ${ar(CONFIG.itemMax)} في كل البنود`} — ${nm}">${icon('check')}${tr('كامل')}</button></td>
      <td class="att"><button type="button" class="abs-btn ${abs ? 'on' : ''}" data-act="absent" data-idx="${i}" aria-pressed="${abs}" title="${tr('اضغط للتبديل بين حاضر وغائب')}">${abs ? tr('غائب') : tr('حاضر')}</button></td>
      <td class="st"><button type="button" class="star-btn ${star ? 'on' : ''}" data-act="star" data-idx="${i}" aria-pressed="${star}" aria-label="${tr('نجمة تميّز')} — ${nm}">${icon('star')}</button></td>
    </tr>`;
  }).join('');
  return `<div class="grid-wrap nd-grid-wrap"><table class="grid nd-grid">
    <thead><tr><th class="idx">${tr('م')}</th><th class="name">${tr('الطالب')}</th>${CRIT.map((cr) => `<th>${esc(cr.label)}<small>${T`من ${ar(CONFIG.itemMax)}`}</small></th>`).join('')}<th class="total">${tr('المجموع')}${ndTip(tr('مجموع البنود لهذا الأسبوع. «…» يعني فيه خانة ناقصة'))}<small>${T`من ${ar(max)}`}</small></th><th class="att">${tr('الحضور')}${ndTip(tr('اضغط للتبديل بين حاضر وغائب. أسبوع الغياب لا يُحسب على الطالب'))}</th><th class="st">${tr('تميّز')}${ndTip(tr('نجمة تشجيع تظهر للطلاب في شاشة العرض، ولا تؤثر على الدرجة. 🏆 = الأكثر نجومًا'))}</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}
function ndWeekBody(c, d, w, visible, f, q) {
  const empty = `<p class="hint nd-empty">${f === 'missing' && !q ? tr('🎉 كل الطلاب مكتملون في هذا الأسبوع') : (f !== 'all' && !q ? filterEmpty(f) : tr('لا نتائج'))}</p>`;
  return `<div class="ndc-body">${ndToolbar(c, d, w)}
    <div class="ndc-table"><div id="stu-list" class="stu-scroll">${visible.length ? ndGrid(c, d, w, visible) : empty}</div></div>
    ${ndKeys()}</div>`;
}
function ndFinBody(c, d, idxs) {
  const fh = (t, max) => `<th>${t}<small>${T`من ${ar(max)}`}</small></th>`;
  const rows = idxs.map((i) => {
    const fin = getFin(d, i);
    const t = finalTotal(d, i);
    const nm = esc(c.names[i]);
    return `<tr data-stu="${i}" class="nd-row ${t != null ? 'complete' : ''}"><td class="idx num">${ar(i + 1)}</td><td class="name"><button type="button" class="stu-name" data-act="open-student" data-idx="${i}">${nm}</button></td>
      ${convCells(d, i)}<td class="num muted-v" data-form>${fmt(formative(d, i))}</td>
      ${FINS.map((x, k) => `<td class="nd-c"><input class="score-input" inputmode="decimal" autocomplete="off" data-score="fin" data-idx="${i}" data-k="${k}" value="${fin[k] == null ? '' : ar(fin[k])}" placeholder="—" aria-label="${esc(x.label)} — ${nm}"><span class="cell-err" data-err></span></td>`).join('')}
      <td class="total num ${t != null ? 'full' : ''}" data-total>${fmt(t)}</td></tr>`;
  }).join('');
  const table = idxs.length ? `<div class="grid-wrap nd-grid-wrap"><table class="grid nd-grid nd-fin">
    <thead><tr><th class="idx">${tr('م')}</th><th class="name">${tr('الطالب')}</th>${CONV.map((x) => fh(esc(x.label), x.max)).join('')}${fh(tr('البنائي'), FORMATIVE_MAX)}${FINS.map((x) => fh(esc(x.label), x.max)).join('')}${fh(tr('المجموع'), TOTAL_MAX)}</tr></thead>
    <tbody>${rows}</tbody></table></div>` : `<p class="hint nd-empty">${tr('لا نتائج')}</p>`;
  return `<div class="ndc-body">${ndToolbar(c, d, 'fin')}
    <div class="ndc-table"><div id="stu-list" class="stu-scroll">${table}</div></div>
    ${ndKeys(true)}</div>`;
}
// «الكل حاضر»: يلغي غياب كل الغائبين في هذا الأسبوع (ترجع درجاتهم السابقة إن وُجدت) — مع تراجع
function ndAllPresent(p) {
  const c = cls(p.id); const w = p.tab;
  if (!c || typeof w !== 'number') return;
  const d = dataOf(c.id);
  const who = c.names.map((_, i) => i).filter((i) => isAbsent(d, w, i));
  if (!who.length) { toast(tr('كل الطلاب حاضرون')); return; }
  who.forEach((i) => { setAbsent(d, w, i, false); livePatchItems(c.id, w, i); });
  const after = new Map(who.map((i) => [i, JSON.stringify(getItems(d, w, i))]));
  markDirty(c.id); haptic('success');
  const namesAt = c.names.slice();
  const undo = () => {
    S.ui.undo = null;
    const cc = cls(c.id);
    if (!cc) return;
    const dd = dataOf(cc.id);
    const map = mapStudentsSince(namesAt, cc.names);
    // من عدّل المعلم درجاته بعدها لا نرجّعه غائبًا
    who.forEach((i0) => { const i = map[i0]; if (i == null || isAbsent(dd, w, i) || JSON.stringify(getItems(dd, w, i)) !== after.get(i0)) return; setAbsent(dd, w, i, true); livePatchItems(cc.id, w, i); });
    markDirty(cc.id);
    if (route().name === 'class') { rerenderList(); refreshChip(cc, w); }
    toast(tr('تم التراجع'));
  };
  S.ui.undo = { classId: c.id, week: w, label: tr('الكل حاضر'), fn: undo };
  rerenderList(); refreshChip(c, w);
  toast(T`أُلغي غياب ${students(who.length)}`, { action: { label: tr('تراجع'), fn: () => S.ui.undo && S.ui.undo.fn === undo && undo() } });
}
// «امسح درجات الأسبوع»: يمسح درجات الحاضرين في هذا الأسبوع (الغياب لا يتغير) — بتأكيد ثم تراجع
async function ndClearWeek(p) {
  const c = cls(p.id); const w = p.tab;
  if (!c || typeof w !== 'number') return;
  const d = dataOf(c.id);
  const plan = [];
  c.names.forEach((_, i) => { if (isAbsent(d, w, i)) return; const v = getItems(d, w, i); if (v.some((x) => x != null)) plan.push([i, v]); });
  if (!plan.length) { toast(tr('لا توجد درجات في هذا الأسبوع')); return; }
  const nCells = plan.reduce((a, [, v]) => a + v.filter((x) => x != null).length, 0);
  const ok = await confirmDialog({ title: T`مسح درجات الأسبوع ${ar(w)}؟`, text: T`ستُمسح ${cells(nCells)} لـ ${students(plan.length)}. الغياب لا يتغير، ويمكنك التراجع بعدها.`, ok: tr('امسح'), danger: true });
  if (!ok) return;
  plan.forEach(([i]) => { for (let k = 0; k < ITEMS; k++) setItem(d, w, i, k, null); livePatchItems(c.id, w, i); });
  markDirty(c.id); haptic('light');
  const namesAt = c.names.slice();
  const undo = () => {
    S.ui.undo = null;
    const cc = cls(c.id);
    if (!cc) return;
    const dd = dataOf(cc.id);
    const map = mapStudentsSince(namesAt, cc.names);
    // نرجّع فقط الخانات التي ما زالت فارغة (ما كتبه المعلم بعد المسح يبقى)
    plan.forEach(([i0, v]) => {
      const i = map[i0];
      if (i == null || isAbsent(dd, w, i)) return;
      const cur = getItems(dd, w, i);
      v.forEach((x, k) => { if (cur[k] == null && x != null) setItem(dd, w, i, k, x); });
      livePatchItems(cc.id, w, i);
    });
    markDirty(cc.id);
    if (route().name === 'class') { rerenderList(); refreshChip(cc, w); }
    toast(tr('تم التراجع'));
  };
  S.ui.undo = { classId: c.id, week: w, label: tr('مسح درجات الأسبوع'), fn: undo };
  rerenderList(); refreshChip(c, w);
  toast(T`مُسحت ${cells(nCells)}`, { action: { label: tr('تراجع'), fn: () => S.ui.undo && S.ui.undo.fn === undo && undo() } });
}
// بطاقة الطالب (الكمبيوتر): نافذة زجاجية في الوسط — المجموع، الحضور والنجوم والملاحظات، الفترتان والبنائي
function openStuSheet(c, i, w) {
  if (!c || i >= c.names.length) return;
  const d = dataOf(c.id);
  const sm = studentSummary(d, i);
  const at = attendanceSummary(d, c.names.length)[i];
  const seen = at.present + at.count;
  const att = seen ? Math.round((at.present / seen) * 100) : null;
  // البنود المحوّلة: النهائية إن اكتمل الرصد، وإلا «حتى الآن» من الموجود
  const run = convertedCriteria(d, i, { partial: true });
  const runForm = run.some((v) => v == null) ? null : run.reduce((a, b) => a + b, 0);
  const bar =(label, v, max, part, ok = false) => `<div class="prow"><span>${label}${part && v != null ? ` <small class="muted">${tr('حتى الآن')}</small>` : ''}</span><span class="num">${fmt(v)} / ${ar(max)}</span></div>
    <div class="bar ${ok ? 'ok' : ''}"><span style="width:${v == null ? 0 : Math.max(0, Math.min(100, (v / max) * 100)).toFixed(1)}%"></span></div>`;
  const nm = c.names[i];
  const s = openSheet(`<div class="nds-top"><div class="nds-av" aria-hidden="true">${esc(String(nm).trim().charAt(0))}</div>
      <div class="nds-who"><h2>${esc(nm)}${isTopStar(d, c.names.length, i) ? cupHTML() : ''}</h2><div class="muted">${T`<bdi>${esc(c.label)}</bdi> — رقم ${ar(i + 1)}`}</div></div></div>
    <div class="nds-total ${sm.total != null ? '' : 'pend'}"><span>${tr('المجموع النهائي')}</span>${sm.total != null ? `<b class="num">${fmt(sm.total)} <small>/ ${ar(100)}</small></b>` : `<b class="pend-t">${tr('لم يكتمل بعد')}</b>`}</div>
    <div class="nds-trio"><div><b class="num">${att == null ? '—' : `${ar(att)}%`}</b>${tr('الحضور')}</div><div><b class="num">${ar(starCount(d, i))} <span class="nds-star">${icon('star')}</span></b>${tr('النجوم')}</div><div><b class="num">${ar(getNotes(d, i).length)}</b>${tr('ملاحظات')}</div></div>
    ${CONV.map((x) => bar(x.label, sm.conv[x.k] ?? run[x.k], x.max, sm.conv[x.k] == null)).join('')}
    ${bar(tr('البنائي'), sm.formative ?? runForm, FORMATIVE_MAX, sm.formative == null, true)}
    <div class="nds-acts">
      <button type="button" class="btn" data-act="nd-stu-full" data-idx="${i}">${tr('التفاصيل أسبوع بأسبوع')}</button>
      <button type="button" class="btn" data-act="cert-student" data-id="${c.id}" data-idx="${i}">${tr('شهادة تقدير')}</button>
      <button type="button" class="btn" data-act="share-student" data-id="${c.id}" data-idx="${i}" title="${tr('مشاركة بطاقة الطالب مع ولي الأمر')}">${tr('لولي الأمر')}</button>
    </div>`, { label: tr('بطاقة الطالب') });
  s.sheet.classList.add('nd-stu');
  s.sheet.dataset.week = typeof w === 'number' ? String(w) : '';
  s.sheet.addEventListener('click', (e) => { if (e.target.closest('[data-act]')) setTimeout(() => s.close(), 0); });
}

// الكمبيوتر: عمود جانبي ثابت (يسار) — الأسابيع، أدوات الأسبوع، الإجراءات، الملخص
// الكمبيوتر: اختيار الأسبوع + التاريخ في بطاقة واحدة داخل لوحة الأدوات
function weekDateCard(c, d, p) {
  const n = c.names.length;
  const w = p.tab;
  const weeks = Array.from({ length: ALL_WEEKS }, (_, j) => {
    const x = j + 1;
    const done = n && weekComplete(d, x, n);
    const ex = isExtraWeek(x);
    return T`<button type="button" role="tab" class="chip wk-mini ${done ? 'done' : ''} ${ex ? 'extra' : ''}" aria-selected="${w === x}" data-act="tab" data-tab="${x}" aria-label="الأسبوع ${ar(x)}" ${ex ? `title="${tr('أسبوع إضافي — يدخل في المجموع إذا رُصد')}"` : ''}>${ar(x)}</button>`;
  }).join('');
  const meta = typeof w === 'number' ? getWeekMeta(d, w) : null;
  return T`<div class="side-card wd-card">
    <div class="side-title">الأسبوع والتاريخ</div>
    <div class="wk-mini-grid" role="tablist" aria-label="الأسابيع">${weeks}</div>
    <button type="button" role="tab" class="chip wk-mini fin ${n && !finalsRemaining(d, n) ? 'done' : ''}" aria-selected="${w === 'fin'}" data-act="tab" data-tab="fin">الدرجات النهائية</button>
    ${meta ? T`<div class="row wd-date"><input id="wdate" class="input" data-meta="date" value="${esc(meta.date)}" placeholder="التاريخ: 12/10" aria-label="التاريخ" autocomplete="off"><button type="button" class="btn sm" data-act="today" title="تاريخ اليوم">${icon('calendar')} اليوم</button></div>` : ''}
  </div>`;
}

function deskSide(c, d, inner) {
  if (S.ui.sideHidden) return '';
  const p = route().p || {};
  const act = (a, ic, label, extra = '') => `<button type="button" class="side-act" data-act="${a}" data-id="${c.id}" ${extra}>${icon(ic)}<span>${label}</span></button>`;
  return T`<aside class="cls-side">
    <div class="side-sum" id="side-sum" aria-label="ملخص الصف">${sideSumHTML(c, d)}</div>
    <div class="side-card side-acts">
      ${REMOTE ? act('present', 'monitor', tr('اعرض للطلاب وارصد')) : DESK_WEB ? '' : act('go-live', 'monitor', tr('عرض على الكمبيوتر'))}
      ${act('add-student', 'plus', tr('طالب جديد'))}
      ${act('edit-class', 'users', tr('الطلاب'))}
      ${act('export-xlsx', 'sheet', tr('تصدير Excel'))}
      ${act('go', 'send', tr('نقل طلاب'), 'data-to="transferOut"')}
      ${REMOTE ? '' : act('delete-class-id', 'trash', tr('حذف الصف'), 'data-danger')}
    </div>
    ${inner}

    <div id="aside">${asideHTML(c, d, p)}</div>
  </aside>`;
}

function asideHTML(c, d, p) {
  if (S.ui.selected && S.ui.selected.id === c.id && S.ui.selected.idx < c.names.length) {
    return `<div class="card">${studentCardBody(c, S.ui.selected.idx, { compact: true })}</div>`;
  }
  void d; void p;
  return T`<p class="hint side-hint">${icon('info')} اضغط اسم أي طالب لعرض بطاقته هنا.</p>`;
}
// بطاقة الطالب في آخر لوحة الأدوات: نمرّر اللوحة لتظهر البطاقة فورًا (بدل أن تبقى تحت الحافة)
function revealAside() {
  const a = document.getElementById('aside');
  const side = a && a.closest('.cls-side');
  if (!side) return;
  const top = a.getBoundingClientRect().top - side.getBoundingClientRect().top + side.scrollTop - 8;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  side.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
}
// ملخص الصف: ثلاث خانات صغيرة أعلى اللوحة (ظاهرة دائمًا بلا تمرير)
function sideSumHTML(c, d) {
  const n = c.names.length;
  const totals = c.names.map((_, i) => finalTotal(d, i)).filter((v) => v != null);
  const avg = totals.length ? totals.reduce((a, b) => a + b, 0) / totals.length : null;
  const pr = progress(d, n);
  return T`<div class="sum-tile"><b class="num">${ar(Math.round(pr.ratio * 100))}%</b><small>نسبة الرصد</small></div>
    <div class="sum-tile"><b class="num">${ar(totals.length)}/${ar(n)}</b><small>اكتمل النهائي</small></div>
    <div class="sum-tile"><b class="num">${fmt(avg)}</b><small>المتوسط</small></div>`;
}
function refreshAside() {
  const r = route();
  if (r.name !== 'class' || !WIDE.matches) return;
  const a = document.getElementById('aside');
  const c = cls(r.p.id);
  if (a && c) a.innerHTML = asideHTML(c, dataOf(c.id), r.p);
  const sm = document.getElementById('side-sum');
  if (sm && c) sm.innerHTML = sideSumHTML(c, dataOf(c.id));
}

// ----- فلتر الطلاب: لم يُرصد، ناقص، كامل، الغائبون، المميّزون، عليهم ملاحظات (هذا الأسبوع أو كل الأسابيع) -----
// missing = خانة فارغة (لم يُرصد بعد) · low = أقل من الدرجة الكاملة في بند واحد على الأقل · full = الدرجة الكاملة في البنود الثلاثة (السلوك، التطبيق، المشاركة)
const FILTER_KEYS = ['all', 'missing', 'low', 'full', 'absent', 'star', 'notes'];
const STAT_F = ['low', 'full', 'absent', 'star', 'notes'];
function fLabel(f) { return { all: tr('الكل'), missing: tr('لم يُرصد'), low: tr('ناقص'), full: tr('كامل'), absent: tr('الغائبون'), star: tr('المميّزون'), notes: tr('عليهم ملاحظات') }[f]; }
function setFilter(f) { S.ui.filter = FILTER_KEYS.includes(f) ? f : 'all'; S.ui.missingOnly = S.ui.filter === 'missing'; }
const isLow = (d, x, i) => !isAbsent(d, x, i) && getItems(d, x, i).some((v) => v !== null && v < CONFIG.itemMax);
const isFull = (d, x, i) => getItems(d, x, i).every((v) => v === CONFIG.itemMax);
// عدد مرات انطباق الفلتر على الطالب (٠ = لا ينطبق)
function stuStat(d, w, i, f, sc = S.ui.fscope) {
  if (f === 'missing') return studentComplete(d, w, i) ? 0 : 1;
  const weeks = sc === 'all' ? Array.from({ length: ALL_WEEKS }, (_, j) => j + 1) : [w];
  if (f === 'low') return weeks.filter((x) => isLow(d, x, i)).length;
  if (f === 'full') return weeks.filter((x) => isFull(d, x, i)).length;
  if (f === 'absent') return weeks.filter((x) => isAbsent(d, x, i)).length;
  if (f === 'star') return weeks.filter((x) => isStar(d, x, i)).length;
  if (f === 'notes') return getNotes(d, i).filter((nt) => sc === 'all' || nt.w === w).length;
  return 1;
}
const F_ICON = { all: 'users', missing: 'edit', low: 'warn', full: 'checkCircle', absent: 'xCircle', star: 'star', notes: 'note' };
function filterCount(c, d, w, k) {
  return k === 'missing' ? weekRemaining(d, w, c.names.length) : k === 'all' ? c.names.length : c.names.reduce((s, _, i) => s + (stuStat(d, w, i, k) ? 1 : 0), 0);
}
// الجوال: شريط صغير يظهر فقط حين يكون فلتر مفعّلًا (الاختيار من نافذة «فلتر»)
function filterStrip(c, d, w) {
  const f = S.ui.filter || 'all';
  if (f === 'all') return '';
  const sc = f !== 'missing' && S.ui.fscope === 'all' ? tr('كل الأسابيع') : T`الأسبوع ${ar(w)}`;
  return `<div class="fstrip f-${f}">
    <button type="button" class="fstrip-main" data-act="filter-sheet">${icon(F_ICON[f])}<b>${fLabel(f)}</b><span class="num fc-n">${ar(filterCount(c, d, w, f))}</span><small>${sc}</small></button>
    ${STAT_F.includes(f) ? `<button type="button" class="icon-btn" data-act="filter-share" aria-label="${tr('مشاركة القائمة')}">${icon('send')}</button>` : ''}
    <button type="button" class="icon-btn" data-act="filter" data-f="all" aria-label="${tr('إلغاء الفلتر')}">${icon('x')}</button>
  </div>`;
}
function openFilterSheet(c, w) {
  const d = dataOf(c.id);
  const s = openSheet('<div data-fs></div>', { label: tr('فلتر الطلاب') });
  const paint = () => {
    const f = S.ui.filter || 'all';
    const sc = S.ui.fscope === 'all' ? 'all' : 'week';
    if (ND_M) { s.sheet.classList.add('ndm-sheet'); s.sheet.querySelector('[data-fs]').innerHTML = ndmFilterHTML(c, d, w, f, sc); return; }
    s.sheet.querySelector('[data-fs]').innerHTML = T`<h2>عرض الطلاب</h2>
      <div class="seg fscope" role="group" aria-label="النطاق"><button type="button" data-fsc="week" aria-pressed="${sc === 'week'}">الأسبوع ${ar(w)}</button><button type="button" data-fsc="all" aria-pressed="${sc === 'all'}">كل الأسابيع</button></div>
      <div class="list fs-list">${FILTER_KEYS.map((k) => `<button type="button" class="list-item fs-opt f-${k}" data-fk="${k}" aria-pressed="${f === k}">
        <span class="fs-ic">${icon(F_ICON[k])}</span><span class="grow"><strong>${fLabel(k)}</strong></span>
        <span class="num fc-n">${ar(filterCount(c, d, w, k))}</span>${f === k ? icon('check', 'fs-on') : ''}</button>`).join('')}</div>`;
  };
  paint();
  s.sheet.addEventListener('click', (e) => {
    const sc = e.target.closest('[data-fsc]');
    if (sc) { S.ui.fscope = sc.dataset.fsc === 'all' ? 'all' : 'week'; paint(); rerenderList(); return; }
    const so = e.target.closest('[data-fsort]'); // ترتيب القائمة (تصميم الجوال الجديد)
    if (so) { S.ui.msort = so.dataset.fsort; paint(); rerenderList(); return; }
    const o = e.target.closest('[data-fk]');
    if (!o) return;
    setFilter(o.dataset.fk);
    s.close();
    rerenderList();
  });
}
function filterBar(c, d, w) {
  if (!WIDE.matches) return filterStrip(c, d, w);
  const f = S.ui.filter || 'all';
  const n = c.names.length;
  const cnt = (k) => (k === 'missing' ? weekRemaining(d, w, n) : c.names.reduce((s, _, i) => s + (stuStat(d, w, i, k) ? 1 : 0), 0));
  const chips = FILTER_KEYS.map((k) => {
    const act = k === 'missing' ? 'data-act="missing-toggle"' : `data-act="filter" data-f="${k}"`;
    return `<button type="button" class="fchip f-${k}" ${act} aria-pressed="${f === k}">${k === 'star' ? icon('star') : ''}${fLabel(k)}${k === 'all' ? '' : ` <span class="fc-n num">${ar(cnt(k))}</span>`}</button>`;
  }).join('');
  const sc = S.ui.fscope === 'all' ? 'all' : 'week';
  const extra = STAT_F.includes(f) ? T`<div class="fres">
      <div class="seg fscope" role="group" aria-label="النطاق"><button type="button" data-act="fscope" data-s="week" aria-pressed="${sc === 'week'}">الأسبوع ${ar(w)}</button><button type="button" data-act="fscope" data-s="all" aria-pressed="${sc === 'all'}">كل الأسابيع</button></div>
      <button type="button" class="btn sm" data-act="filter-share">${icon('send')} مشاركة القائمة</button>
    </div>` : '';
  if (ND) {
    // قائمة الفلتر في مربع البحث: كل خيار مع عدده، والمختار بالأصفر
    const sub = { missing: tr('فيه خانة فارغة — لم تُرصد درجته بعد'), low: tr('أقل من الدرجة الكاملة في بند واحد على الأقل'), full: tr('الدرجة الكاملة في كل البنود') };
    const opts = FILTER_KEYS.map((k) => {
      const act = k === 'missing' ? 'data-act="missing-toggle"' : `data-act="filter" data-f="${k}"`;
      return `<button type="button" role="menuitemradio" class="fopt f-${k}" ${act} aria-checked="${f === k}">${k === 'star' ? icon('star') : ''}<span class="lbl">${fLabel(k)}${sub[k] ? `<small>${sub[k]}</small>` : ''}</span>${k === 'all' ? '' : `<span class="fc-n num">${ar(cnt(k))}</span>`}</button>`;
    }).join('');
    const ndExtra = STAT_F.includes(f) ? `<div class="fres"><div class="seg fscope" role="group" aria-label="${tr('النطاق')}"><button type="button" data-act="fscope" data-keep data-s="week" aria-pressed="${sc === 'week'}">${T`الأسبوع ${ar(w)}`}</button><button type="button" data-act="fscope" data-keep data-s="all" aria-pressed="${sc === 'all'}">${tr('كل الأسابيع')}</button></div>
      <button type="button" class="fopt" data-act="filter-share">${icon('send')}<span class="lbl">${tr('مشاركة القائمة')}</span></button></div>` : '';
    return `<div class="ttl">${tr('اعرض الطلاب')}</div>${opts}${ndExtra}`;
  }
  if (!S.ui.sideHidden) return `<div class="side-title">${tr('فلتر الطلاب')}</div><div class="fgrid" role="group" aria-label="${tr('فلتر الطلاب')}">${chips}</div>${extra}`;
  return `<div class="fchips wrap" role="group" aria-label="${tr('فلتر الطلاب')}">${chips}</div>${extra}`;
}
function filterEmpty(f) {
  return { missing: tr('🎉 كل الطلاب مكتملون في هذا الأسبوع'), low: tr('🎉 كل الطلاب أخذوا الدرجة الكاملة'), full: tr('لا يوجد طالب بالدرجة الكاملة بعد'), absent: tr('لا يوجد طلاب غائبون'), star: tr('لا يوجد طلاب مميّزون'), notes: tr('لا توجد ملاحظات') }[f] || tr('لا نتائج');
}
// البحث برقم الطالب يقبل الأرقام العربية والهندية (٣ = 3)
const numIs = (i, q) => String(i + 1) === normalizeDigits(q).trim();
// الطالب الذي يُرصد له الآن (المؤشر داخل صفه أو نافذة الدرجة مفتوحة له) — لا يُخفى حتى يخرج المعلم منه
function editingRow() {
  const a = document.activeElement;
  const row = a && a.matches && a.matches('input[data-score]') && a.closest('#stu-list [data-stu]');
  if (row) return +row.dataset.stu;
  return S.ui.pickIdx != null ? S.ui.pickIdx : null;
}
// بعد أي تعديل: تحديث الأعداد، وإخفاء من لم يعد ينطبق عليه الفلتر (إلا الصف الذي يُكتب فيه الآن).
// leaving=true (خرج المعلم من الصف): يُخفى أيضًا من اكتمل في فلتر «لم يُرصد».
function syncFilter({ leaving = false } = {}) {
  const r = route();
  if (r.name !== 'class') return;
  const c = cls(r.p.id);
  if (!c) return;
  const d = dataOf(c.id);
  // الدرجات النهائية: «لم يُرصد فقط» يُخفي من اكتملت درجاته النهائية بعد الخروج من صفه
  if (r.p.tab === 'fin') {
    if (!leaving || !S.ui.missingOnly) return;
    const keep = editingRow();
    main().querySelectorAll('#stu-list [data-stu]').forEach((el) => {
      const i = +el.dataset.stu;
      if (i !== keep && finDone(d, i)) el.remove();
    });
    return;
  }
  if (typeof r.p.tab !== 'number') return;
  const bar = document.getElementById('fbar');
  if (bar) {
    // نحدّث الأعداد في مكانها فقط: إعادة بناء الأزرار بين الضغط والترك (حين يخرج المؤشر من خانة) تُضيع الضغطة
    const tmp = document.createElement('div');
    tmp.innerHTML = filterBar(c, d, r.p.tab);
    const now = [...bar.querySelectorAll('.fc-n')]; const next = [...tmp.querySelectorAll('.fc-n')];
    if (now.length === next.length && bar.querySelectorAll('button').length === tmp.querySelectorAll('button').length) now.forEach((el, k) => { if (el.textContent !== next[k].textContent) el.textContent = next[k].textContent; });
    else bar.innerHTML = tmp.innerHTML;
  }
  // التصميم الجديد: عدد الفلتر المفعّل في الشارة داخل مربع البحث
  const pillN = document.querySelector('.nd-fpill .fc-n');
  if (pillN && (S.ui.filter || 'all') !== 'all') { const v = ar(filterCount(c, d, r.p.tab, S.ui.filter)); if (pillN.textContent !== v) pillN.textContent = v; }
  const f = S.ui.filter;
  if (!STAT_F.includes(f) && !(leaving && f === 'missing')) return;
  const keep = editingRow();
  main().querySelectorAll('#stu-list [data-stu]').forEach((el) => {
    const i = +el.dataset.stu;
    if (i === keep) return;
    if (f === 'missing' ? studentComplete(d, r.p.tab, i) : !stuStat(d, r.p.tab, i, f)) el.remove();
  });
}
const finDone = (d, i) => getFin(d, i).every((v) => v != null);
// ضغطة فأرة/لمس جارية: أي إخفاء لصفوف القائمة يُؤجَّل حتى تكتمل النقرة — لو اختفى صف بين الضغط والترك
// تتحرك الصفوف تحت المؤشر وتضيع النقرة (زر «غياب»/«كامل»/⭐ في صف آخر)
let pressing = false;
let pressTimer = null;
const afterPress = [];
function whenIdle(fn) {
  if (!pressing) { setTimeout(fn, 0); return; }
  afterPress.push(fn);
}
function flushPress() {
  pressing = false;
  clearTimeout(pressTimer); pressTimer = null;
  afterPress.splice(0).forEach((fn) => setTimeout(fn, 0));
}
document.addEventListener('pointerdown', () => { pressing = true; clearTimeout(pressTimer); pressTimer = null; }, true);
// بعد الترك ننتظر حدث click (يأتي بعد pointerup مباشرة) ثم نعيد التقييم؛ ومهلة احتياطية إن لم تأتِ نقرة (سحب/ترك خارج العنصر)
document.addEventListener('pointerup', () => { if (pressing) { clearTimeout(pressTimer); pressTimer = setTimeout(flushPress, 350); } }, true);
document.addEventListener('pointercancel', () => { if (pressing) { clearTimeout(pressTimer); pressTimer = setTimeout(flushPress, 0); } }, true);
document.addEventListener('click', () => { if (pressing) { clearTimeout(pressTimer); pressTimer = setTimeout(flushPress, 0); } }, true);
// خرج المؤشر من صف طالب (Tab/Enter لصف آخر أو ضغط خارجه): الآن نعيد تقييم الفلتر
document.addEventListener('focusout', (e) => {
  const row = e.target && e.target.matches && e.target.matches('input[data-score]') && e.target.closest('#stu-list [data-stu]');
  if (!row || (e.relatedTarget && e.relatedTarget.matches && e.relatedTarget.matches('input[data-score]') && row.contains(e.relatedTarget))) return;
  if ((S.ui.filter || 'all') === 'all') return;
  whenIdle(() => { if (editingRow() !== +row.dataset.stu) syncFilter({ leaving: true }); });
});
async function shareFilter(c, w) {
  const d = dataOf(c.id);
  const f = S.ui.filter;
  if (!STAT_F.includes(f)) return;
  const sc = S.ui.fscope === 'all' ? 'all' : 'week';
  const meta = getWeekMeta(d, w);
  const title = { low: tr('الطلاب الذين لم يأخذوا الدرجة الكاملة'), full: tr('الطلاب الذين أخذوا الدرجة الكاملة'), absent: tr('الغائبون'), star: tr('المميّزون'), notes: tr('الطلاب الذين عليهم ملاحظات') }[f] || fLabel(f);
  const when = sc === 'all' ? tr('كل الأسابيع') : T`الأسبوع ${ar(w)}` + (meta.date ? ` (${meta.date})` : '');
  const idx = c.names.map((_, i) => i).filter((i) => stuStat(d, w, i, f, sc) > 0);
  const lines = idx.map((i, k) => {
    const n = stuStat(d, w, i, f, sc);
    let s = `${ar(k + 1)}. ${c.names[i]}`;
    if (sc === 'all' && f === 'absent') s += ' — ' + (n === 1 ? tr('غاب أسبوعًا واحدًا') : T`غاب ${ar(n)} أسبوع`);
    if (sc === 'all' && f === 'star') s += ' — ' + starsN(n);
    if (sc === 'all' && f === 'low') s += ' — ' + (n === 1 ? tr('ناقص في أسبوع واحد') : T`ناقص في ${ar(n)} أسبوع`);
    if (sc === 'all' && f === 'full') s += ' — ' + (n === 1 ? tr('كامل في أسبوع واحد') : T`كامل في ${ar(n)} أسبوع`);
    if (f === 'notes') s += getNotes(d, i).filter((nt) => sc === 'all' || nt.w === w).map((nt) => `\n   - ${nt.issue ? '❗ ' : ''}${nt.text}`).join('');
    return s;
  });
  const head = [`${title} — ${c.label}`, when, S.settings.subject ? T`المادة: ${subjectLabel(S.settings.subject)}` : ''].filter(Boolean).join('\n');
  const text = `${head}\n\n${lines.length ? lines.join('\n') : filterEmpty(f)}\n\n${T`العدد: ${ar(idx.length)} من ${ar(c.names.length)}`}`;
  const res = await platform.shareText(text, title);
  if (res === 'copied') toast(tr('نُسخت القائمة — الصقها في واتساب'));
  else if (res === 'failed') toast(tr('تعذّرت المشاركة'), { err: true });
}

// ----- تبويب الأسبوع -----
function weekTab(c, d, w) {
  const n = c.names.length;
  const meta = getWeekMeta(d, w);
  const q = S.ui.search.trim();
  const qk = q ? nameKey(q) : '';
  const idxs = c.names.map((_, i) => i).filter((i) => !qk || nameKey(c.names[i]).includes(qk) || numIs(i, q));
  const f = S.ui.filter || 'all';
  const visible = idxs.filter((i) => f === 'all' || stuStat(d, w, i, f) > 0);
  const useGrid = WIDE.matches;
  if (!useGrid) {
    if (ND_M) return ndmWeek(c, d, w, visible, f, q); // تصميم الجوال الجديد: جدول مضغوط
    // الجوال: شريط إجراءات صغير + صف مختصر لكل طالب
    const metaLine = meta.date || meta.lesson
      ? `<button type="button" class="meta-line" data-act="week-tools">${icon('calendar')} ${esc([meta.date, meta.lesson].filter(Boolean).join(' · '))}</button>`
      : T`<button type="button" class="meta-line muted" data-act="week-tools">${icon('calendar')} أضف التاريخ وعنوان الدرس</button>`;
    const rows = visible.map((i) => stuRow(c, d, w, i)).join('');
    return T`<div class="stack">
      <div class="action-row">
        <button type="button" class="btn success" data-act="fill" data-k="all">${icon('check')} الكل ${ar(CONFIG.itemMax)}</button>
        <button type="button" class="btn ${f !== 'all' ? 'primary' : ''}" data-act="filter-sheet" aria-pressed="${f !== 'all'}">${icon('filter')} فلتر</button>
        <button type="button" class="btn" data-act="week-tools">${icon('edit')} خيارات</button>
        <button type="button" class="btn" data-act="random-pick">${icon('shuffle')} عشوائي</button>
      </div>
      ${S.ui.undo && S.ui.undo.classId === c.id && S.ui.undo.week === w ? T`<button type="button" class="btn danger-ghost block" data-act="undo-bulk">${icon('undo')} تراجع عن «${S.ui.undo.label}»</button>` : ''}
      ${metaLine}
      <span id="week-status" hidden>${weekStatusHTML(d, w, n)}</span>
      <div id="fbar" class="fbar">${filterStrip(c, d, w)}</div>
      ${n > 12 ? T`<div class="search">${icon('search')}<input class="input" type="search" data-search placeholder="ابحث باسم الطالب أو رقمه" value="${esc(q)}" aria-label="بحث"></div>` : ''}
      <div id="stu-list" class="slist">${rows || `<p class="hint" style="text-align:center;padding:24px">${f !== 'all' && !q ? filterEmpty(f) : tr('لا نتائج')}</p>`}</div>
      <p class="hint" style="text-align:center">${icon('info')} اضغط أي مربع لاختيار الدرجة، أو «كامل» لوضع ${ar(CONFIG.itemMax)} في كل البنود.</p>
    </div>`;
  }

  if (ND) return ndWeekBody(c, d, w, visible, f, q);
  const list = weekGrid(c, d, w, visible);
  const side = T`
    ${weekDateCard(c, d, route().p || { tab: w })}
    ${S.ui.sideHidden ? '' : `<div id="fbar" class="side-card fbar fbar-side">${filterBar(c, d, w)}</div>`}
    <div class="side-card">
      <button type="button" class="btn sm block primary" data-act="random-pick">${icon('shuffle')} اختيار عشوائي</button>
      <p class="hint" style="margin:6px 0 0">طالب عشوائي يجاوب، ثم تعطيه درجة المشاركة</p>
    </div>
    <div class="side-card">
      <div class="side-title">تعبئة سريعة <span class="hint">الخانات الفارغة فقط</span></div>
      <div class="fill-tools">
        <button type="button" class="btn sm success all" data-act="fill" data-k="all">${icon('check')} الكل ${ar(CONFIG.itemMax)}</button>
        ${CRIT.map((cr, k) => `<button type="button" class="btn sm" data-act="fill" data-k="${k}">${esc(cr.short)} ${ar(CONFIG.itemMax)}</button>`).join('')}
      </div>
      ${S.ui.undo && S.ui.undo.classId === c.id && S.ui.undo.week === w ? T`<button type="button" class="btn sm danger-ghost block" style="margin-top:8px" data-act="undo-bulk">${icon('undo')} تراجع عن «${S.ui.undo.label}»</button>` : ''}
    </div>`;
  return T`<div class="cls-desk ${S.ui.sideHidden ? 'side-off' : ''}">
    <div class="cls-main">
      <div id="stu-list" class="stu-scroll">${list || `<p class="hint" style="text-align:center;padding:24px">${f === 'missing' && !q ? tr('🎉 كل الطلاب مكتملون في هذا الأسبوع') : (f !== 'all' && !q ? filterEmpty(f) : tr('لا نتائج'))}</p>`}</div>
    </div>
    ${deskSide(c, d, side)}
  </div>`;
}

function weekStatusHTML(d, w, n) {
  const rem = weekRemaining(d, w, n);
  if (isExtraWeek(w) && w > countedWeeks(d)) return T`<span class="status-pill extra">أسبوع إضافي — يدخل في المجموع إذا رُصد</span>`;
  return rem ? T`<span class="status-pill">${icon('warn')} باقي ${ar(rem)} من ${ar(n)} طالب</span>` : T`<span class="status-pill ok">${icon('checkCircle')} اكتمل هذا الأسبوع</span>`;
}

function totalBadge(t, max) {
  const full = t != null && t === max;
  return `<span class="stu-total num ${full ? 'full' : ''}" data-total>${t == null ? '—' : fmt(t)} <span class="of">/ ${ar(max)}</span></span>`;
}

// ----- صف الطالب المختصر (الجوال) -----
function stuRow(c, d, w, i) {
  if (ND_M) return ndmRow(c, d, w, i);
  const absent = isAbsent(d, w, i);
  const done = studentComplete(d, w, i);
  const t = weekTotal(d, w, i);
  const notes = getNotes(d, i).length;
  const issues = weekIssues(d, w, i).length;
  const star = isStar(d, w, i);
  return T`<div class="srow ${done ? 'complete' : ''} ${absent ? 'absent' : ''}" data-stu="${i}">
    <span class="srow-num num">${ar(i + 1)}</span>
    <button type="button" class="srow-name" data-act="open-student" data-idx="${i}">${issues ? T`<span class="issue-mark" title="تنبيه هذا الأسبوع" aria-label="تنبيه">!</span>` : ''}${esc(c.names[i])}${star ? T`<span class="name-star" title="نجمة تميّز">${icon('star')}</span>` : ''}${isTopStar(d, c.names.length, i) ? cupHTML() : ''}</button>
    <span class="srow-total num ${t === CONFIG.itemMax * ITEMS ? 'full' : ''} ${absent ? 'abs' : ''}" data-total>${absent ? '—' : t == null ? '' : fmt(t)}</span>
    <div class="boxes" data-inputs>${absent ? absentPill() : rowBoxes(w, i, getItems(d, w, i), c.names[i])}</div>
    <span class="srow-act" data-rowact>${absent ? T`<span class="srow-done abs" aria-label="غائب">${icon('xCircle')}</span>` : rowAct(done, i)}</span>
    <span class="row-flags">
      <button type="button" class="flag abs-btn ${absent ? 'on' : ''}" data-act="absent" data-idx="${i}" aria-pressed="${absent}">${absent ? T`${icon('undo')} تسجيل حضور` : T`${icon('x')} غياب`}</button>
      <button type="button" class="flag star-btn ${star ? 'on' : ''}" data-act="star" data-idx="${i}" aria-pressed="${star}" aria-label="نجمة تميّز هذا الأسبوع">${icon('star')} نجمة</button>
      <button type="button" class="flag note-btn" data-act="quick-note" data-idx="${i}" aria-label="ملاحظة أو تنبيه">${icon('note')} ملاحظة${notes ? T`<span class="note-dot" title="ملاحظات">${ar(notes)}</span>` : ''}</button>
    </span>
  </div>`;
}
function absentPill() {
  if (ND_M) return `<span class="absent-pill">${mIcon('userX')} ${esc(tr('غائب'))}</span>`;
  return T`<span class="absent-pill">غائب — لا يُحسب عليه الأسبوع</span>`;
}
function rowAct(done, i) {
  return done ? T`<span class="srow-done" aria-label="مكتمل">${icon('checkCircle')}</span>`
    : T`<button type="button" class="btn-full" data-act="full" data-idx="${i}" aria-label="كامل: ${ar(CONFIG.itemMax)} في كل البنود">كامل</button>`;
}
function rowBoxes(w, i, vals, name) {
  if (S.settings.inputMode === 'fields') {
    return CRIT.map((cr, k) => `<label class="box field"><small>${esc(cr.short)}</small><input class="score-input" inputmode="decimal" enterkeyhint="next" autocomplete="off" data-score="item" data-idx="${i}" data-k="${k}" value="${vals[k] == null ? '' : ar(vals[k])}" placeholder="" aria-label="${esc(cr.label)} — ${esc(name)}"><span class="cell-err" data-err></span></label>`).join('');
  }
  return CRIT.map((cr, k) => `<button type="button" class="box ${vals[k] == null ? '' : 'filled'}" data-act="box" data-idx="${i}" data-k="${k}" aria-label="${esc(cr.label)}: ${vals[k] == null ? tr('فارغ') : ar(vals[k])}">${ND_M ? '' : `<small>${esc(cr.short)}</small>`}<b class="num">${vals[k] == null ? '' : ar(vals[k])}</b></button>`).join('');
}

// نافذة اختيار الدرجة: سلايدر ٠–٥ بالأنصاص. السحب ثم الترك = حفظ والانتقال للبند التالي
function openPicker(c, w, i, k0) {
  const d = dataOf(c.id);
  let k = k0;
  const max = CONFIG.itemMax;
  S.ui.pickIdx = i; // لا يُخفى صفه بالفلتر ما دامت النافذة مفتوحة
  const s = openSheet('<div data-picker></div>', { label: tr('اختيار الدرجة'), onClose: () => { S.ui.pickIdx = null; syncFilter(); } });
  const ints = Array.from({ length: max + 1 }, (_, j) => max - j);          // ٥ ٤ ٣ ٢ ١ ٠
  const halves = Array.from({ length: max }, (_, j) => max - j - 0.5);      // ٤٫٥ … ٠٫٥
  const btn = (v, cur, cls) => `<button type="button" class="pv ${cls} ${cur === v ? 'on' : ''}" data-pv="${v}" aria-pressed="${cur === v}">${ar(v)}</button>`;
  const paint = () => {
    const vals = getItems(dataOf(c.id), w, i);
    const cur = vals[k];
    s.sheet.querySelector('[data-picker]').innerHTML = T`
      <div class="picker-head"><span class="srow-num num">${ar(i + 1)}</span><b>${esc(c.names[i])}</b></div>
      <div class="seg picker-tabs" role="tablist" style="--n:${CRIT.length}">${CRIT.map((cr, j) => `<button type="button" data-pk="${j}" aria-pressed="${j === k}">${esc(cr.short)} <span class="num">${vals[j] == null ? '—' : ar(vals[j])}</span></button>`).join('')}</div>
      <div class="pv-title"><b>${esc(CRIT[k].label)}</b><span class="hint">اضغط الدرجة — تُحفظ وتنتقل للبند التالي</span></div>
      <div class="pv-ints" role="group" aria-label="${esc(CRIT[k].label)}">${ints.map((v) => btn(v, cur, 'int')).join('')}</div>
      <div class="pv-halves" role="group" aria-label="أنصاف">${halves.map((v) => btn(v, cur, 'half')).join('')}</div>
      <div class="actions picker-actions">
        <button type="button" class="btn" data-pv="clear" ${cur == null ? 'disabled' : ''}>مسح</button>
        <button type="button" class="btn primary" data-pv="close">تم</button>
      </div>`;

    const f = s.sheet.querySelector('.pv.on') || s.sheet.querySelector('.pv.int');
    if (f) f.focus({ preventScroll: true });
  };
  const commit = (val) => {
    const { wasDone, nowDone } = changeItem(c, w, i, k, val);
    haptic('light');
    refreshStudent(c, w, i, { rerenderInputs: true });
    if (!wasDone && nowDone) { s.close(); advanceFrom(c, w, i); hideIfMissingOnly(i); return; }
    if (val != null) {
      const vals = getItems(dataOf(c.id), w, i);
      const next = [...Array(ITEMS).keys()].map((j) => (k + 1 + j) % ITEMS).find((j) => vals[j] == null);
      if (next != null) k = next;
    }
    paint();
  };
  paint();
  s.sheet.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-pk]');
    if (tab) { k = +tab.dataset.pk; paint(); return; }
    const b = e.target.closest('[data-pv]');
    if (!b) return;
    const v = b.dataset.pv;
    if (v === 'close') return s.close();
    if (v === 'clear') return commit(null);
    commit(+v);
  });
}

function stuCard(c, d, w, i) {
  const vals = getItems(d, w, i);
  const done = studentComplete(d, w, i);
  return T`<article class="card stu ${done ? 'complete' : ''}" data-stu="${i}">
    <div class="stu-head">
      <span class="stu-num num">${ar(i + 1)}</span>
      <button type="button" class="stu-name" data-act="open-student" data-idx="${i}">${esc(c.names[i])}</button>
      ${totalBadge(weekTotal(d, w, i), CONFIG.itemMax * ITEMS)}
      <button type="button" class="btn-full" data-act="full" data-idx="${i}" aria-label="كامل: ${ar(CONFIG.itemMax)} في كل البنود">${icon('check')} كامل</button>
    </div>
    <div data-inputs>${S.settings.inputMode === 'fields' ? fieldsRow(w, i, vals) : chipsRows(w, i, vals)}</div>
  </article>`;
}

function chipsRows(w, i, vals) {
  return `<div class="items">${CRIT.map((cr, k) => {
    const v = vals[k];
    const other = v != null && !CONFIG.chipValues.includes(v);
    return T`<div class="item-row"><span class="item-label">${esc(cr.label)}</span><div class="score-chips" role="group" aria-label="${esc(cr.label)}">
      ${CONFIG.chipValues.map((x) => `<button type="button" class="sc" data-act="chip" data-idx="${i}" data-k="${k}" data-v="${x}" aria-pressed="${v === x}">${ar(x)}</button>`).join('')}
      <button type="button" class="sc other" data-act="other" data-idx="${i}" data-k="${k}" aria-pressed="${other}" aria-label="رقم آخر" title="رقم آخر">${other ? ar(v) : tr('أخرى')}</button>
    </div></div>`;
  }).join('')}</div>`;
}

function fieldsRow(w, i, vals) {
  return `<div class="fields-row">${CRIT.map((cr, k) => `<div class="score-field"><label for="f-${i}-${k}">${esc(cr.short)}</label>
    <input id="f-${i}-${k}" class="score-input" inputmode="decimal" enterkeyhint="next" autocomplete="off" data-score="item" data-idx="${i}" data-k="${k}" value="${vals[k] == null ? '' : ar(vals[k])}" placeholder="—">
    <span class="err-msg" data-err></span></div>`).join('')}</div>`;
}

function weekGrid(c, d, w, idxs) {
  const rows = idxs.map((i) => {
    const vals = getItems(d, w, i);
    const t = weekTotal(d, w, i);
    return T`<tr data-stu="${i}" class="${studentComplete(d, w, i) ? 'complete' : ''}">
      <td class="num">${ar(i + 1)}</td>
      <td class="name"><button type="button" class="stu-name" data-act="open-student" data-idx="${i}">${esc(c.names[i])}${isStar(d, w, i) ? T`<span class="name-star" title="نجمة تميّز">${icon('star')}</span>` : ''}${isTopStar(d, c.names.length, i) ? cupHTML() : ''}</button></td>
      ${CRIT.map((cr, k) => `<td><input class="score-input" inputmode="decimal" autocomplete="off" data-score="item" data-idx="${i}" data-k="${k}" value="${vals[k] == null ? '' : ar(vals[k])}" placeholder="—" aria-label="${esc(cr.label)} — ${esc(c.names[i])}"><span class="cell-err" data-err></span></td>`).join('')}
      <td class="total num" data-total>${t == null || isAbsent(d, w, i) ? '—' : fmt(t)}</td>
      <td><button type="button" class="btn-full" data-act="full" data-idx="${i}">${icon('check')} كامل</button></td>
      <td><button type="button" class="abs-btn ${isAbsent(d, w, i) ? 'on' : ''}" data-act="absent" data-idx="${i}" aria-pressed="${isAbsent(d, w, i)}">${isAbsent(d, w, i) ? tr('غائب ✓') : tr('غياب')}</button></td>
      <td><button type="button" class="star-btn ${isStar(d, w, i) ? 'on' : ''}" data-act="star" data-idx="${i}" aria-pressed="${isStar(d, w, i)}" aria-label="نجمة تميّز">${icon('star')}</button>${weekIssues(d, w, i).length ? tr('<span class="issue-mark" title="مشكلة هذا الأسبوع">!</span>') : ''}</td>
    </tr>`;
  }).join('');
  return T`<div class="grid-wrap"><table class="grid">
    <thead><tr><th>م</th><th class="name">اسم الطالب</th>${CRIT.map((cr) => `<th>${esc(cr.label)}<br><small>/ ${ar(CONFIG.itemMax)}</small></th>`).join('')}<th>المجموع<br><small>/ ${ar(CONFIG.itemMax * ITEMS)}</small></th><th></th><th>الحضور</th><th>تميّز</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

// ----- تبويب الدرجات النهائية -----
function finTab(c, d) {
  const n = c.names.length;
  const q = S.ui.search.trim();
  const qk = q ? nameKey(q) : '';
  const idxs = c.names.map((_, i) => i).filter((i) => !qk || nameKey(c.names[i]).includes(qk) || numIs(i, q))
    .filter((i) => !S.ui.missingOnly || getFin(d, i).some((v) => v == null));
  const rem = finalsRemaining(d, n);
  const intro = T`<div class="alert info">${icon('info')}<div class="grow"><strong>الدرجات النهائية</strong><p style="margin:0">أدخل ${FINS.map((f) => T`${f.label} (من ${ar(f.max)})`).join(tr('، '))}. يُحسب المجموع من ${ar(100)} عند اكتمال كل الأسابيع والدرجات.</p></div></div>`;
  const status = T`<div class="status-line"><span id="week-status">${rem ? T`<span class="status-pill">${icon('warn')} باقي ${ar(rem)} من ${ar(n)} طالب</span>` : T`<span class="status-pill ok">${icon('checkCircle')} اكتملت الدرجات النهائية</span>`}</span>
    <label class="toggle-line">لم يُرصد فقط <input type="checkbox" class="switch" data-act="missing" ${S.ui.missingOnly ? 'checked' : ''}></label></div>`;
  const search = T`<div class="search">${icon('search')}<input class="input" type="search" data-search placeholder="ابحث باسم الطالب أو رقمه" value="${esc(q)}" aria-label="بحث"></div>`;
  let list;
  if (ND && WIDE.matches) return ndFinBody(c, d, idxs);
  if (WIDE.matches) {
    list = T`<div class="grid-wrap"><table class="grid"><thead><tr><th>م</th><th class="name">اسم الطالب</th>${CONV.map((x) => `<th>${esc(x.label)}<br><small>/ ${ar(x.max)}</small></th>`).join('')}<th>البنائي<br><small>/ ${ar(FORMATIVE_MAX)}</small></th>
      ${FINS.map((f) => `<th>${esc(f.label)}<br><small>/ ${ar(f.max)}</small></th>`).join('')}<th>المجموع<br><small>/ 100</small></th></tr></thead><tbody>
      ${idxs.map((i) => { const fin = getFin(d, i); return `<tr data-stu="${i}"><td class="num">${ar(i + 1)}</td><td class="name"><button type="button" class="stu-name" data-act="open-student" data-idx="${i}">${esc(c.names[i])}</button></td>
        ${convCells(d, i, 'num')}<td class="num" data-form>${fmt(formative(d, i))}</td>
        ${FINS.map((f, k) => `<td><input class="score-input" inputmode="decimal" autocomplete="off" data-score="fin" data-idx="${i}" data-k="${k}" value="${fin[k] == null ? '' : ar(fin[k])}" placeholder="—" aria-label="${esc(f.label)} — ${esc(c.names[i])}"><span class="cell-err" data-err></span></td>`).join('')}
        <td class="total num" data-total>${fmt(finalTotal(d, i))}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  } else {
    if (ND_M) return ndmFin(c, d, idxs); // تصميم الجوال الجديد
    const rows = idxs.map((i) => finRow(c, d, i)).join('');
    return T`<div class="stack">
      <div class="action-row">
        <button type="button" class="btn ${S.ui.missingOnly ? 'primary' : ''}" data-act="missing-toggle" aria-pressed="${S.ui.missingOnly}">لم يُرصد فقط</button>
      </div>
      <span id="week-status" hidden></span>
      <p class="hint">${FINS.map((f) => T`${esc(f.label)} من ${ar(f.max)}`).join(' · ')}. المجموع من ${ar(100)} يظهر عند اكتمال كل شيء.</p>
      ${n > 12 ? search : ''}
      <div id="stu-list" class="slist">${rows || tr('<p class="hint" style="text-align:center;padding:24px">لا نتائج</p>')}</div>
    </div>`;
  }
  void intro; void status;
  const side = T`${weekDateCard(c, d, route().p || { tab: 'fin' })}
    <div class="side-card"><button type="button" class="btn sm block ${S.ui.missingOnly ? 'primary' : ''}" data-act="missing-toggle" aria-pressed="${S.ui.missingOnly}">لم يُرصد فقط</button></div>
    <div class="side-card">
      <div class="side-title">تعبئة سريعة <span class="hint">الخانات الفارغة فقط</span></div>
      <div class="fill-tools">
        <button type="button" class="btn sm success all" data-act="fill-fin" data-k="all">${icon('check')} الكل كامل</button>
        ${FINS.map((f, k) => `<button type="button" class="btn sm" data-act="fill-fin" data-k="${k}">${esc(f.short || f.label)} ${ar(f.max)}</button>`).join('')}
      </div>
      <p class="hint" style="margin:8px 0 0">${tr('ثم عدّل درجة من لا يستحق الكامل.')}</p>
      ${S.ui.undo && S.ui.undo.classId === c.id && S.ui.undo.week === 'fin' ? T`<button type="button" class="btn sm danger-ghost block" style="margin-top:8px" data-act="undo-bulk">${icon('undo')} تراجع عن «${S.ui.undo.label}»</button>` : ''}
    </div>
    <div class="side-card"><div class="side-title">الدرجات النهائية</div><p class="hint" style="margin:0">${FINS.map((f) => T`${esc(f.label)} من ${ar(f.max)}`).join(tr('، '))}. المجموع من ${ar(100)} يظهر عند اكتمال كل الأسابيع والدرجات.</p></div>`;
  return T`<div class="cls-desk ${S.ui.sideHidden ? 'side-off' : ''}">
    <div class="cls-main">
      <div id="stu-list" class="stu-scroll">${list || tr('<p class="hint" style="text-align:center;padding:24px">لا نتائج</p>')}</div>
    </div>
    ${deskSide(c, d, side)}
  </div>`;
}

function finRow(c, d, i) {
  const fin = getFin(d, i);
  const t = finalTotal(d, i);
  const boxes = S.settings.inputMode === 'fields'
    ? FINS.map((f, k) => `<label class="box field"><small>${esc(f.short || f.label)} /${ar(f.max)}</small><input class="score-input" inputmode="decimal" enterkeyhint="next" autocomplete="off" data-score="fin" data-idx="${i}" data-k="${k}" value="${fin[k] == null ? '' : ar(fin[k])}" placeholder="" aria-label="${esc(f.label)} — ${esc(c.names[i])}"><span class="cell-err" data-err></span></label>`).join('')
    : FINS.map((f, k) => `<button type="button" class="box ${fin[k] == null ? '' : 'filled'}" data-act="fin-box" data-idx="${i}" data-k="${k}" aria-label="${esc(f.label)}: ${fin[k] == null ? tr('فارغ') : ar(fin[k])}"><small>${esc(f.short || f.label)} /${ar(f.max)}</small><b class="num">${fin[k] == null ? '' : ar(fin[k])}</b></button>`).join('');
  return T`<div class="srow fin ${t != null ? 'complete' : ''}" data-stu="${i}">
    <span class="srow-num num">${ar(i + 1)}</span>
    <button type="button" class="srow-name" data-act="open-student" data-idx="${i}">${esc(c.names[i])}<small class="muted">البنائي <span data-form>${fmt(formative(d, i))}</span> / ${ar(FORMATIVE_MAX)}</small></button>
    <div class="boxes" data-inputs>${boxes}</div>
    <span class="srow-total num ${t != null ? 'full' : ''}" data-total>${t == null ? '' : fmt(t)}</span>
    <span class="srow-act"></span>
  </div>`;
}

function finCard(c, d, i) {
  const fin = getFin(d, i);
  const t = finalTotal(d, i);
  return T`<article class="card stu ${t != null ? 'complete' : ''}" data-stu="${i}">
    <div class="stu-head"><span class="stu-num num">${ar(i + 1)}</span>
      <button type="button" class="stu-name" data-act="open-student" data-idx="${i}">${esc(c.names[i])}</button>
      <span class="stu-total num ${t != null ? 'full' : ''}" data-total>${fmt(t)} <span class="of">/ ${ar(100)}</span></span></div>
    <div class="fields-row" style="grid-template-columns:repeat(3,1fr)">${FINS.map((f, k) => `<div class="score-field"><label for="fin-${i}-${k}">${esc(f.label)} <span style="white-space:nowrap">/ ${ar(f.max)}</span></label>
      <input id="fin-${i}-${k}" class="score-input" inputmode="decimal" enterkeyhint="next" autocomplete="off" data-score="fin" data-idx="${i}" data-k="${k}" value="${fin[k] == null ? '' : ar(fin[k])}" placeholder="—"><span class="err-msg" data-err></span></div>`).join('')}</div>
    <div class="fin-sum">${(() => { const cv = convertedCriteria(d, i); return CONV.map((x) => `<div class="mini-stat"><small>${esc(x.label)} / ${ar(x.max)}</small><b class="num" data-conv="${x.k}">${fmt(cv[x.k])}</b></div>`).join(''); })()}
      <div class="mini-stat"><small>التقويم البنائي</small><b class="num" data-form>${fmt(formative(d, i))}</b></div></div>
  </article>`;
}

// ----- تحديث جزء من الشاشة بعد تغيير الدرجات (بدون إعادة رسم كاملة) -----
function refreshStudent(c, w, i, { rerenderInputs = false } = {}) {
  const d = dataOf(c.id);
  const n = c.names.length;
  const el = main().querySelector(`[data-stu="${i}"]`);
  if (el && el.classList.contains('srow')) {
    // صف الجوال المختصر
    const isFin = w === 'fin';
    const t = isFin ? finalTotal(d, i) : weekTotal(d, w, i);
    const done = isFin ? t != null : studentComplete(d, w, i);
    const absent = !isFin && isAbsent(d, w, i);
    const tot = el.querySelector('[data-total]');
    tot.textContent = absent ? '—' : t == null ? '' : fmt(t); // الغائب: «—» لا «٠»
    tot.classList.toggle('full', isFin ? t != null : t === CONFIG.itemMax * ITEMS);
    tot.classList.toggle('abs', absent);
    el.classList.toggle('complete', done);
    el.classList.toggle('absent', absent);
    if (!isFin) el.querySelector('[data-rowact]').innerHTML = absent ? '' : rowAct(done, i);
    if (isFin) { const f = el.querySelector('[data-form]'); if (f) f.textContent = fmt(formative(d, i)); }
    if (rerenderInputs || S.settings.inputMode !== 'fields') {
      if (isFin) { const tmp = document.createElement('div'); tmp.innerHTML = finRow(cls(c.id), d, i); el.querySelector('[data-inputs]').innerHTML = tmp.querySelector('[data-inputs]').innerHTML; }
      else el.querySelector('[data-inputs]').innerHTML = absent ? absentPill() : rowBoxes(w, i, getItems(d, w, i), c.names[i]);
    }
  } else if (el) {
    if (w === 'fin') {
      const t = finalTotal(d, i);
      const tot = el.querySelector('[data-total]');
      if (tot) tot.innerHTML = el.tagName === 'TR' ? fmt(t) : `${fmt(t)} <span class="of">/ ${ar(100)}</span>`;
      if (tot) tot.classList.toggle('full', t != null);
      el.classList.toggle('complete', t != null);
    } else {
      const t = weekTotal(d, w, i);
      const tot = el.querySelector('[data-total]');
      if (tot) {
        if (el.classList.contains('nd-row')) tot.textContent = ndTotText(d, w, i);
        else if (el.tagName === 'TR') tot.textContent = t == null || isAbsent(d, w, i) ? '—' : fmt(t);
        else tot.outerHTML = totalBadge(t, CONFIG.itemMax * ITEMS);
      }
      el.classList.toggle('complete', studentComplete(d, w, i));
      if (el.classList.contains('nd-row')) {
        const abs = isAbsent(d, w, i);
        el.classList.toggle('absent', abs);
        const td = el.querySelector('td.total'); if (td) td.classList.toggle('full', !abs && t === CONFIG.itemMax * ITEMS);
      }
      if (rerenderInputs) {
        const vals = getItems(d, w, i);
        if (el.tagName === 'TR') {
          el.querySelectorAll('input[data-score]').forEach((inp) => { const v = vals[+inp.dataset.k]; inp.value = v == null ? '' : ar(v); inp.classList.remove('bad'); });
        } else {
          const box = el.querySelector('[data-inputs]');
          if (box) box.innerHTML = S.settings.inputMode === 'fields' ? fieldsRow(w, i, vals) : chipsRows(w, i, vals);
        }
      }
    }
  }
  // زر الحضور: درجة غير صفرية تلغي الغياب تلقائيًا — نحدّث الزر ليطابق
  const ab = el && w !== 'fin' && el.querySelector('[data-act="absent"]');
  if (ab) {
    const on = isAbsent(d, w, i);
    if (ab.getAttribute('aria-pressed') !== String(on)) {
      ab.classList.toggle('on', on);
      ab.setAttribute('aria-pressed', String(on));
      ab.innerHTML = el.classList.contains('nd-row') ? (on ? tr('غائب') : tr('حاضر')) : el.tagName === 'TR' ? (on ? tr('غائب ✓') : tr('غياب')) : (on ? T`${icon('undo')} تسجيل حضور` : T`${icon('x')} غياب`);
    }
  }
  const st = document.getElementById('week-status');
  if (st) st.innerHTML = w === 'fin'
    ? (finalsRemaining(d, n) ? T`<span class="status-pill">${icon('warn')} باقي ${ar(finalsRemaining(d, n))} من ${ar(n)} طالب</span>` : T`<span class="status-pill ok">${icon('checkCircle')} اكتملت الدرجات النهائية</span>`)
    : weekStatusHTML(d, w, n);
  const sub = document.getElementById('week-sub');
  if (sub) sub.textContent = w === 'fin'
    ? (finalsRemaining(d, n) ? T`باقي ${ar(finalsRemaining(d, n))}` : tr('مكتملة ✓'))
    : (weekComplete(d, w, n) ? tr('مكتمل ✓') : T`باقي ${ar(weekRemaining(d, w, n))} من ${ar(n)}`);
  refreshChip(c, w);
  if (S.ui.selected && S.ui.selected.idx === i) refreshAside(); else if (!S.ui.selected) refreshAside();
  paintNdHead();
}

// علامة ✓ على شريحة الأسبوع
function refreshChip(c, w) {
  const d = dataOf(c.id); const n = c.names.length;
  // التصميم الجديد: زر الأسبوع في الرأس (أخضر مكتمل / برتقالي ناقص) — الرقم يبقى كما هو
  const nw = main().querySelector(`.nd-wk[data-tab="${w}"]`);
  if (nw) {
    const st = w === 'fin' ? (n && !finalsRemaining(d, n) ? 'done' : '') : ndWeekState(c, d, w);
    nw.classList.toggle('done', st === 'done'); nw.classList.toggle('part', st === 'part');
    return;
  }
  const chip = main().querySelector(`.chip[data-tab="${w}"]`);
  if (!chip) return;
  const done = w === 'fin' ? !finalsRemaining(d, n) : weekComplete(d, w, n);
  if (done !== chip.classList.contains('done')) {
    chip.classList.toggle('done', done);
    chip.innerHTML = (done ? icon('check') : '') + (w === 'fin' ? tr('الدرجات النهائية') : T`أسبوع ${ar(w)}`);
  }
}

function scrollToStu(el) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// بعد إكمال الطالب: انتقل للطالب غير المكتمل التالي
function advanceFrom(c, w, i) {
  if (!S.settings.autoAdvance) return;
  const d = dataOf(c.id);
  const cards = [...main().querySelectorAll('#stu-list [data-stu]')].map((e) => +e.dataset.stu);
  const pos = cards.indexOf(i);
  const next = cards.slice(pos + 1).find((j) => !studentComplete(d, w, j));
  if (next == null) return;
  const el = main().querySelector(`[data-stu="${next}"]`);
  if (el) setTimeout(() => scrollToStu(el), 220);
}

function hideIfMissingOnly(i, isDone = (el) => el.classList.contains('complete')) {
  if (!S.ui.missingOnly) return;
  const el = main().querySelector(`#stu-list [data-stu="${i}"]`);
  // ما دام المعلم يكتب في هذا الصف لا نخفيه (يُخفى عند الخروج منه — focusout)، ولا أثناء ضغطة فأرة جارية
  if (el) setTimeout(() => whenIdle(() => { if (el.isConnected && isDone(el) && editingRow() !== i) el.remove(); }), 700);
}
// إعادة رسم صف طالب واحد بعد تراجع/غياب — وإن كان مخفيًا بالفلتر نعيد رسم القائمة ليظهر
function repaintRow(c, w, i) {
  const d = dataOf(c.id);
  const row = main().querySelector(`#stu-list [data-stu="${i}"]`) || main().querySelector(`[data-stu="${i}"]`);
  if (!row) { if ((S.ui.filter || 'all') !== 'all' || S.ui.missingOnly) rerenderList(); refreshStudent(c, w, i); return; }
  if (row.classList.contains('srow')) row.outerHTML = stuRow(c, d, w, i);
  else refreshStudent(c, w, i, { rerenderInputs: true });
  refreshStudent(c, w, i);
}

// تغيير درجة بند واحد
function changeItem(c, w, i, k, v) {
  const d = dataOf(c.id);
  const wasDone = studentComplete(d, w, i);
  setItem(d, w, i, k, v);
  markDirty(c.id);
  livePatchItems(c.id, w, i);
  return { wasDone, nowDone: studentComplete(d, w, i) };
}

// =====================================================================
// الشاشة ٣ — بطاقة الطالب
// =====================================================================
function studentCardBody(c, i, { compact: small = false, week = null } = {}) {
  const d = dataOf(c.id);
  const compact = small || window.innerWidth < 480; // بدون عمود التاريخ على الشاشات الضيقة
  const sm = studentSummary(d, i);
  const total = sm.total;
  const rows = [];
  // الأسابيع المحسوبة (١٠ على الأقل، وأكثر إن رُصد بعد العاشر) — أسبوع الغياب لا يُحسب على الطالب
  for (let w = 1; w <= sm.cw; w++) {
    const it = getItems(d, w, i);
    const meta = getWeekMeta(d, w);
    const abs = isAbsent(d, w, i);
    rows.push(`<tr class="${abs ? 'abs-row' : ''}${w > WEEKS ? ' extra-row' : ''}"><td class="start"><b>${ar(w)}</b></td>${compact ? '' : `<td class="muted">${esc(meta.date) || '—'}</td>`}${abs ? T`<td colspan="${ITEMS}" class="abs-cell">غائب</td>` : it.map((v) => `<td class="num">${fmt(v)}</td>`).join('')}<td class="num"><b>${abs ? '—' : fmt(sm.weeks[w - 1])}</b></td></tr>`);
  }
  for (let w = sm.cw + 1; w <= ALL_WEEKS; w++) {
    const it = getItems(d, w, i);
    const abs = isAbsent(d, w, i);
    if (!abs && it.every((v) => v == null)) continue;
    const meta = getWeekMeta(d, w);
    rows.push(`<tr class="extra-row ${abs ? 'abs-row' : ''}"><td class="start"><b>${ar(w)}</b><small class="muted"> ${tr('إضافي')}</small></td>${compact ? '' : `<td class="muted">${esc(meta.date) || '—'}</td>`}${abs ? T`<td colspan="${ITEMS}" class="abs-cell">غائب</td>` : it.map((v) => `<td class="num">${fmt(v)}</td>`).join('')}<td class="num"><b>${fmt(weekTotal(d, w, i))}</b></td></tr>`);
  }
  return T`<div class="stack">
    <div><p class="big-name" ${small ? 'style="font-size:21px"' : ''}>${esc(c.names[i])}</p>
      <div class="meta">${esc(c.label)} — رقم ${ar(i + 1)}${S.settings.subject ? tr('، ') + esc(subjectLabel(S.settings.subject)) : ''}</div></div>
    <div class="banner ${total != null ? 'ok' : ''}"><span>المجموع النهائي</span>${total != null ? `<b class="num">${fmt(total)} <small>/ ${ar(100)}</small></b>` : tr('<strong>لم يكتمل بعد</strong>')}</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th class="start">الأسبوع</th>${compact ? '' : tr('<th>التاريخ</th>')}${CRIT.map((cr) => `<th>${esc(cr.short)}</th>`).join('')}<th>المجموع</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
    <div class="card flat"><h3 style="margin-bottom:8px">الدرجات النهائية</h3><div class="kv">
      ${CONV.map((x) => `<div>${esc(x.label)}</div><div class="num">${fmt(sm.conv[x.k])} / ${ar(x.max)}</div>`).join('')}
      <div>التقويم البنائي</div><div class="num">${fmt(sm.formative)} / ${ar(FORMATIVE_MAX)}</div>
      ${FINS.map((f, k) => `<div>${esc(f.label)}</div><div class="num">${fmt(sm.fin[k])} / ${ar(f.max)}</div>`).join('')}
    </div></div>
    <div class="card flat"><div class="kv"><div>أسابيع الغياب</div><div class="num">${ar(absenceCount(d, i))}</div><div>نجوم التميّز</div><div class="num">${starCount(d, i) ? '⭐ ' + ar(starCount(d, i)) : ar(0)}${isTopStar(d, c.names.length, i) ? ' ' + cupHTML() + ' ' + tr('الأكثر نجومًا') : ''}</div></div></div>
    <div class="card flat stack" data-notes>
      <h3>${icon('edit')} ملاحظات المعلم</h3>
      ${getNotes(d, i).length ? `<ul class="notes">${getNotes(d, i).slice().reverse().map((nt) => T`<li class="${nt.issue ? 'issue' : ''}"><div class="grow"><small class="muted num">${nt.issue ? tr('تنبيه · ') : ''}${nt.w ? T`الأسبوع ${ar(nt.w)} — ` : ''}${ar(new Date(nt.t).toLocaleDateString('en-GB'))}</small><p>${esc(nt.text)}</p></div><button type="button" class="icon-btn" data-act="note-del" data-id="${c.id}" data-idx="${i}" data-t="${esc(nt.t)}" aria-label="حذف الملاحظة">${icon('trash')}</button></li>`).join('')}</ul>` : tr('<p class="hint">لا توجد ملاحظات. الملاحظات تبقى عندك فقط ولا تظهر في بطاقة المشاركة.</p>')}
      <textarea class="textarea" style="min-height:80px" data-note-input="${i}" maxlength="500" placeholder="اكتب ملاحظة عن الطالب (سلوك، مستوى، تواصل مع ولي الأمر…)"></textarea>
      ${week ? T`<label class="toggle-line issue-toggle"><input type="checkbox" class="switch" data-note-issue="${i}" data-week="${week}"> تنبيه: مشكلة في الأسبوع ${ar(week)} (تظهر علامة عند اسمه)</label>` : ''}
      <button type="button" class="btn soft" data-act="note-add" data-id="${c.id}" data-idx="${i}">${icon('plus')} إضافة ملاحظة</button>
    </div>
    <button type="button" class="btn primary block" data-act="share-student" data-id="${c.id}" data-idx="${i}">${icon('share')} مشاركة البطاقة</button>
    <button type="button" class="btn block" data-act="print-student" data-id="${c.id}" data-idx="${i}">${icon('sheet')} طباعة تقرير الطالب (PDF)</button>
    <button type="button" class="btn block" data-act="cert-student" data-id="${c.id}" data-idx="${i}">🏆 شهادة تقدير (طباعة)</button>
    ${REMOTE ? '' : T`<button type="button" class="btn danger-ghost block" data-act="del-student" data-id="${c.id}" data-idx="${i}">${icon('trash')} حذف الطالب (خرج من المدرسة)</button>`}
    ${small ? T`<button type="button" class="btn ghost block" data-act="close-aside">إغلاق البطاقة</button>` : ''}
  </div>`;
}

function StudentScreen(p) {
  const c = cls(p.id);
  if (!c || p.idx >= c.names.length) return Home();
  const n = c.names.length;
  const nav = T`<button type="button" class="icon-btn" data-act="stu-nav" data-dir="-1" ${p.idx === 0 ? 'disabled' : ''} aria-label="الطالب السابق">${icon('prev')}</button>
    <button type="button" class="icon-btn" data-act="stu-nav" data-dir="1" ${p.idx === n - 1 ? 'disabled' : ''} aria-label="الطالب التالي">${icon('next')}</button>`;
  return `${appbar({ title: tr('بطاقة الطالب'), sub: T`${ar(p.idx + 1)} من ${ar(n)}`, actions: nav })}
    <div class="wrap">${studentCardBody(c, p.idx, { week: p.week || null })}</div>`;
}

// =====================================================================
// الشاشة ٤ — إضافة/تعديل صف (مسودة)
// =====================================================================
function Editor(p) {
  if (!p.draft) {
    const c = p.id ? cls(p.id) : null;
    p.draft = { label: c ? c.label : '', rows: c ? c.names.map((name, i) => ({ name, from: i })) : [] };
    p.dirty = false;
  }
  const dr = p.draft;
  const c = p.id ? cls(p.id) : null;
  const d = c ? dataOf(c.id) : null;
  const n = dr.rows.length;
  const rows = dr.rows.map((r, j) => {
    const has = d && r.from != null && studentHasGrades(d, r.from);
    return T`<div class="name-row" data-row="${j}"><span class="stu-num num">${ar(j + 1)}</span>
      <input class="input grow" data-name-row="${j}" value="${esc(r.name)}" aria-label="اسم الطالب ${ar(j + 1)}">
      ${has ? tr('<span class="tag">له درجات</span>') : ''}
      <button type="button" class="icon-btn" data-act="del-row" data-row="${j}" aria-label="حذف الطالب">${icon('x')}</button></div>`;
  }).join('');
  return T`${appbar({ title: p.id ? tr('تعديل الصف') : tr('أضف صفك'), actions: `<button type="button" class="btn primary sm" data-act="save-class">${p.id ? tr('حفظ') : tr('إنشاء')}</button>` })}
  <div class="wrap stack">
    ${p.id || p.manual ? '' : T`<button type="button" class="card school-pick" data-act="go" data-to="school">${icon('users')}<span class="grow"><strong>اختر من صفوف المدرسة</strong><small>الصف ← الشعب، وتنضاف بأسماء طلابها جاهزة</small></span>${icon('fwd')}</button>
    <div class="section-title">أو أنشئ صفًا بنفسك</div>`}
    <div class="card"><div class="field"><label for="cls-label">اسم الصف</label><input id="cls-label" class="input" data-draft-label value="${esc(dr.label)}" placeholder="مثل: العاشر / 3" autocomplete="off"></div></div>
    <div class="card stack">
      <h3>الطلاب</h3>
      <div class="row wrap-row">
        <button type="button" class="btn primary" data-act="import-file">${icon('upload')} استيراد من ملف</button>
        <button type="button" class="btn" data-act="add-one">${icon('plus')} طالب جديد</button>
      </div>
      ${p.showPaste ? T`<div class="field"><label for="paste">الصق الأسماء (اسم في كل سطر)</label>
        <textarea id="paste" class="textarea" data-paste placeholder="الصق هنا قائمة الأسماء…"></textarea></div>
        <button type="button" class="btn" data-act="add-names">${icon('plus')} إضافة الأسماء</button>`
      : T`<button type="button" class="link-btn" data-act="show-paste">${icon('paste')} لصق قائمة أسماء</button>`}
      <p class="hint">يقبل الاستيراد: Excel (xlsx)، PDF (حتى الممسوح ضوئيًا)، صورة للكشف، CSV، نص. الحد الأقصى ${ar(MAX_STUDENTS)} طالبًا.</p>
      ${p.id ? '' : T`<button type="button" class="link-btn" data-act="import-classes">${icon('sheet')} عندك ملف فيه أكثر من صف؟ أنشئها كلها مرة وحدة</button>`}
      ${p.id ? T`<button type="button" class="btn soft wrap-txt" data-act="go" data-to="transferIn" data-id="${p.id}">${icon('inbox')} استقبال طلاب منقولين من معلم آخر</button>` : ''}
    </div>
    <div class="row" style="justify-content:space-between;margin-top:20px">
      <div class="section-title" style="margin:0">قائمة الطلاب <span class="count-badge num">${ar(n)} / ${ar(MAX_STUDENTS)}</span></div>
      ${n > 1 ? T`<button type="button" class="btn sm" data-act="sort-az">${icon('sort')} ترتيب أبجدي</button>` : ''}
    </div>
    <div class="list" id="name-list">${rows || tr('<p class="hint" style="padding:16px;text-align:center">لا يوجد طلاب بعد.</p>')}</div>
    ${p.id ? T`<div class="section-title">منطقة الخطر</div><button type="button" class="btn danger-ghost block" data-act="delete-class">${icon('trash')} حذف الصف</button>` : ''}
  </div>`;
}

function addNamesToDraft(p, raw) {
  const existing = p.draft.rows.map((r) => r.name);
  const res = cleanNames(raw, existing, MAX_STUDENTS);
  res.names.forEach((name) => p.draft.rows.push({ name, from: null }));
  if (res.names.length) p.dirty = true;
  const parts = [T`أُضيف ${namesWord(res.names.length)}`];
  if (res.dup) parts.push(T`${ar(res.dup)} مكرر`);
  if (res.overLimit) parts.push(T`${ar(res.overLimit)} فوق الحد (${ar(MAX_STUDENTS)})`);
  toast(res.names.length || res.dup || res.overLimit ? parts.join(' · ') : tr('لم نجد أسماء صالحة'), { err: !res.names.length && !res.dup });
  return res;
}

// ===== طالب جديد من خارج المدرسة / طالب خرج من المدرسة =====
function openAddStudent(c) {
  if (!c) return;
  if (c.names.length >= MAX_STUDENTS) { toast(T`الحد الأقصى ${ar(MAX_STUDENTS)} طالبًا`, { err: true }); return; }
  const sh = openSheet(T`<h2>${icon('plus')} طالب جديد في ${esc(c.label)}</h2>
    <form class="stack" data-ns autocomplete="off">
      <div class="field"><label for="ns-name">اسم الطالب</label><input id="ns-name" class="input" maxlength="120" required></div>
      <p class="hint">ينضاف في مكانه حسب الترتيب الأبجدي، ودرجاته تبدأ من الأسبوع الحالي.</p>
      <p class="field-error" role="alert" hidden></p>
      <div class="actions"><button type="button" class="btn" data-x>إلغاء</button><button type="submit" class="btn primary">إضافة الطالب</button></div>
    </form>`, { label: tr('طالب جديد') });
  const f = sh.sheet.querySelector('[data-ns]');
  const inp = f.querySelector('#ns-name');
  setTimeout(() => inp.focus(), 60);
  sh.sheet.querySelector('[data-x]').addEventListener('click', () => sh.close());
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = inp.value.replace(/\s+/g, ' ').trim();
    const err = f.querySelector('.field-error');
    if (!name) { err.textContent = tr('اكتب اسم الطالب'); err.hidden = false; return; }
    if (c.names.some((x) => nameKey(x) === nameKey(name)) && !f.dataset.dupOk) { err.textContent = tr('هذا الاسم موجود في الصف. اضغط «إضافة الطالب» مرة ثانية إن كان طالبًا آخر.'); err.hidden = false; f.dataset.dupOk = '1'; return; }
    // مكانه حسب الترتيب الأبجدي (والدرجات تنتقل مع أصحابها)؛ المساوي في الاسم قبله
    const pos = c.names.filter((x) => arCompare(x, name) <= 0).length;
    c.names.push(name);
    const moved = sortClass(c);
    await saveClassesNow();
    if (moved) await store.saveGrades(c.id, S.grades[c.id]);
    liveResync(c.id);
    sh.close();
    S.ui.search = '';
    render();
    toast(T`أُضيف «${name}» برقم ${ar(pos + 1)} ✓`, { action: { label: tr('تراجع'), fn: async () => {
      const k = c.names[pos] === name ? pos : c.names.lastIndexOf(name);
      if (k < 0 || studentHasGrades(dataOf(c.id), k)) return;
      const keep = c.names.map((_, j) => j).filter((j) => j !== k);
      c.names = keep.map((j) => c.names[j]);
      S.grades[c.id] = remapData(dataOf(c.id), keep);
      await saveClassesNow(); await store.saveGrades(c.id, S.grades[c.id]); liveResync(c.id); render();
    } } });
  });
}
async function deleteStudent(c, i) {
  if (!c || !(i >= 0 && i < c.names.length)) return;
  const name = c.names[i];
  const ok = await confirmDialog({ title: T`حذف «${name}» نهائيًا؟`, text: tr('يُحذف من الصف مع كل درجاته وغيابه وملاحظاته (طالب خرج من المدرسة). إن كان منتقلًا لمعلم آخر في المدرسة فاستعمل «نقل طلاب» حتى تنتقل درجاته معه.'), ok: tr('حذف الطالب'), danger: true });
  if (!ok) return;
  const before = { names: c.names.slice(), data: JSON.parse(JSON.stringify(dataOf(c.id))) };
  const keep = c.names.map((_, k) => k).filter((k) => k !== i);
  c.names = keep.map((k) => before.names[k]);
  S.grades[c.id] = remapData(before.data, keep);
  S.ui.selected = null;
  await saveClassesNow();
  await store.saveGrades(c.id, S.grades[c.id]);
  liveResync(c.id);
  if (route().name === 'student') back(); else render();
  toast(T`حُذف «${name}»`, { ms: 8000, action: { label: tr('تراجع'), fn: async () => {
    c.names = before.names; S.grades[c.id] = before.data;
    await saveClassesNow(); await store.saveGrades(c.id, S.grades[c.id]); liveResync(c.id); render();
  } } });
}

async function saveEditor(p) {
  const label = (p.draft.label || '').trim();
  if (!label) { toast(tr('اكتب اسم الصف أولًا'), { err: true }); document.getElementById('cls-label')?.focus(); return; }
  const rows = p.draft.rows.map((r) => ({ ...r, name: r.name.replace(/\s+/g, ' ').trim() })).filter((r) => r.name);
  if (rows.length > MAX_STUDENTS) { toast(T`الحد الأقصى ${ar(MAX_STUDENTS)} طالبًا`, { err: true }); return; }
  if (p.id) {
    const c = cls(p.id);
    c.label = label;
    rows.sort((a, b) => arCompare(a.name, b.name));
    c.names = rows.map((r) => r.name);
    S.grades[c.id] = remapData(dataOf(c.id), rows.map((r) => r.from));
    await saveClassesNow();
    await store.saveGrades(c.id, S.grades[c.id]);
    liveResync(c.id);
    toast(tr('حُفظ الصف ✓'));
    p.dirty = false; p.confirmedLeave = true;
    back();
  } else {
    const c = { id: uid(), label, names: rows.map((r) => r.name).sort(arCompare) };
    S.classes.push(c);
    S.grades[c.id] = emptyClassData();
    await saveClassesNow();
    await store.saveGrades(c.id, S.grades[c.id]);
    toast(tr('أُنشئ الصف ✓'));
    p.dirty = false; p.confirmedLeave = true;
    S.stack.pop();
    S.stack.push({ name: 'class', p: { id: c.id } });
    history.replaceState({ depth: S.stack.length }, '');
    render({ scrollTop: true });
  }
}

async function deleteClass(id, { skipConfirm = false } = {}) {
  const c = cls(id);
  if (!c) return;
  const ok = skipConfirm || await confirmDialog({ title: T`حذف «${c.label}»؟`, text: T`سيُحذف ${students(c.names.length)} وكل درجاتهم من هذا الجهاز.`, ok: tr('حذف الصف'), danger: true });
  if (!ok) return;
  const pos = S.classes.indexOf(c);
  const data = dataOf(id);
  const sched = Array.isArray(S.settings.schedule) ? S.settings.schedule.slice() : [];
  const relK = secKey(c);
  // نسخة التحرير تُبنى من بيانات الصف على هذا الجهاز (الأحدث: تشمل ما وصل من الخادم وما رُصد هنا) — لا من
  // نسخة الشعبة المحفوظة التي قد تكون أقدم فتُرجع درجات الشعبة للوراء. شعبة يملكها غيري: لا تحرير.
  const sh0 = relK && S.share[relK];
  const mineSec = !sh0 || !sh0.owner || !sh0.owner.u || sh0.owner.u === meU();
  const relDoc = relK && C.share && mineSec ? { ...(sh0 || {}), label: c.label, names: c.names.slice(), data: JSON.parse(JSON.stringify(dataOf(id))), owner: (sh0 && sh0.owner) || { u: meU(), name: meName() } } : null;
  S.classes.splice(pos, 1);
  delete S.grades[id];
  await saveClassesNow();
  await store.deleteGrades(id);
  if (relDoc && C.role !== 'head' && !shareOwn().get(relK)) { S.share[relK] = relDoc; releaseSection(relK); }
  if (sched.some((x) => x && x.classId === id)) { S.settings.schedule = sched.filter((x) => !x || x.classId !== id); await saveSettingsNow(); syncReminders().catch(() => {}); }
  S.stack = [{ name: 'home', p: {} }];
  history.replaceState({ depth: 1 }, '');
  render({ scrollTop: true });
  toast(T`حُذف «${c.label}»`, {
    ms: CONFIG.undoDeleteMs,
    action: { label: tr('تراجع'), fn: async () => {
      S.classes.splice(Math.min(pos, S.classes.length), 0, c);
      S.grades[id] = data;
      await saveClassesNow();
      await store.saveGrades(id, data);
      if (sched.length !== (S.settings.schedule || []).length) { S.settings.schedule = sched; await saveSettingsNow(); syncReminders().catch(() => {}); }
      render();
      toast(tr('أُعيد الصف ✓'));
    } },
  });
}

// معاينة الأسماء المستوردة من ملف قبل الإضافة
const IMPORT_ACCEPT = '.xlsx,.xls,.csv,.txt,.pdf,.jpg,.jpeg,.png,application/pdf,text/csv,text/plain,image/*,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// يختار ملفًا ويقرأ الأسماء منه (مع تقدّم القراءة الضوئية). يرجع null عند الإلغاء أو الخطأ.
async function pickAndReadNames() {
  const file = await platform.pickFile(IMPORT_ACCEPT);
  if (!file) return null;
  let close = toast(tr('جارٍ قراءة الملف…'), { ms: 0 });
  let lastPct = -1;
  const onProgress = (pr) => {
    if (!pr || pr.stage !== 'ocr') return;
    const pct = Math.round(((pr.page - 1 + (pr.ratio || 0)) / (pr.pages || 1)) * 100);
    if (pct === lastPct || pct % 5) return;
    lastPct = pct;
    close();
    close = toast(T`نقرأ الأسماء من الصورة… ${ar(pct)}% (صفحة ${ar(pr.page)} من ${ar(pr.pages)})`, { ms: 0 });
  };
  try {
    const { readNamesFromFile } = await import('./importers.js');
    const res = await readNamesFromFile(file, { onProgress });
    close();
    res.fileLabel = String(file.name || '').replace(/\.[^.]+$/, '');
    return res;
  } catch (e) {
    close();
    toast(e && e.message && /[\u0600-\u06FF]/.test(e.message) ? e.message : tr('تعذّرت قراءة الملف. جرّب حفظه بصيغة xlsx أو انسخ الأسماء والصقها.'), { err: true, ms: 6000 });
    return null;
  }
}

const OCR_NOTE = () => T`<div class="alert warn">${icon('eye')}<div class="grow"><strong>قُرئت الأسماء من صورة</strong><p style="margin:0">القراءة الآلية قد تخطئ في بعض الحروف؛ راجع الأسماء وصحّحها.</p></div></div>`;

// ملف فيه أكثر من صف: يختار المعلم صفًا واحدًا، أو ينشئ كل الصفوف
function chooseGroup(res, { allowCreateAll = true } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const s = openSheet(T`<h2>الملف فيه ${ar(res.groups.length)} صفوف</h2>
      <p>اختر الصف الذي تريد استيراد طلابه${allowCreateAll ? tr('، أو أنشئ كل الصفوف مرة واحدة') : ''}.</p>
      <div class="list">${res.groups.map((g, i) => `<button type="button" class="list-item" data-g="${i}">${icon('users')}<span class="grow"><strong>${esc(g.label)}</strong><small>${students(g.names.length)}</small></span>${icon('fwd')}</button>`).join('')}</div>
      <div class="actions">${allowCreateAll ? T`<button type="button" class="btn primary" data-g="all">${icon('plus')} أنشئ كل الصفوف (${ar(res.groups.length)})</button>` : ''}<button type="button" class="btn" data-g="cancel">إلغاء</button></div>`,
      { label: tr('اختيار الصف'), onClose: () => resolve(result) });
    s.sheet.addEventListener('click', (e) => {
      const b = e.target.closest('[data-g]');
      if (!b) return;
      const v = b.dataset.g;
      result = v === 'cancel' ? null : v === 'all' ? 'all' : res.groups[+v];
      s.close();
    });
  });
}

// إنشاء عدة صفوف من ملف واحد (من الرئيسية أو من المحرر)
async function createClassesFromGroups(groups, ocr) {
  return new Promise((resolve) => {
    const s = openSheet(T`<h2>إنشاء ${ar(groups.length)} صفوف</h2>
      <p>عدّل اسم أي صف أو ألغِ تحديده. يمكنك مراجعة أسماء الطلاب لاحقًا من «الطلاب» داخل كل صف.</p>
      ${ocr ? OCR_NOTE() : ''}
      <div class="list">${groups.map((g, i) => T`<div class="pick"><input type="checkbox" data-cg="${i}" checked aria-label="تحديد"><input class="input grow" data-cg-label="${i}" value="${esc(g.label)}" aria-label="اسم الصف"><span class="meta num">${students(cleanNames(g.names, [], MAX_STUDENTS).names.length)}</span></div>`).join('')}</div>
      <div class="actions"><button type="button" class="btn" data-cx="0">إلغاء</button><button type="button" class="btn primary" data-cx="1">إنشاء الصفوف</button></div>`, { wide: true, label: tr('إنشاء الصفوف'), onClose: () => resolve(created) });
    let created = 0;
    s.sheet.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-cx]');
      if (!b) return;
      if (b.dataset.cx === '1') {
        for (const x of s.sheet.querySelectorAll('[data-cg]:checked')) {
          const i = +x.dataset.cg;
          const label = s.sheet.querySelector(`[data-cg-label="${i}"]`).value.trim() || groups[i].label;
          const c = { id: uid(), label, names: cleanNames(groups[i].names, [], MAX_STUDENTS).names };
          S.classes.push(c);
          S.grades[c.id] = emptyClassData();
          await store.saveGrades(c.id, S.grades[c.id]);
          created++;
        }
        if (created) await saveClassesNow();
      }
      s.close();
    });
  });
}

async function importClassesFromFile() {
  const res = await pickAndReadNames();
  if (!res) return;
  const ocr = res.ocr || /ocr/.test(res.kind || '');
  const groups = res.groups || [{ label: res.label || res.fileLabel || tr('صف جديد'), names: res.names }];
  const n = await createClassesFromGroups(groups, ocr);
  if (n) {
    S.stack = [{ name: 'home', p: {} }];
    history.replaceState({ depth: 1 }, '');
    render({ scrollTop: true });
    toast(n === 1 ? tr('أُنشئ الصف ✓') : T`أُنشئت ${ar(n)} صفوف ✓`);
  }
}

async function importFileToDraft(p) {
  const res0 = await pickAndReadNames();
  if (!res0) return;
  let res = res0;
  if (res.groups) {
    const g = await chooseGroup(res, { allowCreateAll: !p.id && !p.draft.rows.length });
    if (!g) return;
    if (g === 'all') {
      const n = await createClassesFromGroups(res.groups, res.ocr || /ocr/.test(res.kind || ''));
      if (n) { p.dirty = false; p.confirmedLeave = true; S.stack = [{ name: 'home', p: {} }]; history.replaceState({ depth: 1 }, ''); render({ scrollTop: true }); toast(T`أُنشئت ${ar(n)} صفوف ✓`); }
      return;
    }
    res = { ...res, names: g.names, label: g.label };
  }
  if (res.label && !p.draft.label) { p.draft.label = res.label; const inp = document.getElementById('cls-label'); if (inp) inp.value = res.label; }
  const existing = p.draft.rows.map((r) => r.name);
  const cleaned = cleanNames(res.names, existing, 999);
  if (!cleaned.names.length) {
    toast(cleaned.dup ? T`كل الأسماء موجودة مسبقًا (${ar(cleaned.dup)})` : tr('لم نجد أسماء طلاب في هذا الملف'), { err: !cleaned.dup });
    return;
  }
  const kindName = { xlsx: 'Excel', csv: 'CSV', txt: tr('ملف نصي'), pdf: 'PDF', 'pdf-ocr': 'PDF', 'image-ocr': tr('الصورة') }[res.kind] || tr('الملف');
  const ocr = res.ocr || /ocr/.test(res.kind || '');
  const room = MAX_STUDENTS - p.draft.rows.length;
  const s = openSheet(T`<h2>وجدنا ${namesWord(cleaned.names.length)} في ${kindName}</h2>
    <p>${res.column ? T`من عمود «${esc(res.column)}». ` : ''}ألغِ تحديد أي سطر ليس اسم طالب، ويمكنك تصحيح أي اسم قبل الإضافة.${cleaned.dup ? T` (تجاهلنا ${ar(cleaned.dup)} مكرر)` : ''}</p>
    ${ocr ? T`<div class="alert warn">${icon('eye')}<div class="grow"><strong>قُرئت الأسماء من صورة</strong><p style="margin:0">القراءة الآلية قد تخطئ في بعض الحروف؛ راجع الأسماء وصحّحها هنا أو لاحقًا من قائمة الطلاب.</p></div></div>` : ''}
    ${cleaned.names.length > room ? T`<div class="alert warn">${icon('warn')}<div class="grow">يتسع الفصل لـ ${ar(room)} فقط؛ سيُضاف أول ${ar(room)} محدد.</div></div>` : ''}
    <div class="row" style="justify-content:space-between;margin:8px 0"><span class="count-badge num" data-count></span>
      <span><button type="button" class="btn sm ghost" data-pick-all="1">تحديد الكل</button><button type="button" class="btn sm ghost" data-pick-all="0">إلغاء الكل</button></span></div>
    <div class="list" style="max-height:46vh;overflow:auto">${cleaned.names.map((nm, j) => T`<div class="pick"><input type="checkbox" data-pick="${j}" checked aria-label="تحديد"><input class="input grow" data-pick-name="${j}" value="${esc(nm)}" aria-label="الاسم ${ar(j + 1)}"></div>`).join('')}</div>
    <div class="actions"><button type="button" class="btn" data-x="cancel">إلغاء</button><button type="button" class="btn primary" data-x="ok">إضافة المحدد</button></div>`, { wide: true, label: tr('معاينة الأسماء') });
  const count = () => { s.sheet.querySelector('[data-count]').textContent = T`${ar(s.sheet.querySelectorAll('[data-pick]:checked').length)} محدد`; };
  count();
  s.sheet.addEventListener('change', count);
  s.sheet.addEventListener('click', (e) => {
    const all = e.target.closest('[data-pick-all]');
    if (all) { s.sheet.querySelectorAll('[data-pick]').forEach((x) => { x.checked = all.dataset.pickAll === '1'; }); count(); return; }
    const b = e.target.closest('[data-x]');
    if (!b) return;
    if (b.dataset.x === 'ok') {
      const picked = [...s.sheet.querySelectorAll('[data-pick]:checked')].map((x) => s.sheet.querySelector(`[data-pick-name="${x.dataset.pick}"]`).value);
      s.close();
      addNamesToDraft(p, picked);
      render();
    } else s.close();
  });
}

// =====================================================================
// نقل الطلاب — إرسال (لمعلم آخر أو لصف آخر على نفس الجهاز)
// =====================================================================
function TransferOut(p) {
  const c = cls(p.id);
  if (!c) return Home();
  p.sel ||= new Set();
  const d = dataOf(c.id);
  const q = S.ui.search.trim();
  const qk = q ? nameKey(q) : '';
  const list = c.names.map((nm, i) => ({ nm, i })).filter(({ nm, i }) => !qk || nameKey(nm).includes(qk) || numIs(i, q));
  const k = p.sel.size;
  return T`${appbar({ title: tr('نقل طلاب'), sub: esc(c.label) })}
  <div class="wrap stack">
    <div class="alert info">${icon('info')}<div class="grow"><strong>اختر الطلاب المنقولين</strong><p style="margin:0">تنتقل أسماؤهم مع كل درجاتهم الأسبوعية والنهائية. أرسل الملف للمعلم الجديد (واتساب أو بريد) ليستقبله من «استقبال طلاب منقولين»، أو انقلهم لصف آخر عندك.</p></div></div>
    <div class="search">${icon('search')}<input class="input" type="search" data-search placeholder="ابحث باسم الطالب" value="${esc(q)}" aria-label="بحث"></div>
    <div class="row" style="justify-content:space-between;flex-wrap:wrap"><span class="count-badge num">${k ? T`اخترت ${students(k)}` : tr('لم تختر أحدًا')}</span>
      <span style="display:flex;flex-wrap:wrap"><button type="button" class="btn sm ghost" data-act="sel-all" data-v="1">تحديد الكل</button><button type="button" class="btn sm ghost" data-act="sel-all" data-v="0">إلغاء الكل</button></span></div>
    <div class="list">${list.map(({ nm, i }) => `<label class="pick"><input type="checkbox" data-sel="${i}" ${p.sel.has(i) ? 'checked' : ''}><span class="stu-num num">${ar(i + 1)}</span><span class="grow">${esc(nm)}</span>${studentHasGrades(d, i) ? tr('<span class="meta">له درجات</span>') : ''}</label>`).join('') || tr('<p class="hint" style="padding:16px">لا نتائج</p>')}</div>
    <div class="card stack" style="position:sticky;bottom:calc(var(--safe-b) + 8px);box-shadow:var(--shadow-lg)">
      ${C.share ? T`<button type="button" class="btn primary block" data-act="transfer-cloud" ${k ? '' : 'disabled'}>${icon('send')} نقل لشعبة أخرى — يصل لمعلمها فورًا</button>` : ''}
      <button type="button" class="btn ${C.share ? '' : 'primary'} block" data-act="transfer-file" ${k ? '' : 'disabled'}>${icon('download')} حفظ ملف النقل وإرساله لمعلم آخر</button>
      <button type="button" class="btn block" data-act="transfer-move" ${k && S.classes.length > 0 ? '' : 'disabled'}>${icon('move')} نقل إلى صف آخر عندي</button>
    </div>
  </div>`;
}

async function doTransferFile(p) {
  const c = cls(p.id);
  const idxs = [...p.sel].sort((a, b) => a - b);
  const xfer = buildTransfer({ classLabel: c.label, names: c.names, data: dataOf(c.id), idxs, settings: S.settings });
  const name = transferFileName(c.label, idxs.length);
  try {
    await platform.saveFile(name, new Blob([JSON.stringify(xfer)], { type: 'application/json' }), 'application/json');
  } catch { toast(tr('تعذّر حفظ الملف'), { err: true }); return; }
  const remove = await confirmDialog({ title: tr('هل انتقل الطلاب فعلًا؟'), text: T`يمكنك حذف ${students(idxs.length)} من «${c.label}» الآن، أو إبقاؤهم إن كنت أرسلت نسخة فقط.`, ok: tr('نعم، احذفهم من صفّي'), cancel: tr('أبقهم'), danger: true });
  if (remove) {
    const keep = c.names.map((_, i) => i).filter((i) => !p.sel.has(i));
    const before = { names: c.names.slice(), data: dataOf(c.id) };
    c.names = keep.map((i) => before.names[i]);
    S.grades[c.id] = remapData(before.data, keep);
    await saveClassesNow(); await store.saveGrades(c.id, S.grades[c.id]);
    liveResync(c.id);
    p.sel = new Set();
    render();
    toast(T`حُذف ${students(idxs.length)} من الصف`, { ms: CONFIG.undoDeleteMs, action: { label: tr('تراجع'), fn: async () => {
      c.names = before.names; S.grades[c.id] = before.data;
      await saveClassesNow(); await store.saveGrades(c.id, before.data); liveResync(c.id); render();
    } } });
  } else toast(tr('حُفظ ملف النقل ✓'));
}

function doTransferMove(p) {
  const c = cls(p.id);
  const others = S.classes.filter((x) => x.id !== c.id);
  const s = openSheet(T`<h2>نقل ${students(p.sel.size)} إلى…</h2><p>تنتقل الدرجات معهم وتُحذف من «${esc(c.label)}».</p>
    <div class="list">${others.map((o) => `<button type="button" class="list-item" data-to-cls="${o.id}">${icon('users')}<span class="grow"><strong>${esc(o.label)}</strong><small>${students(o.names.length)}</small></span>${icon('fwd')}</button>`).join('')}
    <button type="button" class="list-item" data-to-cls="__new">${icon('plus')}<span class="grow"><strong>صف جديد</strong><small>أنشئ صفًا بهؤلاء الطلاب</small></span></button></div>
    <div class="actions"><button type="button" class="btn" data-x>إلغاء</button></div>`, { label: tr('نقل إلى صف') });
  s.sheet.addEventListener('click', async (e) => {
    if (e.target.closest('[data-x]')) return s.close();
    const b = e.target.closest('[data-to-cls]');
    if (!b) return;
    let dst;
    if (b.dataset.toCls === '__new') {
      dst = { id: uid(), label: T`${c.label} (منقولون)`, names: [] };
      S.classes.push(dst); S.grades[dst.id] = emptyClassData();
    } else dst = cls(b.dataset.toCls);
    s.close();
    const res = moveStudents({ src: { names: c.names, data: dataOf(c.id) }, dst: { names: dst.names, data: dataOf(dst.id) }, idxs: [...p.sel].sort((a, b2) => a - b2) });
    c.names = res.src.names; S.grades[c.id] = res.src.data;
    dst.names = res.dst.names; S.grades[dst.id] = res.dst.data;
    sortClass(dst);
    await saveClassesNow(); await store.saveGrades(c.id, S.grades[c.id]); await store.saveGrades(dst.id, S.grades[dst.id]);
    liveResync(c.id); liveResync(dst.id);
    p.sel = new Set();
    const parts = [T`نُقل ${students(res.moved)} إلى «${dst.label}»`];
    if (res.dup) parts.push(T`${ar(res.dup)} موجود مسبقًا`);
    if (res.overLimit) parts.push(T`${ar(res.overLimit)} فوق الحد`);
    toast(parts.join(' · '));
    render();
  });
}

// =====================================================================
// نقل الطلاب — استقبال
// =====================================================================
function TransferIn(p) {
  if (!p.tr) {
    return T`${appbar({ title: tr('استقبال طلاب منقولين') })}
    <div class="wrap stack">
      <div class="empty card">${ART_USERS}<h2>اختر ملف النقل</h2><p>ملف ينتهي بـ ‎.json أرسله لك معلم آخر من «نقل طلاب». يحوي أسماء الطلاب ودرجاتهم.</p>
        <button type="button" class="btn primary lg" data-act="pick-transfer">${icon('upload')} اختيار الملف</button></div>
      <p class="hint">${icon('info')} لإضافة أسماء فقط (بدون درجات) من Excel أو PDF استعمل «الطلاب» داخل الصف.</p>
    </div>`;
  }
  const xfer = p.tr;
  p.pick ||= new Set(xfer.students.map((_, i) => i));
  p.target ||= p.id && cls(p.id) ? p.id : '__new';
  p.newLabel ??= xfer.from.classLabel || '';
  p.per ||= {}; // صف كل طالب عند «التوزيع على أكثر من صف» (الفهرس ← معرّف الصف أو __new)
  const tgtOf = (i) => (p.split && p.per[i]) || p.target;
  const needNew = p.target === '__new' || (p.split && [...p.pick].some((i) => tgtOf(i) === '__new'));
  const opts = (sel) => S.classes.map((o) => `<option value="${o.id}" ${sel === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('') + `<option value="__new" ${sel === '__new' ? 'selected' : ''}>${tr('صف جديد')}</option>`;
  const count = (st) => { let n = 0; for (const w of Object.values(st.weeks || {})) n += (w || []).filter((v) => v != null).length; return n + (st.fin || []).filter((v) => v != null).length; };
  return T`${appbar({ title: tr('استقبال طلاب منقولين') })}
  <div class="wrap stack">
    <div class="card"><div class="kv">
      <div>من المعلم</div><div>${esc(xfer.from.teacher || '—')}</div>
      <div>الصف الأصلي</div><div>${esc(xfer.from.classLabel || '—')}</div>
      <div>المادة</div><div>${esc(xfer.from.subject || '—')}</div>
      <div>تاريخ الملف</div><div class="num">${xfer.at ? ar(new Date(xfer.at).toLocaleDateString('en-GB')) : '—'}</div>
    </div></div>
    <div class="section-title">أضفهم إلى</div>
    <div class="list">
      ${S.classes.map((o) => `<label class="pick"><input type="radio" name="tgt" data-tgt="${o.id}" ${p.target === o.id ? 'checked' : ''}><span class="grow"><strong>${esc(o.label)}</strong> <small class="muted">${students(o.names.length)}</small></span></label>`).join('')}
      <label class="pick"><input type="radio" name="tgt" data-tgt="__new" ${p.target === '__new' ? 'checked' : ''}><span class="grow"><strong>صف جديد</strong></span></label>
    </div>
    ${S.classes.length ? T`<label class="toggle-line split-toggle"><input type="checkbox" class="switch" data-split ${p.split ? 'checked' : ''}> توزيع على أكثر من صف <small class="muted">(اختر صف كل طالب)</small></label>` : ''}
    ${needNew ? T`<div class="field"><label for="new-label">اسم الصف الجديد</label><input id="new-label" class="input" data-new-label value="${esc(p.newLabel)}" placeholder="مثل: العاشر / 3"></div>` : ''}
    <div class="row" style="justify-content:space-between;margin-top:12px"><span class="count-badge num">${ar(p.pick.size)} من ${ar(xfer.students.length)}</span>
      <span><button type="button" class="btn sm ghost" data-act="pick-all" data-v="1">تحديد الكل</button><button type="button" class="btn sm ghost" data-act="pick-all" data-v="0">إلغاء الكل</button></span></div>
    <div class="list">${xfer.students.map((st, i) => `<div class="pick-row ${p.split ? 'split' : ''}"><label class="pick"><input type="checkbox" data-pick-st="${i}" ${p.pick.has(i) ? 'checked' : ''}><span class="grow">${esc(st.name)}</span><span class="meta">${count(st) ? T`${ar(count(st))} درجة` : tr('بدون درجات')}</span></label>${p.split ? `<select class="select st-tgt" data-st-tgt="${i}" aria-label="${tr('الصف')} — ${esc(st.name)}" ${p.pick.has(i) ? '' : 'disabled'}>${opts(tgtOf(i))}</select>` : ''}</div>`).join('')}</div>
    <button type="button" class="btn primary lg block" data-act="apply-transfer" ${p.pick.size ? '' : 'disabled'}>${icon('check')} إضافة ${students(p.pick.size)}</button>
  </div>`;
}

async function pickTransfer(p) {
  const file = await platform.pickFile('.json,application/json');
  if (!file) return;
  try {
    const xfer = parseTransfer(await file.text());
    p.tr = xfer; p.pick = null;
    render();
  } catch (e) {
    toast(e && /[؀-ۿ]/.test(e.message || '') ? e.message : tr('هذا ليس ملف نقل طلاب صالحًا'), { err: true, ms: 5000 });
  }
}

async function applyTransferUI(p) {
  // نجمع الطلاب المحددين حسب صف كل واحد (صف واحد للكل، أو صف لكل طالب عند التوزيع)
  const groups = new Map();
  for (const i of [...p.pick].sort((a, b) => a - b)) {
    const t = (p.split && p.per && p.per[i]) || p.target;
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(i);
  }
  const parts = [];
  let last = null;
  for (const [t, idxs] of groups) {
    let target;
    if (t === '__new') {
      const label = (p.newLabel || '').trim() || tr('صف منقول');
      target = { id: uid(), label, names: [] };
      S.classes.push(target); S.grades[target.id] = emptyClassData();
    } else target = cls(t);
    if (!target) continue;
    const res = applyTransfer({ names: target.names, data: dataOf(target.id) }, p.tr, idxs, MAX_STUDENTS);
    target.names = res.names; S.grades[target.id] = res.data;
    sortClass(target);
    await store.saveGrades(target.id, S.grades[target.id]);
    liveResync(target.id);
    let msg = T`أُضيف ${students(res.added)} إلى «${target.label}»`;
    if (res.dup) msg += ' · ' + T`${ar(res.dup)} موجود مسبقًا`;
    if (res.overLimit) msg += ' · ' + T`${ar(res.overLimit)} فوق الحد`;
    parts.push(msg);
    last = target;
  }
  await saveClassesNow();
  toast(parts.join('\n'), { ms: 4500 + 1500 * (parts.length - 1) });
  // صف واحد: افتحه. أكثر من صف: الرئيسية
  S.stack = groups.size === 1 && last ? [{ name: 'home', p: {} }, { name: 'class', p: { id: last.id } }] : [{ name: 'home', p: {} }];
  history.replaceState({ depth: S.stack.length }, '');
  render({ scrollTop: true });
}

// =====================================================================
// الشاشة ٥ — الإعدادات
// =====================================================================
function Settings() {
  if (ND_M) return ndmSettings(); // تصميم الجوال الجديد (نفس الميزات بترتيب جديد)
  const st = S.settings;
  const seg = (key, opts) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button type="button" data-act="set" data-key="${key}" data-v="${v}" aria-pressed="${String(st[key]) === String(v)}">${l}</button>`).join('')}</div>`;
  const sw = (key, label, hint = '') => `<label class="list-item"><span class="grow"><strong>${label}</strong>${hint ? `<small>${hint}</small>` : ''}</span><input type="checkbox" class="switch" data-setting-bool="${key}" ${st[key] ? 'checked' : ''}></label>`;
  const inst = platform.isNative ? tr('مثبّت كتطبيق أندرويد') : platform.isStandalone ? tr('مثبّت على الشاشة الرئيسية') : tr('يعمل داخل المتصفح');
  return T`${appbar({ title: tr('الإعدادات'), backBtn: false, save: true })}
  <div class="wrap stack">
    ${REMOTE ? '' : T`<div class="section-title">التحديثات</div>
    <div class="card stack" data-testid="update-card">${updateCardHTML()}</div>`}

    ${CLOUD_ON ? (C.session ? T`<div class="section-title">الحساب والمزامنة</div>
    <div class="list">
      <div class="list-item">${icon('user')}<span class="grow"><strong dir="ltr" style="text-align:start">${esc(C.session.u)}</strong><small data-cloud-state>${tr(CLOUD_TEXT[C.state] || '')}</small></span>${icon('lock')}</div>
      <button type="button" class="list-item" data-act="school-code">${icon('lock')}<span class="grow"><strong>رمز المدرسة</strong><small>${S.meta.schoolCode ? tr('مفعّل ✓ — بيانات شعبك محفوظة للشعبة نفسها') : tr('غير مفعّل — اطلبه من مسؤول التطبيق')}</small></span>${C.role === 'head' ? T`<span class="badge">رئيس القسم</span>` : ''}${icon('fwd')}</button>
      <button type="button" class="list-item" data-act="dept" data-testid="dept-row">${icon('users')}<span class="grow"><strong>القسم</strong><small>${C.dept ? esc(deptName(C.dept)) : tr('لم تختره بعد — اختره لتظهر لك شعب قسمك')}</small></span>${icon('fwd')}</button>
      <button type="button" class="list-item" data-act="cloud-account">${icon('edit')}<span class="grow"><strong>تغيير اسم المستخدم أو كلمة السر</strong></span>${icon('fwd')}</button>
      ${C.resetter ? T`<button type="button" class="list-item" data-act="reset-pass">${icon('lock')}<span class="grow"><strong>كلمة سر جديدة لمعلم</strong><small>أنت مسؤول كلمات السر — لمعلم نسى كلمة سره</small></span>${icon('fwd')}</button>` : ''}
      <button type="button" class="list-item" data-act="cloud-sync">${icon('refresh')}<span class="grow"><strong>مزامنة الآن</strong><small>${C.session.eph ? tr('جلسة مؤقتة: لا يُحفظ شيء على هذا الجهاز') : tr('درجاتك على هذا الجهاز + نسخة مشفّرة في حسابك')}</small></span></button>
      <button type="button" class="list-item" data-act="cloud-logout">${icon('logout')}<span class="grow"><strong>خروج من الحساب</strong></span></button>
    </div>` : T`<div class="section-title">الحساب والمزامنة</div>
    <div class="list">
      <button type="button" class="list-item" data-act="cloud-login">${icon('cloud')}<span class="grow"><strong>تسجيل الدخول</strong><small>احفظ درجاتك مشفّرة واستخدمها من الكمبيوتر — بدون ربط ولا QR</small></span>${icon('fwd')}</button>
    </div>`) : ''}

    <div class="section-title">بياناتي</div>
    <div class="card stack">
      <div class="field"><label for="s-teacher">اسم المعلم</label><input id="s-teacher" class="input" data-setting="teacher" value="${esc(st.teacher)}" placeholder="اكتب اسمك" autocomplete="name"></div>
      <div class="field"><label for="s-subject">المادة (المجال الدراسي)</label><input id="s-subject" class="input" data-setting="subject" value="${esc(subjectLabel(st.subject))}" placeholder="مثل: الحاسوب"></div>
      <div class="field"><label for="s-year">العام الدراسي</label><input id="s-year" class="input" data-setting="year" value="${esc(st.year)}" placeholder="مثل: 2026 / 2027"></div>
      <p class="hint">تظهر في رأس الكشوف والتقارير وبطاقة الطالب.</p>
    </div>

    <div class="section-title">طريقة الرصد</div>
    <div class="card stack">
      <div class="field"><span class="label">إدخال الدرجة</span>${seg('inputMode', [['chips', tr('سلايدر')], ['fields', tr('كتابة الرقم')]])}
        <p class="hint">السلايدر: اضغط المربع واسحب من 0 إلى 5. كتابة الرقم: اكتب ثم Enter. (على الكمبيوتر يظهر جدول دائمًا)</p></div>
    </div>
    <div class="list">
      ${sw('autoAdvance', tr('الانتقال التلقائي للطالب التالي'), tr('بعد إكمال درجات طالب'))}
      ${sw('haptics', tr('الاهتزاز الخفيف'), tr('عند «كامل» والغياب والتعبئة السريعة'))}
    </div>

    <div class="section-title">المظهر</div>
    <div class="card stack">
      ${REMOTE ? '' : T`<div class="field"><span class="label">اللغة · Language</span><div class="seg" role="group"><button type="button" data-act="set-lang" data-v="ar" aria-pressed="${lang() === 'ar'}">العربية</button><button type="button" data-act="set-lang" data-v="en" aria-pressed="${lang() === 'en'}">English</button></div></div>`}
      <div class="field"><span class="label">الألوان</span>${seg('theme', [['auto', tr('تلقائي')], ['light', tr('فاتح')], ['dark', tr('داكن')]])}</div>
      <div class="field"><span class="label">حجم الخط</span>${seg('textScale', [['normal', tr('عادي')], ['large', tr('كبير')]])}</div>
    </div>

    <div class="section-title">التطبيق</div>
    <div class="list">
      <div class="list-item"><span class="grow"><strong>طريقة التشغيل</strong><small>${inst}</small></span></div>
      <button type="button" class="list-item" data-act="go" data-to="guide">${icon('phone')}<span class="grow"><strong>إرشادات التثبيت</strong><small>آيفون وأندرويد</small></span>${icon('fwd')}</button>
      <button type="button" class="list-item" data-act="tour">${icon('sparkle')}<span class="grow"><strong>إعادة الجولة التعريفية</strong></span>${icon('fwd')}</button>
      <button type="button" class="list-item" data-act="nav" data-to="tools">${icon('shield')}<span class="grow"><strong>النسخ الاحتياطي والبيانات</strong><small>في تبويب «الإدارة»</small></span>${icon('fwd')}</button>
      <div class="list-item">${icon('code')}<span class="grow"><strong>تخصيص الواجهة</strong><small>يمكن لأي معلم تعديل التطبيق بما يناسبه عبر Claude Code: افتح مجلد المشروع واطلب التعديل بالعربية. التفاصيل في ملف CLAUDE.md.</small></span></div>
    </div>

    ${REMOTE ? '' : T`<details class="card advanced">
      <summary>${icon('gear')} خيارات متقدمة (للفني فقط)</summary>
      <p class="hint">لا يحتاجها المعلم عادةً: رابط صفحة العرض مضبوط مسبقًا، والاتصال يعمل بدون خادم TURN في أغلب الشبكات.</p>
      <div class="field"><label for="s-view">رابط صفحة العرض</label><input id="s-view" class="input" dir="ltr" data-setting="viewUrl" value="${esc(st.viewUrl)}" placeholder="${esc(defaultViewUrl() || 'https://…/view.html')}"></div>
      <div class="field"><label for="s-turn">خادم TURN</label><input id="s-turn" class="input" dir="ltr" data-setting="turnUrl" value="${esc(st.turnUrl)}" placeholder="turn:example.com:3478"></div>
      <div class="meta-grid" style="grid-template-columns:1fr 1fr">
        <div class="field"><label for="s-tu">اسم المستخدم</label><input id="s-tu" class="input" dir="ltr" data-setting="turnUser" value="${esc(st.turnUser)}" autocomplete="off"></div>
        <div class="field"><label for="s-tp">كلمة المرور</label><input id="s-tp" class="input" dir="ltr" type="password" data-setting="turnPass" value="${esc(st.turnPass)}" autocomplete="off"></div>
      </div>
    </details>`}
    <p class="hint" style="text-align:center;margin:16px 0">${icon('shield')} ${REMOTE ? tr('وضع الإدارة: البيانات محفوظة في جوالك، ولا شيء يُحفظ على هذا الكمبيوتر.') : (C.session ? tr('درجاتك على هذا الجهاز، ونسخة مشفّرة بكلمة سرك في حسابك.') : tr('لا حسابات: كل الدرجات على هذا الجهاز فقط.'))}</p>
  </div>`;
}

// ===== التحديثات =====
const UPD = { state: 'idle', worker: null, build: '' };
function updateCardHTML() {
  const ver = T`الإصدار ${ar(CONFIG.version)}${CONFIG.releaseDate ? ` — ${ar(CONFIG.releaseDate.split('-').reverse().join('/'))}` : ''}`;
  const news = CHANGELOG.slice(0, 5).map((e) => `<li><b class="num">${ar(e.version)}</b> <small class="muted num">${ar(String(e.date || '').split('-').reverse().join('/'))}</small>${e.items.length ? `<ul>${e.items.map((x) => `<li>${esc(tr(x))}</li>`).join('')}</ul>` : ''}</li>`).join('');
  const newsBox = news ? T`<details class="whats-new"><summary>${icon('sparkle')} ما الجديد</summary><ul class="changelog">${news}</ul></details>` : '';
  if (platform.isNative) {
    return T`<div class="row"><span class="grow"><strong>${ver}</strong><small class="muted" style="display:block">تطبيق أندرويد</small></span></div>
      <p class="hint">يتحدّث تطبيق أندرويد بتثبيت ملف APK الجديد الذي يصلك؛ يُثبَّت فوق القديم وتبقى الدرجات.</p>${newsBox}`;
  }
  const st = UPD.state;
  const line = st === 'ready' ? T`<span class="status-pill">${icon('download')} تحديث جديد جاهز</span>`
    : st === 'checking' ? T`<span class="status-pill">${icon('refresh')} جارٍ البحث…</span>`
      : st === 'latest' ? T`<span class="status-pill ok">${icon('checkCircle')} عندك آخر إصدار</span>`
        : st === 'offline' ? T`<span class="status-pill">${icon('wifi')} لا يوجد اتصال بالإنترنت</span>` : '';
  return `<div class="row" style="justify-content:space-between;flex-wrap:wrap"><strong>${ver}</strong>${line}</div>
    ${st === 'ready'
      ? T`<button type="button" class="btn primary block" data-act="update-now">${icon('refresh')} حدّث الآن</button><p class="hint">يُعاد تشغيل التطبيق بالنسخة الجديدة. درجاتك لا تتأثر.</p>`
      : T`<button type="button" class="btn block" data-act="update-check" ${st === 'checking' ? 'disabled' : ''}>${icon('refresh')} ابحث عن تحديث</button><p class="hint">التحديثات تصل تلقائيًا عند فتح التطبيق مع اتصال بالإنترنت.</p>`}${newsBox}`;
}
function paintUpdate() {
  const card = document.querySelector('[data-testid="update-card"]');
  if (card) card.innerHTML = updateCardHTML();
}
// رقم الإصدار المنشور فعليًا (بلا ذاكرة مؤقتة) — حتى لو علق المتصفح على نسخة قديمة
async function publishedVersion() {
  try {
    const t = await (await fetch('config.js?v=' + Date.now(), { cache: 'no-store' })).text();
    const m = /version:\s*'([\d.]+)'/.exec(t);
    return m ? m[1] : null;
  } catch { return null; }
}
const newerThan = (a, b) => { const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function checkForUpdate({ quiet = false } = {}) {
  if (!navigator.onLine) { UPD.state = 'offline'; paintUpdate(); if (!quiet) toast(tr('لا يوجد اتصال بالإنترنت'), { err: true }); return; }
  if (UPD.reload) { UPD.state = 'ready'; paintUpdate(); if (!quiet) toast(tr('تحديث جديد جاهز — اضغط «حدّث الآن»'), { action: { label: tr('حدّث الآن'), fn: applyUpdate } }); return; }
  UPD.state = 'checking'; UPD.checking = true; paintUpdate();
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) {
      await reg.update();
      const w = reg.waiting || reg.installing;
      const done = () => !w || ['activated', 'redundant'].includes(w.state) || reg.waiting === w;
      if (!done()) await new Promise((res) => { w.addEventListener('statechange', () => { if (done()) res(); }); setTimeout(res, 30000); });
      if (UPD.reload || (w && w.state === 'activated')) { UPD.state = 'ready'; UPD.reload = true; }
      else if (w && reg.waiting === w) { UPD.state = 'ready'; UPD.worker = w; }
    }
    if (UPD.state !== 'ready') {
      const pub = await publishedVersion();
      if (pub && newerThan(pub, CONFIG.version)) { UPD.state = 'ready'; UPD.worker = null; UPD.hard = true; } // المتصفح عالق: تحديث كامل
      else UPD.state = 'latest';
    }
  } catch { UPD.state = navigator.onLine ? 'latest' : 'offline'; }
  UPD.checking = false;
  paintUpdate();
  if (!quiet) toast(UPD.state === 'ready' ? tr('تحديث جديد جاهز — اضغط «حدّث الآن»') : UPD.state === 'latest' ? tr('عندك آخر إصدار ✓') : tr('لا يوجد اتصال بالإنترنت'), { err: UPD.state === 'offline', action: UPD.state === 'ready' ? { label: tr('حدّث الآن'), fn: applyUpdate } : undefined });
}
// تطبيق التحديث: عبر الـ Service Worker، أو تحديث كامل (مسح نسخ الملفات المخزّنة فقط — الدرجات لا تُلمس)
async function applyUpdate() {
  if (S.dirty.size) await flushSave();
  UPD.applying = true;
  if (UPD.reload && !UPD.hard) { location.reload(); return; }
  if (UPD.worker && !UPD.hard) { UPD.worker.postMessage({ type: 'skip-waiting' }); return; }
  try { if ('caches' in window) for (const k of await caches.keys()) if (k.startsWith('grades-')) await caches.delete(k); } catch { /* */ }
  try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.unregister(); } catch { /* */ }
  location.replace(location.pathname + '?u=' + Date.now() + location.hash);
}

let settingsTimer = null;
function onSettingInput(key, value) {
  S.settings[key] = value;
  setSaveState('saving');
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(async () => { await saveSettingsNow(); setSaveState('saved'); }, 300);
}

// =====================================================================
// إرشادات التثبيت
// =====================================================================
function Guide() {
  const ios = T`<ol class="ios-steps">
    <li><span class="pic">${icon('shareIos')}</span><span><strong>1. اضغط زر المشاركة</strong><br><span class="muted">في أسفل Safari (مربع وسهم للأعلى)</span></span></li>
    <li><span class="pic">${icon('plusSquare')}</span><span><strong>2. اختر «إضافة إلى الشاشة الرئيسية»</strong><br><span class="muted">مرّر القائمة للأسفل إن لم تظهر</span></span></li>
    <li><span class="pic">${icon('check')}</span><span><strong>3. اضغط «إضافة»</strong><br><span class="muted">ثم افتح التطبيق دائمًا من أيقونته</span></span></li>
  </ol>`;
  const android = T`<ol class="ios-steps">
    <li><span class="pic">${icon('download')}</span><span><strong>تطبيق APK</strong><br><span class="muted">ثبّت ملف APK الذي يوزعه المعلم المسؤول (اسمح بالتثبيت من هذا المصدر).</span></span></li>
    <li><span class="pic">${icon('more')}</span><span><strong>أو من Chrome</strong><br><span class="muted">القائمة ⋮ ثم «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».</span></span></li>
  </ol>`;
  return T`${appbar({ title: tr('تثبيت التطبيق') })}
  <div class="wrap stack">
    ${platform.isIOS && !platform.isStandalone ? T`<div class="alert warn">${icon('warn')}<div class="grow"><strong>أنت الآن في المتصفح</strong><p style="margin:0">بيانات المواقع في Safari أقل حماية وقد تُمسح إذا لم تفتح الموقع لفترة. ثبّت التطبيق واحفظ نسخة احتياطية أسبوعيًا.</p></div></div>` : ''}
    <div class="section-title">آيفون وآيباد (Safari)</div>${ios}
    <div class="section-title">أندرويد</div>${android}
    <div class="alert info">${icon('shield')}<div class="grow"><strong>بياناتك على جهازك فقط</strong><p style="margin:0">لا يرسل التطبيق أي شيء للإنترنت. انقل بياناتك بين الأجهزة عبر «نسخة احتياطية» ثم «استرجاع نسخة».</p></div></div>
    ${platform.isIOS && !platform.isStandalone ? tr('<button type="button" class="btn block" data-act="dismiss-guide">متابعة في المتصفح على أي حال</button>') : ''}
  </div>`;
}

// =====================================================================
// الجولة التعريفية
// =====================================================================
const TOUR = [
  { t: tr('ارصد بضغطة واحدة'), d: tr('لكل طالب زر «كامل» يضع 5 في البنود الثلاثة، وأزرار كبيرة لأي درجة أخرى. التطبيق يحفظ تلقائيًا ويعمل بدون إنترنت.'), art: ART_EMPTY },
  { t: tr('أضف طلابك بسهولة'), d: tr('الصق الأسماء أو استوردها من Excel أو PDF. وإذا انتقل طالب، أرسل درجاته لمعلمه الجديد بملف.'), art: ART_USERS },
  { t: tr('صدّر واعرض'), d: tr('صدّر كشف الإكسل الرسمي بضغطة، واعرض الدرجات مباشرة على شاشة الكمبيوتر عبر رمز QR. لا تنسَ النسخة الاحتياطية الأسبوعية.'), art: `<svg class="art" viewBox="0 0 200 150" aria-hidden="true"><rect x="20" y="24" width="120" height="80" rx="10" fill="var(--primary-soft)"/><rect x="34" y="38" width="92" height="8" rx="4" fill="var(--primary)"/><rect x="34" y="54" width="70" height="6" rx="3" fill="var(--border)"/><rect x="34" y="66" width="80" height="6" rx="3" fill="var(--border)"/><rect x="66" y="110" width="28" height="6" rx="3" fill="var(--border)"/><rect x="140" y="50" width="42" height="76" rx="8" fill="var(--card)" stroke="var(--primary)" stroke-width="3"/><rect x="150" y="66" width="22" height="22" rx="2" fill="var(--primary)"/></svg>` },
];
function showTour() {
  let i = 0;
  const s = openSheet('<div class="tour" data-tour></div>', { label: tr('جولة تعريفية'), onClose: async () => { S.settings.tourDone = true; await saveSettingsNow(); } });
  const paint = () => {
    const t = TOUR[i];
    s.sheet.querySelector('[data-tour]').innerHTML = T`${t.art}<h2>${t.t}</h2><p>${t.d}</p>
      <div class="dots">${TOUR.map((_, j) => `<span class="${j === i ? 'on' : ''}"></span>`).join('')}</div>
      <div class="actions"><button type="button" class="btn ghost" data-t="skip">تخطَّ</button><button type="button" class="btn primary" data-t="next">${i === TOUR.length - 1 ? tr('لنبدأ') : tr('التالي')}</button></div>`;
  };
  paint();
  s.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    if (b.dataset.t === 'skip' || i === TOUR.length - 1) s.close();
    else { i++; paint(); }
  });
}

// =====================================================================
// تسليم صف كامل (عهدة) لمعلم آخر
// =====================================================================
async function doHandover(c) {
  if (!c) return;
  if (S.dirty.size) await flushSave();
  const TX = await import('./transfer.js');
  const file = TX.buildClassHandover({ classLabel: c.label, names: c.names, data: dataOf(c.id), settings: S.settings });
  const name = TX.handoverFileName ? TX.handoverFileName(c.label) : T`تسليم_عهدة_${c.label}.json`;
  try {
    const r = await platform.saveFile(name, new Blob([JSON.stringify(file)], { type: 'application/json' }), 'application/json');
    if (r === 'cancelled') return;
  } catch { toast(tr('تعذّر حفظ ملف التسليم'), { err: true }); return; }
  const del = await confirmDialog({ title: T`سلّمت «${c.label}»؟`, text: tr('أرسل الملف للمعلم الجديد (واتساب أو بريد) ليستقبله من «الإدارة ← استقبال صف أو طلاب». هل تحذف الصف من جهازك الآن؟ (احتفظ به إن لم تتأكد من وصول الملف)'), ok: tr('احذفها من جهازي'), cancel: tr('أبقها'), danger: true });
  if (del) await deleteClass(c.id, { skipConfirm: true });
  else toast(tr('حُفظ ملف التسليم ✓'));
}

// =====================================================================
// التقارير: نطبع تقريرًا منسّقًا (أو نحفظه PDF من نافذة الطباعة)
// =====================================================================
// رصد 40 + 60: PDF (كشف مستقل) أو Excel (ورقة «رصد 40 + 60» في الكشف الرسمي) — الاثنان بعد اكتمال الرصد
function pick4060(c) {
  if (!c) return;
  const sh = openSheet(T`<h2>${icon('checkCircle')} رصد 40 + 60 — ${esc(c.label)}</h2>
    <p class="hint">السلوك 5، المشاركة 10، التطبيق 25 = التقويم البنائي 40 (متوسط كل بند على الأسابيع المرصودة، والغياب لا يُحسب) + المشروع الأول 10 والثاني 20 والعملي 30 = 60. المجموع من 100.</p>
    <div class="list">
      <button type="button" class="list-item" data-k4="pdf">${icon('file')}<span class="grow"><strong>PDF</strong><small>${tr('كشف للطباعة أو الحفظ PDF')}</small></span>${icon('fwd')}</button>
      <button type="button" class="list-item" data-k4="xlsx">${icon('download')}<span class="grow"><strong>Excel</strong><small>${tr('ملف الكشف الرسمي وفيه ورقة «رصد 40 + 60» بالمعادلات')}</small></span>${icon('fwd')}</button>
    </div>`, { label: tr('رصد 40 + 60') });
  sh.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-k4]');
    if (!b) return;
    sh.close();
    if (b.dataset.k4 === 'pdf') printReport('grades', c, null, 'r4060');
    else exportXlsxFor(c);
  });
}
// كشف الدرجات: يختار المعلم نوعه
function pickGradesReport(c) {
  const opt = (part, t, sub) => `<button type="button" class="list-item" data-part="${part}"><span class="grow"><strong>${t}</strong><small>${sub}</small></span>${icon('fwd')}</button>`;
  const cw = countedWeeks(dataOf(c.id));
  const sh = openSheet(T`<h2>${icon('sheet')} كشف الدرجات — ${esc(c.label)}</h2><div class="list">
    ${opt('all', tr('الكشف الشامل'), T`مجموع كل أسبوع (1–${ar(cw)}) والبنائي والنهائي`)}
    ${opt('p1', tr('الفترة الأولى بالتفصيل'), tr('الأسابيع 1–5: السلوك والتطبيق والمشاركة'))}
    ${opt('p2', tr('الفترة الثانية بالتفصيل'), T`الأسابيع 6–${ar(cw)}: السلوك والتطبيق والمشاركة`)}
    ${opt('r4060', tr('رصد 40 + 60'), tr('السلوك والمشاركة والتطبيق (40) + المشاريع والعملي (60) — بعد اكتمال الرصد'))}
    ${opt('final', tr('رصد الدرجات النهائية'), tr('البنائي والمشاريع والاختبار والمجموع — بعد اكتمال الرصد'))}
  </div>`, { label: tr('كشف الدرجات') });
  sh.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-part]');
    if (!b) return;
    sh.close();
    printReport('grades', c, null, b.dataset.part);
  });
}
async function printHTML(R, html, title) {
  let css = document.getElementById('report-css');
  if (!css) { css = document.createElement('style'); css.id = 'report-css'; document.head.appendChild(css); }
  css.textContent = R.REPORT_CSS;
  let root = document.getElementById('print-root');
  if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.appendChild(root); }
  root.innerHTML = html;
  document.title = String(title).replace(/[\\/:*?"<>|]+/g, '_');
  let how = '';
  try {
    how = await platform.print(document.title);
    if (how === 'unsupported') toast(tr('الطباعة غير متاحة على هذا الجهاز. جرّب من الكمبيوتر أو صدّر Excel.'), { err: true, ms: 6000 });
  } catch { toast(tr('تعذّرت الطباعة على هذا الجهاز'), { err: true }); }
  // طباعة المتصفح تعيد العنوان بنفسها؛ غيرها (أندرويد/غير مدعوم/خطأ) نعيده هنا لعنوان التطبيق الأصلي
  if (how !== 'web') setTimeout(() => { document.title = platform.appTitle; }, 1500);
}
// ===== قاعدة الإكمال: لا يُصدَّر الكشف الرسمي/النهائي (Excel، رصد 40 + 60، الرصد النهائي) وفيه رصد ناقص =====
const OFFICIAL_PARTS = ['final', 'r4060'];
/** true = جاهز للتصدير. وإلا يعرض ما ينقص بالضبط (أي أسبوع، أي طلاب، أي بند) مع زر يفتحه، ويرجع false. */
function officialGate(c) {
  const d = c.data || dataOf(c.id);
  const n = c.names.length;
  if (!n) { toast(tr('لا يوجد طلاب في هذا الصف')); return false; }
  const m = missingForOfficial(d, n);
  if (!m.count) return true;
  const own = !!cls(c.id) && !c.data; // صف المعلم نفسه (لا شعبة يتابعها رئيس القسم)
  const MAXL = 8; // قائمة طويلة: أول ٨ ثم «و N آخرون»
  const who = (list, labels) => list.slice(0, MAXL).map((x) => `<li><b>${esc(c.names[x.idx])}</b> <small class="muted">${x.items.map((k) => esc(labels[k])).join(tr('، '))}</small></li>`).join('')
    + (list.length > MAXL ? `<li class="muted">${T`و ${ar(list.length - MAXL)} آخرون`}</li>` : '');
  // رئيس القسم (شعبة من صفحة «القسم»): نفس الأزرار — تفتح الشعبة («افتح الشعبة») على الأسبوع الناقص
  const head = !own && C.role === 'head' && /^sec:/.test(String(c.id));
  const openBtn = (tab, label) => (own || head ? `<button type="button" class="btn sm primary gate-open" data-gate-open="${tab}">${label}</button>` : '');
  const block = (title, cnt, tab, btn, list) => `<div class="card flat gate-wk"><div class="row" style="align-items:center;gap:8px"><strong class="grow">${title} <small class="muted">${T`${students(cnt)} ناقص`}</small></strong>${openBtn(tab, btn)}</div><ul class="gate-list" style="margin:6px 0 0;padding-inline-start:18px">${list}</ul></div>`;
  const weeks = m.weeks.map((x) => block(T`الأسبوع ${ar(x.week)}`, x.students.length, x.week, T`افتح الأسبوع ${ar(x.week)}`, who(x.students, CRIT.map((cr) => cr.label)))).join('');
  const fin = m.fin.length ? block(tr('المشاريع والاختبار العملي'), m.fin.length, 'fin', tr('افتح الدرجات النهائية'), who(m.fin, FINS.map((f) => f.label))) : '';
  const sh = openSheet(T`<h2>${icon('warn')} الرصد لم يكتمل بعد</h2>
    <p class="hint">لا يُصدَّر الكشف الرسمي قبل اكتمال الرصد. الأسابيع المحسوبة: 1–${ar(m.cw)} (أسبوع الغياب لا يُحسب على الطالب). أكمل الخانات التالية ثم صدّر:</p>
    ${m.cw > CONFIG.weeks ? T`<p class="hint" data-gate-why>${icon('info')} الأسبوع ${ar(m.cw)} محسوب لأن فيه رصدًا أو غيابًا، فصارت الأسابيع المحسوبة ${ar(m.cw)} بدل ${ar(CONFIG.weeks)}.</p>` : ''}
    ${!own && !head ? T`<p class="hint" data-gate-why>${icon('info')} أكمل الرصد من الصف نفسه (أو يكمله معلم الشعبة)، ثم صدّر الكشف.</p>` : ''}
    <div class="stack gate-missing">${weeks}${fin}</div>
    <div class="actions"><button type="button" class="btn" data-x>إغلاق</button></div>`, { label: tr('الرصد لم يكتمل بعد') });
  sh.sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-x]')) { sh.close(); return; }
    const b = e.target.closest('[data-gate-open]');
    if (!b) return;
    sh.close();
    const v = b.dataset.gateOpen;
    const tab = v === 'fin' ? 'fin' : Number(v);
    const first = tab === 'fin' ? (m.fin[0] ? m.fin[0].idx : null) : ((m.weeks.find((x) => x.week === tab) || { students: [] }).students[0] || {}).idx;
    S.ui.selected = null; setFilter(tab === 'fin' ? 'all' : 'missing');
    if (tab === 'fin') S.ui.missingOnly = true;
    if (head) { deptOpen(c.id, { tab, scrollTo: first != null ? first : null }); return; }
    S.ui.tab[c.id] = tab;
    go('class', { id: c.id, tab, scrollTo: first != null ? first : null });
  });
  return false;
}
async function printReport(kind, c, idx, part = 'all') {
  if (!c) return;
  if (S.dirty.size) await flushSave();
  if (kind === 'grades' && OFFICIAL_PARTS.includes(part) && !officialGate(c)) return;
  let R;
  try { R = await import('./reports.js'); } catch { toast(tr('تعذّر تجهيز التقرير'), { err: true }); return; }
  const args ={ classLabel: c.label, names: c.names, data: c.data || dataOf(c.id), settings: S.settings, idx };
  const html = kind === 'attendance' ? R.attendanceReportHTML(args) : kind === 'student' ? R.studentReportHTML(args) : R.gradesReportHTML({ ...args, part });
  let css = document.getElementById('report-css');
  if (!css) { css = document.createElement('style'); css.id = 'report-css'; document.head.appendChild(css); }
  css.textContent = R.REPORT_CSS;
  let root = document.getElementById('print-root');
  if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.appendChild(root); }
  root.innerHTML = html;
  // اسم ملف PDF يميّز نوع الكشف (الشامل، الفترتان، رصد 40 + 60، الرصد النهائي، الحضور، تقرير طالب)
  const title = kind === 'attendance' ? R.reportTitle('attendance', c.label)
    : kind === 'student' ? R.reportTitle('student', `${c.names[idx]} ${c.label}`)
    : R.reportTitle(part, c.label);
  document.title = title.replace(/[\\/:*?"<>|]+/g, '_');
  let how = '';
  try {
    how = await platform.print(document.title);
    if (how === 'unsupported') toast(tr('الطباعة غير متاحة على هذا الجهاز. جرّب من الكمبيوتر أو صدّر Excel.'), { err: true, ms: 6000 });
  } catch { toast(tr('تعذّرت الطباعة على هذا الجهاز'), { err: true }); }
  // طباعة المتصفح تعيد العنوان بنفسها؛ غيرها (أندرويد/غير مدعوم/خطأ) نعيده هنا لعنوان التطبيق الأصلي
  if (how !== 'web') setTimeout(() => { document.title = platform.appTitle; }, 1500);
}

// ===== تحدي الشعب: مقارنة إيجابية بين صفوف المعلم =====
// الترتيب بالنجوم لكل طالب (عادل مهما كان عدد الطلاب)، ثم نسبة الحضور. لا درجات ولا أسماء طلاب
function challengeRows() {
  return S.classes.filter((c) => c.names.length).map((c) => {
    const d = dataOf(c.id); const n = c.names.length;
    let stars = 0; for (let i = 0; i < n; i++) stars += starCount(d, i);
    let pres = 0; let abs = 0; for (const a of attendanceSummary(d, n)) { pres += a.present; abs += a.count; }
    return { c, n, stars, per: stars / n, att: pres + abs ? pres / (pres + abs) : null };
  }).sort((a, b) => b.per - a.per || (b.att ?? -1) - (a.att ?? -1) || arCompare(a.c.label, b.c.label));
}
function showChallenge() {
  const rows = challengeRows();
  const maxPer = Math.max(0.0001, ...rows.map((r) => r.per));
  const medal = ['🥇', '🥈', '🥉'];
  const list = rows.map((r, k) => T`<li class="ch-row ${k === 0 && r.stars ? 'lead' : ''}">
      <span class="ch-medal" aria-hidden="true">${r.stars && k < 3 ? medal[k] : ar(k + 1)}</span>
      <span class="grow"><strong>${esc(r.c.label)}</strong>
        <span class="ch-bar" aria-hidden="true"><span style="inline-size:${Math.round((r.per / maxPer) * 100)}%"></span></span>
        <small class="muted num">⭐ ${r.stars ? starsN(r.stars) : tr('بدون نجوم')} ·${ar(Math.round(r.per * 10) / 10)} لكل طالب${r.att == null ? '' : T` · الحضور ${ar(Math.round(r.att * 100))}%`}</small></span>
    </li>`).join('');
  openSheet(T`<h2>⚔️ تحدي الشعب</h2>
    <p class="hint">الشعبة الأولى هي الأكثر نجوم تميّز لكل طالب — عادلة مهما كان عدد الطلاب. وعند التعادل: الأعلى حضورًا.</p>
    <ol class="ch-list">${list}</ol>
    <div class="actions"><button type="button" class="btn primary" data-x autofocus>تم</button></div>`, { wide: true, label: tr('تحدي الشعب') }).sheet.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) e.currentTarget.querySelector('.sheet-x').click(); });
}

// عدد النجوم بتمييز عربي صحيح: ١ نجمة واحدة، ٢ نجمتان، ٣–١٠ نجوم، ٠ و١١+ نجمة
function starsN(n) {
  if (n === 1) return tr('نجمة واحدة');
  if (n === 2) return tr('نجمتان');
  if (n % 100 >= 3 && n % 100 <= 10) return T`${ar(n)} نجوم`;
  return T`${ar(n)} نجمة`;
}
// ===== شهادة تقدير لطالب: سبب مقترح يعدّله المعلم، ثم طباعة =====
function certReason(c, i) {
  const d = dataOf(c.id); const n = starCount(d, i);
  if (n && isTopStar(d, c.names.length, i)) return T`لحصوله على أكثر نجوم التميّز في الصف (${starsN(n)})`;
  if (n === 1) return tr('لحصوله على نجمة تميّز واحدة');
  if (n === 2) return tr('لحصوله على نجمتين من نجوم التميّز');
  if (n % 100 >= 3 && n % 100 <= 10) return T`لحصوله على ${ar(n)} من نجوم التميّز`;
  if (n) return T`لحصوله على ${ar(n)} نجمة من نجوم التميّز`;
  const a = attendanceSummary(d, c.names.length)[i];
  if (a && a.present >= 3 && !a.count) return tr('لالتزامه بالحضور الكامل');
  return tr('لتميّزه واجتهاده ومشاركته الفعّالة');
}
function openCertificate(c, i) {
  if (!c || !(i >= 0 && i < c.names.length)) return;
  const sh = openSheet(T`<h2>🏆 شهادة تقدير</h2>
    <p><strong>${esc(c.names[i])}</strong> — ${esc(c.label)}</p>
    <div class="field"><label for="cert-reason">سبب التقدير (يظهر في الشهادة)</label><textarea id="cert-reason" class="textarea" maxlength="160" style="min-height:70px">${esc(certReason(c, i))}</textarea></div>
    <div class="actions"><button type="button" class="btn" data-x>إلغاء</button><button type="button" class="btn primary" data-cert-go>${icon('sheet')} طباعة الشهادة</button></div>`, { label: tr('شهادة تقدير') });
  sh.sheet.addEventListener('click', async (e) => {
    if (e.target.closest('[data-x]')) { sh.close(); return; }
    if (!e.target.closest('[data-cert-go]')) return;
    const reason = sh.sheet.querySelector('#cert-reason').value.replace(/\s+/g, ' ').trim();
    sh.close();
    let R;
    try { R = await import('./reports.js'); } catch { toast(tr('تعذّر تجهيز التقرير'), { err: true }); return; }
    printHTML(R, R.certificateHTML({ classLabel: c.label, name: c.names[i], reason, settings: S.settings }), T`شهادة_تقدير_${c.names[i]}`);
  });
}

function pickStudent(c, title) {
  return new Promise((resolve) => {
    let res = null;
    const s = openSheet(T`<h2>${esc(title)}</h2><div class="list" style="max-height:60vh;overflow:auto">${c.names.map((nm, i) => `<button type="button" class="list-item" data-ps="${i}"><span class="stu-num num">${ar(i + 1)}</span><span class="grow"><strong>${esc(nm)}</strong></span></button>`).join('')}</div>
      <div class="actions"><button type="button" class="btn" data-ps="">إلغاء</button></div>`, { label: title, onClose: () => resolve(res) });
    s.sheet.addEventListener('click', (e) => { const b = e.target.closest('[data-ps]'); if (!b) return; res = b.dataset.ps === '' ? null : +b.dataset.ps; s.close(); });
  });
}

// =====================================================================
// النسخ الاحتياطي والاسترجاع
// =====================================================================
function backupTip() {
  const where = platform.isIOS
    ? T`<p>نحفظ <b>نسختين</b> حتى تكون درجاتك بأمان:</p>
       <ol class="steps"><li><span class="n">${ar(1)}</span><span><b>على الجوال:</b> «حفظ في الملفات» ← <b>«على الآيفون»</b> ← «حفظ»</span></li>
       <li><span class="n">${ar(2)}</span><span><b>في iCloud:</b> «حفظ في الملفات» ← <b>«iCloud Drive»</b> ← «حفظ»</span></li></ol>
       <p class="hint">نسخة الجوال لا تخرج منه أبدًا. ونسخة iCloud في حسابك الشخصي فقط (لا يراها أحد غيرك)، وتبقى لو ضاع الجوال. إن ظهر «استبدال» فاضغطه.</p>`
    : platform.isNative
      ? T`<p>تُحفظ النسخة تلقائيًا في الجوال: <b>المستندات ← متابعة الدرجات</b>. ثم تظهر قائمة المشاركة: أرسلها أيضًا إلى <b>Google Drive</b> أو لنفسك على واتساب حتى تبقى لو ضاع الجوال.</p>`
      : T`<p>سيُحفظ ملف النسخة في مجلد التنزيلات أو تظهر قائمة المشاركة. احفظه في مكان آمن خاص بك (مثل iCloud Drive أو Google Drive) أو أرسله لنفسك.</p>`;
  return new Promise((resolve) => {
    let go = false;
    const s = openSheet(T`<h2>${icon('shield')} أين تُحفظ النسخة؟</h2>${where}
      <div class="actions"><button type="button" class="btn" data-x="0">لاحقًا</button><button type="button" class="btn primary" data-x="1" autofocus>فهمت، احفظ</button></div>`, { label: tr('النسخة الاحتياطية'), onClose: () => resolve(go) });
    s.sheet.addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (!b) return; go = b.dataset.x === '1'; s.close(); });
  });
}

async function doBackup() {
  // شرح مكان الحفظ أول مرة على الجوال فقط (على الكمبيوتر يُنزَّل الملف مباشرة)
  if (!S.meta.backupTipSeen && (platform.isIOS || platform.isAndroid)) {
    if (!(await backupTip())) return;
    S.meta.backupTipSeen = true;
    store.setMeta('backupTipSeen', true).catch(() => {});
  }
  if (S.dirty.size) await flushSave();
  const b = store.buildBackup({ classes: S.classes, settings: S.settings, data: S.grades });
  const blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
  try {
    const r = await platform.saveFile(store.backupFileName(), blob, 'application/json');
    if (r === 'cancelled') return;
    if (platform.isIOS && !platform.isNative && r === 'shared') {
      // النسخة الثانية تحتاج ضغطة جديدة (قيود آبل على المشاركة)
      const second = await confirmDialog({ title: T`النسخة 1 ✓ — الآن النسخة 2 في iCloud`, text: tr('اضغط «احفظ في iCloud» ثم اختر «حفظ في الملفات» ← «iCloud Drive» ← «حفظ».'), ok: tr('احفظ في iCloud'), cancel: tr('تخطَّ') });
      if (second) {
        const r2 = await platform.shareFile(blob, store.backupFileName(), 'application/json');
        if (r2 === 'shared') { S.meta.lastCloudBackupAt = new Date().toISOString(); await store.setMeta('lastCloudBackupAt', S.meta.lastCloudBackupAt); }
      }
    }
    S.meta.lastBackupAt = new Date().toISOString();
    await store.setMeta('lastBackupAt', S.meta.lastBackupAt);
    S.meta.changedSinceBackup = null;
    await store.setMeta('changedSinceBackup', null);
    toast(tr('حُفظت النسخة الاحتياطية ✓'));
    if (['home', 'settings'].includes(route().name)) render();
  } catch { toast(tr('تعذّر حفظ النسخة'), { err: true }); }
}

async function doRestore() {
  const file = await platform.pickFile('.json,application/json');
  if (!file) return;
  let b;
  try { b = store.parseBackup(await file.text()); } catch (e) {
    toast(e && /[؀-ۿ]/.test(e.message || '') ? e.message : tr('هذا الملف ليس نسخة احتياطية صالحة'), { err: true, ms: 5000 });
    return;
  }
  const date = b.at ? ar(new Date(b.at).toLocaleDateString('en-GB')) : tr('غير معروف');
  const nStu = b.classes.reduce((a, c) => a + c.names.length, 0);
  const ok = await confirmDialog({ title: tr('استرجاع النسخة؟'), text: T`نسخة بتاريخ ${date} فيها ${ar(b.classes.length)} صف و${students(nStu)}. ستُستبدل كل البيانات الحالية على هذا الجهاز.`, ok: tr('استرجاع واستبدال'), danger: true });
  if (!ok) return;
  await store.replaceAll({ classes: b.classes, settings: b.settings, data: b.data });
  await loadState();
  S.meta.lastBackupAt = new Date().toISOString();
  await store.setMeta('lastBackupAt', S.meta.lastBackupAt);
  applyTheme();
  go('home');
  toast(tr('اكتمل الاسترجاع ✓'));
}

async function doWipe() {
  const ok = await confirmDialog({ title: tr('حذف كل البيانات؟'), text: tr('ستُحذف كل الصفوف والدرجات والإعدادات من هذا الجهاز نهائيًا. احفظ نسخة احتياطية أولًا إن كنت تحتاجها.'), ok: tr('حذف الكل'), danger: true });
  if (!ok) return;
  await store.replaceAll({ classes: [], settings: { ...CONFIG.defaultSettings, tourDone: true }, data: {} });
  await store.setMeta('lastBackupAt', null);
  await loadState();
  applyTheme();
  go('home');
  toast(tr('حُذفت كل البيانات'));
}

// =====================================================================
// تصدير الإكسل ومشاركة البطاقة
// =====================================================================
// draft=true: «كشف متابعة — غير نهائي» (زر «تصدير Excel» في صفحة الصف) — في أي وقت، الناقص فارغ والمجاميع على المرصود.
// draft=false: الكشف الرسمي (شاشة التقارير) — لا يُصدَّر قبل اكتمال الرصد.
async function exportXlsx(id, opts) { const c = cls(id); if (c) await exportXlsxFor(c, opts); }
async function exportXlsxFor(c, { draft = false } = {}) {
  if (S.dirty.size) await flushSave();
  if (!draft && !officialGate(c)) return; // الكشف الرسمي: لا يُصدَّر قبل اكتمال الرصد
  const close = toast(tr('جارٍ تجهيز الكشف…'), { ms: 0 });
  try {
    const { buildWorkbook, exportFileName } = await import('./xlsx-export.js');
    const blob = await buildWorkbook({ classLabel: c.label, names: c.names, data: c.data || dataOf(c.id), settings: S.settings, draft });
    close();
    const r = await platform.saveFile(exportFileName(c.label, { draft }), blob, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (r !== 'cancelled') toast(draft ? tr('جاهز ✓ كشف المتابعة (غير نهائي)') : tr('جاهز ✓ كشف الإكسل'));
  } catch {
    close();
    toast(tr('تعذّر إنشاء ملف الإكسل'), { err: true });
  }
}

async function shareStudent(id, idx) {
  const c = cls(id);
  const text = studentCardText({ name: c.names[idx], classLabel: c.label, subject: S.settings.subject, teacher: S.settings.teacher, data: dataOf(id), idx });
  const r = await platform.shareText(text, tr('بطاقة الطالب'));
  if (r === 'copied') toast(tr('نُسخ نص البطاقة — الصقه في واتساب'));
  else if (r === 'failed') toast(tr('تعذّرت المشاركة'), { err: true });
}

// =====================================================================
// الشاشة ٦ — العرض على الكمبيوتر (جهة الجوال)
// =====================================================================
const L = {
  // مسح واحد: الكمبيوتر يفتح التطبيق كاملًا، ومنه «اعرض للطلاب» والرصد. (display: العرض القديم، للاختبارات فقط)
  mode: typeof window !== 'undefined' && window.__gfuDisplayMode ? 'display' : 'manage',
  room: null,             // غرفة الوسيط (المفتاح) — للرجوع التلقائي بلا مسح QR
  usedOffers: new Set(),  // رموز الكمبيوتر التي استُعملت
  link: null, state: 'idle', classId: null, scope: { kind: 'class', idx: 0 }, hideNames: false, blank: false,
  phase: 'setup', answer: null, frames: [], frameTimer: null, scanner: null, collector: null, mod: null,
};
// سجل الاتصال: أحداث الربط وأسباب الانقطاع (في الذاكرة فقط — لا أسماء ولا درجات) لتشخيص أي انقطاع
L.log = [];
function llog(ev) {
  L.log.push({ t: Date.now(), ev: String(ev) });
  if (L.log.length > 80) L.log.shift();
}
const LOG_TEXT = {
  connected: 'اتصل بالكمبيوتر', disconnected: 'انقطع', 'app-background': 'خرجت من التطبيق / قفلت الشاشة', 'app-foreground': 'رجعت للتطبيق',
  'resume-try': 'محاولة إعادة الاتصال', 'resume-offer': 'وُجد رمز الكمبيوتر — جارٍ الاتصال', 'resume-none': 'لم يُعثر على رمز الكمبيوتر بعد',
  'ice-failed': 'فشل مسار الشبكة', 'pc-failed': 'فشل الاتصال', 'channel-closed': 'أُغلقت القناة', 'transport-down': 'الشبكة غير متاحة', 'no-heartbeat': 'لا رد من الكمبيوتر',
  stopped: 'أوقفت المشاركة', restored: 'فُتح التطبيق — جارٍ الرجوع للكمبيوتر',
};
function logHTML() {
  if (!L.log.length) return '';
  const rows = L.log.slice(-30).reverse().map((e) => {
    const d = new Date(e.t);
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    const [k, why] = e.ev.split(':');
    return `<li><span class="num">${time}</span> ${esc(tr(LOG_TEXT[k] || k))}${why ? ` — ${esc(tr(LOG_TEXT[why] || why))}` : ''}</li>`;
  }).join('');
  return T`<details class="card conn-log"><summary>${icon('info')} سجل الاتصال</summary><ul>${rows}</ul><button type="button" class="btn sm" data-act="log-copy">${icon('copy')} نسخ السجل</button></details>`;
}

function defaultViewUrl() {
  if (CONFIG.viewUrl) return CONFIG.viewUrl;
  if (platform.isNative) return '';
  return new URL('view.html', location.href).href;
}
async function liveMod() { return (L.mod ||= await import('./live.js')); }

// الآيفون (الموقع): لا ربط بالـ QR — المعلم يسجّل دخوله في الكمبيوتر بنفس الحساب وكل شيء يتزامن
function siteUrl() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
function IphoneComputer() {
  const acct = C.session
    ? T`<div class="alert ok">${icon('checkCircle')}<div class="grow"><strong>حسابك جاهز: <span dir="ltr">${esc(C.session.u)}</span></strong><p style="margin:0">${tr(CLOUD_TEXT[C.state] || '')}</p></div></div>`
    : T`<button type="button" class="btn primary lg block" data-act="cloud-login">${icon('user')} سجّل دخولك أولًا</button>`;
  return T`${appbar({ title: tr('الكمبيوتر'), backBtn: false })}
  <div class="wrap stack live-page">
    <section class="live-step"><h3>${icon('cloud')} استخدم درجاتك من الكمبيوتر</h3>
      <ol class="steps">
        <li><span class="n">1</span><span>في الكمبيوتر افتح الموقع: <button type="button" class="link-btn" data-act="copy-site">${icon('copy')} نسخ الرابط</button></span></li>
        <li><span class="n">2</span><span>اضغط «تسجيل الدخول» واكتب نفس اسم المستخدم وكلمة السر.</span></li>
        <li><span class="n">3</span><span>كل تعديل يتزامن تلقائيًا بين الجوال والكمبيوتر — حتى لو قفلت الجوال.</span></li>
      </ol>
      ${acct}
    </section>
    <p class="hint" style="text-align:center">${icon('lock')} في كمبيوتر المدرسة ألغِ «تذكّرني» عند الدخول: لا يُحفظ عليه شيء.</p>
  </div>`;
}

function Live() {
  if (REMOTE) return RemotePresent();
  if (IOS_WEB && L.phase === 'setup') return IphoneComputer();
  L.scope = { kind: 'class', idx: 0 }; // العرض للصف كاملًا (تعديل طالب بعينه من داخل الصف)
  if (!L.classId || !cls(L.classId)) L.classId = (S.classes[0] || {}).id || null;
  const c = L.classId ? cls(L.classId) : null;
  const viewUrl = S.settings.viewUrl || defaultViewUrl();
  const busy = L.phase !== 'setup';
  const stateLabel = { connected: tr('متصل'), connecting: tr('جارٍ الاتصال'), disconnected: tr('انقطع الاتصال'), closed: tr('غير متصل'), idle: tr('غير متصل') }[L.state] || tr('غير متصل');
  const pill = `<span class="live-state ${L.state}" data-live-state><span class="dot"></span>${stateLabel}</span>`;

  // ١) ماذا تريد؟
  const modeCard = (v, ic, t, sub) => `<button type="button" class="mode-card ${L.mode === v ? 'on' : ''}" data-act="live-mode" data-v="${v}" aria-pressed="${L.mode === v}" ${busy && L.mode !== v ? 'disabled' : ''}>
    <span class="mode-ico">${icon(ic)}</span><span><strong>${t}</strong><small>${sub}</small></span></button>`;
  void modeCard;
  const step1 = '';

  // ٢) الإعدادات حسب الوضع
  let step2;
  if (L.mode === 'manage') {
    step2 = T`<section class="live-step"><h3><span class="step-n">${ar(1)}</span> ماذا يظهر على الكمبيوتر؟</h3>
      <ul class="hint manage-points">
        <li>تظهر صفوفك كلها على الكمبيوتر — اختر الصف الذي تريده.</li>
        <li><b>«اعرض للطلاب وارصد»</b>: جدول الدرجات على الشاشة، وترصد منه الدرجات والغياب والنجوم والملاحظات (طالب أو عدة طلاب معًا).</li>
        <li>تُظهر أو تُخفي النجوم والتنبيهات والأسماء من الشاشة نفسها. نص الملاحظات لا يظهر للطلاب أبدًا.</li>
        <li>تستطيع أيضًا إنشاء الصفوف من ملفات Excel وPDF الموجودة على الكمبيوتر.</li>
        <li>كل شيء يُحفظ في <b>جوالك</b> فقط — الكمبيوتر لا يحفظ شيئًا.</li>
      </ul></section>`;
  } else if (!S.classes.length) {
    step2 = T`<section class="live-step"><h3><span class="step-n">${ar(2)}</span> لا توجد صفوف بعد</h3>
      <p class="hint">أضف صفًا أولًا، أو اختر «أدِر التطبيق من الكمبيوتر» لإنشاء الصفوف من ملفات الكمبيوتر.</p>
      <button type="button" class="btn primary" data-act="new-class">${icon('plus')} إضافة صف</button></section>`;
  } else {
    step2 = T`<section class="live-step"><h3><span class="step-n">${ar(2)}</span> ماذا يظهر على الشاشة؟</h3>
      <div class="field"><label for="lv-class">الصف</label><select id="lv-class" class="select" data-live="class">${S.classes.map((o) => `<option value="${o.id}" ${o.id === L.classId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>
      ${c ? displayOptionsHTML(c) : ''}
    </section>`;
  }

  // ٣) الربط
  let body = '';
  if (L.phase === 'setup') {
    body = T`<p class="hint">1) افتح على الكمبيوتر: <b>شاشة العرض</b>${viewUrl ? T` — <button type="button" class="link-btn" data-act="copy-view">${icon('copy')} نسخ الرابط</button>` : ''}</p>
      <p class="hint">2) اضغط الزر وصوّر الرمز الظاهر على الكمبيوتر. يتصل الكمبيوتر بعدها تلقائيًا.</p>
      <button type="button" class="btn primary lg block" data-act="live-scan" ${L.mode === 'display' && !S.classes.length ? 'disabled' : ''}>${icon('camera')} صوّر رمز الكمبيوتر</button>
      <button type="button" class="link-btn" data-act="live-paste">ما تعمل الكاميرا؟ اكتب الرمز الظاهر في الكمبيوتر</button>`;
  } else if (L.phase === 'scan') {
    const pr = L.collector ? L.collector.progress() : { got: 0, total: 0 };
    body = T`<div class="video-box"><video playsinline muted autoplay data-live-video></video><div class="frame"></div></div>
      <p class="hint" style="text-align:center" data-scan-progress>${pr.total > 1 ? T`قرأنا ${ar(pr.got)} من ${ar(pr.total)} أجزاء… أبقِ الكاميرا على الرمز` : tr('وجّه الكاميرا إلى الرمز على شاشة الكمبيوتر')}</p>
      <button type="button" class="btn block" data-act="live-cancel">إلغاء</button>`;
  } else if (L.phase === 'connecting') {
    body = T`<div class="live-wait"><span class="spinner-lg" aria-hidden="true"></span><h3>جارٍ تجهيز الاتصال…</h3></div>`;
  } else if (L.phase === 'answer') {
    const rs = L.link && L.link.relayState;
    const failed = rs === 'failed' || rs === 'none';
    body = T`${failed
      ? T`<div class="alert warn">${icon('warn')}<div class="grow"><strong>تعذّر الإرسال — لا يوجد إنترنت</strong><p style="margin:0">الربط يحتاج إنترنت في الجوال (بيانات الجوال تكفي). شغّلها ثم اضغط «رمز جديد» في الكمبيوتر وصوّره من جديد.</p></div></div>
        <button type="button" class="btn primary block" data-act="live-scan">${icon('camera')} صوّر الرمز من جديد</button>`
      : T`<div class="live-wait"><span class="spinner-lg" aria-hidden="true"></span><h3>${rs === 'sending' ? tr('جارٍ الإرسال للكمبيوتر…') : tr('أُرسل للكمبيوتر ✓')}</h3><p class="hint">يتصل الكمبيوتر خلال ثوانٍ. أبقِ الشاشة مفتوحة.</p></div>
        ${L.slow ? T`<div class="alert warn">${icon('warn')}<div class="grow"><strong>تأخر الاتصال؟</strong><p style="margin:0">اضغط «رمز جديد» على الكمبيوتر ثم صوّره مرة ثانية. وتأكد أن الجهازين على نفس الشبكة.</p></div></div>
        <button type="button" class="btn primary block" data-act="live-scan">${icon('camera')} صوّر الرمز من جديد</button>` : ''}`}

      <button type="button" class="btn ghost block" data-act="live-stop">إلغاء</button>`;
  } else if (L.phase === 'connected') {
    body = L.mode === 'manage'
      ? T`<div class="alert ok">${icon('checkCircle')}<div class="grow"><strong>الكمبيوتر متصل</strong><p style="margin:0">اختر الصف من الكمبيوتر واعرضه للطلاب أو ارصد منه. تقدر تقفل الجوال أو تستخدمه في شي ثاني — الكمبيوتر يكمل لحاله، وأول ما ترجع للتطبيق تنتقل كل تعديلاته هنا تلقائيًا.</p></div></div>
        <button type="button" class="btn danger block lg" data-act="live-stop">${icon('power')} إيقاف الاتصال</button>`
      : T`<div class="alert ok">${icon('checkCircle')}<div class="grow"><strong>العرض يعمل الآن</strong><p style="margin:0">أي درجة ترصدها تظهر فورًا. تستطيع الخروج للواتساب مثلًا؛ عند رجوعك يعود الاتصال تلقائيًا.</p></div></div>
        ${c ? T`<button type="button" class="btn block" data-act="open-class" data-id="${c.id}">${icon('edit')} ارصد «${esc(c.label)}»</button>` : ''}
        <button type="button" class="btn ${L.blank ? 'primary' : 'soft'} lg block" data-act="live-blank">${icon(L.blank ? 'eye' : 'eyeOff')} ${L.blank ? tr('إظهار الدرجات') : tr('إخفاء الدرجات مؤقتًا')}</button>
        <button type="button" class="btn danger block" data-act="live-stop">${icon('power')} إيقاف العرض</button>`;
  } else if (L.phase === 'resuming' && resumeSlow()) {
    // مضى وقت بلا رجوع: غالبًا أُعيد تحميل صفحة الكمبيوتر (F5) فصار لها رمز جديد
    body = T`<div class="alert warn" data-testid="resume-slow">${icon('warn')}<div class="grow"><strong>لم يرجع الاتصال تلقائيًا</strong><p style="margin:0">ربما أُعيد فتح صفحة العرض في الكمبيوتر. صوّر الرمز الجديد الظاهر فيه أو اكتبه.</p></div></div>
      <button type="button" class="btn primary lg block" data-act="live-scan">${icon('camera')} صوّر الرمز الجديد</button>
      <button type="button" class="link-btn" data-act="live-paste">اكتب الرمز الظاهر في الكمبيوتر</button>
      <button type="button" class="btn ghost block" data-act="live-stop">إيقاف المشاركة</button>`;
  } else if (L.phase === 'resuming') {
    body = T`<div class="live-wait"><span class="spinner-lg" aria-hidden="true"></span><h3>جارٍ إعادة الاتصال تلقائيًا…</h3><p class="hint">لا حاجة لتصوير الرمز من جديد. إن طال الانتظار صوّر الرمز الظاهر في الكمبيوتر.</p></div>
      <button type="button" class="btn block" data-act="live-scan">${icon('camera')} صوّر رمز الكمبيوتر</button>
      <button type="button" class="link-btn" data-act="live-paste">اكتب الرمز الظاهر في الكمبيوتر</button>
      <button type="button" class="btn ghost block" data-act="live-stop">إيقاف المشاركة</button>`;
  } else if (L.phase === 'lost') {
    body = T`<div class="alert err">${icon('warn')}<div class="grow"><strong>انقطع الاتصال بالكمبيوتر</strong><p style="margin:0">قد يكون الجوال قُفل أو تغيّرت الشبكة. صوّر الرمز الظاهر في الكمبيوتر (في الشريط السفلي «اعرض الرمز»).</p></div></div>
      <button type="button" class="btn primary lg block" data-act="live-scan">${icon('refresh')} صوّر الرمز الجديد</button>
      <button type="button" class="link-btn" data-act="live-paste">اكتب الرمز الظاهر في الكمبيوتر</button>
      <button type="button" class="btn block" data-act="live-reset">رجوع</button>`;
  }
  const step3 = T`<section class="live-step"><h3><span class="step-n">${ar(L.mode === 'manage' ? 2 : 3)}</span> اربط بالكمبيوتر</h3>${body}</section>`;

  const help = T`<details class="card"><summary style="font-weight:800;cursor:pointer;min-height:44px;display:flex;align-items:center;gap:8px">${icon('wifi')} مشاكل الاتصال؟</summary>
    <ul class="hint" style="padding-inline-start:20px;line-height:2">
      <li>اجعل الجوال والكمبيوتر على نفس شبكة Wi‑Fi.</li>
      <li>بعض شبكات المدارس تمنع اتصال الأجهزة ببعضها: شغّل «نقطة الاتصال» من الجوال ووصّل الكمبيوتر بها.</li>
      <li>الدرجات تنتقل مباشرة ومشفّرة بين الجهازين، ولا تُحفظ على الكمبيوتر.</li>
      <li>إن خرجت من التطبيق يبقى العرض على الكمبيوتر، ويعود الاتصال تلقائيًا عند رجوعك (في أندرويد يبقى متصلًا ويظهر إشعار فيه «إيقاف المشاركة»).</li>
    </ul></details>${logHTML()}`;

  return `${appbar({ title: tr('العرض على الكمبيوتر'), backBtn: false, actions: pill })}
  <div class="wrap stack live-page">${step1}${step2}${step3}${help}</div>`;
}

// على الكمبيوتر (وضع الإدارة): اختيار صف لعرضها للطلاب على نفس الشاشة
function RemotePresent() {
  if (!S.classes.length) {
    return T`${appbar({ title: tr('عرض للطلاب'), backBtn: false })}<div class="wrap"><div class="empty card">${ART_EMPTY}<h2>لا توجد صفوف بعد</h2><p>أنشئ الصفوف من «الإدارة ← إنشاء صفوف من ملف».</p></div></div>`;
  }
  if (!S.ui.presentPick || !cls(S.ui.presentPick)) S.ui.presentPick = S.classes[0].id;
  const c = cls(S.ui.presentPick);
  return T`${appbar({ title: tr('عرض للطلاب'), backBtn: false })}
  <div class="wrap stack">
    <div class="field"><label for="pr-class">الصف</label><select id="pr-class" class="select" data-present-pick>${S.classes.map((o) => `<option value="${o.id}" ${o.id === c.id ? 'selected' : ''}>${esc(o.label)} — ${students(o.names.length)}</option>`).join('')}</select></div>
    ${displayOptionsHTML(c)}
    <button type="button" class="btn primary lg block" data-act="present" data-id="${c.id}">${icon('monitor')} اعرض «${esc(c.label)}» للطلاب</button>
    <p class="hint">تتحول هذه الشاشة لعرض الدرجات للطلاب (بدون ملاحظات). للرجوع اضغط «رجوع للإدارة» أسفل الشاشة.</p>
  </div>`;
}
function presentClass(id) {
  if (!REMOTE) return;
  const c = cls(id);
  if (!c) return;
  const first = S.ui.presenting !== id;
  S.ui.presenting = id;
  const o = displayOpts(c);
  const tab = S.ui.tab[id];
  window.parent.postMessage({ gfu: 'present', classId: id, first, week: first && typeof tab === 'number' ? tab : null, label: c.label, hideNames: L.hideNames, names: displayNames(c, L.hideNames), data: displayData(c), opts: { stars: o.stars, issues: o.issues, hide: L.hideNames } }, location.origin);
}

// خيارات ما يظهر على الشاشة (للجوال وللإدارة من الكمبيوتر)
function displayOpts(c) {
  const st = S.settings;
  return { stars: st.liveShowStars !== false, issues: !!st.liveShowIssues, hidden: new Set(((st.liveIssueHidden || {})[c.id]) || []) };
}
function displayOptionsHTML(c) {
  const o = displayOpts(c);
  const d = dataOf(c.id);
  const withIssues = c.names.map((_, i) => i).filter((i) => getNotes(d, i).some((n) => n.issue));
  const hiddenCount = withIssues.filter((i) => o.hidden.has(i)).length;
  return T`<div class="list opts-list">
    <label class="list-item"><span class="grow"><strong>إخفاء الأسماء</strong><small>أرقام الطلاب فقط</small></span><input type="checkbox" class="switch" data-live="hide" ${L.hideNames ? 'checked' : ''}></label>
    ${REMOTE || L.mode === 'manage' ? '' : T`<label class="list-item"><span class="grow"><strong>✏️ الرصد من الكمبيوتر</strong><small>رصد الدرجات والغياب من شاشة العرض (يُحفظ في الجوال)</small></span><input type="checkbox" class="switch" data-live-opt="liveAllowEdit" ${S.settings.liveAllowEdit !== false ? 'checked' : ''}></label>`}
    <label class="list-item"><span class="grow"><strong>⭐ نجوم التميّز</strong><small>تظهر بجانب اسم الطالب المتميز</small></span><input type="checkbox" class="switch" data-live-opt="liveShowStars" ${o.stars ? 'checked' : ''}></label>
    <label class="list-item"><span class="grow"><strong>علامات التنبيه</strong><small>العلامة فقط — نص الملاحظة لا يظهر أبدًا</small></span><input type="checkbox" class="switch" data-live-opt="liveShowIssues" ${o.issues ? 'checked' : ''}></label>
    ${o.issues ? T`<button type="button" class="list-item" data-act="issue-hide" data-id="${c.id}">${icon('eyeOff')}<span class="grow"><strong>إخفاء التنبيه عن طلاب معيّنين</strong><small>${withIssues.length ? T`${ar(withIssues.length)} لديهم تنبيه · مخفي عن ${ar(hiddenCount)}` : tr('لا توجد تنبيهات في هذا الصف')}</small></span>${icon('fwd')}</button>` : ''}
  </div>`;
}

// بيانات العرض فقط: درجات + غياب + (نجوم/❗ حسب اختيار المعلم). الملاحظات لا تخرج أبدًا.
function displayData(c, only = null) {
  const d = dataOf(c.id);
  const o = displayOpts(c);
  const pick = (obj) => {
    const out = {};
    for (const [i, val] of Object.entries(obj || {})) if (only == null || +i === only) out[i] = val;
    return out;
  };
  const out = { weeks: {}, fin: pick(d.fin), t: d.t };
  for (let w = 1; w <= ALL_WEEKS; w++) {
    const wk = (d.weeks || {})[w];
    const issue = {};
    if (o.issues) c.names.forEach((_, i) => { if ((only == null || i === only) && !o.hidden.has(i) && weekIssues(d, w, i).length) issue[i] = true; });
    if (!wk && !Object.keys(issue).length) continue;
    out.weeks[w] = { date: (wk && wk.date) || '', lesson: (wk && wk.lesson) || '', s: pick(wk && wk.s), abs: pick(wk && wk.abs), star: o.stars ? pick(wk && wk.star) : {}, issue };
  }
  return out;
}
function displayNames(c, hide, only = null) {
  return c.names.map((nm, i) => (only != null && i !== only ? '' : hide ? T`طالب ${ar(i + 1)}` : nm));
}

// ملاحظة سريعة من صف الطالب، مع خيار «❗ تنبيه هذا الأسبوع»
function quickNote(c, w, i) {
  const d = dataOf(c.id);
  const has = w ? weekIssues(d, w, i).length : 0;
  const s = openSheet(T`<h2>${icon('edit')} ملاحظة على ${esc(c.names[i])}</h2>
    <p>الملاحظات خاصة بك ولا تظهر في بطاقة ولي الأمر ولا على شاشة الطلاب.</p>
    <textarea class="textarea" style="min-height:100px" data-qn-text maxlength="500" placeholder="مثال: لم يُحضر أدواته، تحدّث أثناء الشرح، مستواه تحسّن…" autofocus></textarea>
    ${w ? T`<label class="list-item" style="border:1px solid var(--border);border-radius:14px;margin-top:8px"><span class="grow"><strong>تنبيه في الأسبوع ${ar(w)}</strong><small>تظهر علامة التنبيه عند اسمه في هذا الأسبوع</small></span><input type="checkbox" class="switch" data-qn-issue ${has ? 'checked' : ''}></label>` : ''}
    ${getNotes(d, i).length ? T`<p class="hint" style="margin-top:8px">لديه ${ar(getNotes(d, i).length)} ملاحظة سابقة — <button type="button" class="link-btn" data-qn="open">اعرضها في بطاقته</button></p>` : ''}
    <div class="actions"><button type="button" class="btn" data-qn="cancel">إلغاء</button><button type="button" class="btn primary" data-qn="save">حفظ</button></div>`, { label: tr('ملاحظة') });
  s.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-qn]');
    if (!b) return;
    const act = b.dataset.qn;
    if (act === 'cancel') return s.close();
    if (act === 'open') { s.close(); go('student', { id: c.id, idx: i, week: w }); return; }
    const text = s.sheet.querySelector('[data-qn-text]').value.trim();
    const issueBox = s.sheet.querySelector('[data-qn-issue]');
    const issue = !!(issueBox && issueBox.checked);
    if (!text && !issue && !has) { toast(tr('اكتب الملاحظة أولًا'), { err: true }); return; }
    const dn = dataOf(c.id); // البيانات الحالية (قد تتحدّث من الحساب أثناء فتح النافذة)
    if (text || (issue && !has)) addNote(dn, i, text || tr('تنبيه'), new Date(), w ? { week: w, issue } : {});
    if (has && !issue) clearWeekIssues(dn, w, i);
    markDirty(c.id);
    if (w) livePatchItems(c.id, w, i);
    s.close();
    const row = main().querySelector(`[data-stu="${i}"]`);
    if (row && row.classList.contains('srow') && w) row.outerHTML = stuRow(c, d, w, i); else softRender();
    toast(issue ? tr('حُفظ التنبيه') : tr('حُفظت الملاحظة ✓'));
  });
}

// اختيار الطلاب الذين نُخفي عنهم ❗
function showIssueHide(c) {
  const d = dataOf(c.id);
  const withIssues = c.names.map((_, i) => i).filter((i) => getNotes(d, i).some((n) => n.issue));
  if (!withIssues.length) { toast(tr('لا يوجد طلاب عليهم تنبيه في هذا الصف')); return; }
  const o = displayOpts(c);
  const s = openSheet(T`<h2>إخفاء التنبيه عن طلاب معيّنين</h2><p>الطلاب المحددون لن تظهر عندهم علامة التنبيه على الشاشة.</p>
    <div class="list" style="max-height:55vh;overflow:auto">${withIssues.map((i) => `<label class="pick"><input type="checkbox" data-ih="${i}" ${o.hidden.has(i) ? 'checked' : ''}><span class="stu-num num">${ar(i + 1)}</span><span class="grow">${esc(c.names[i])}</span></label>`).join('')}</div>
    <div class="actions"><button type="button" class="btn primary" data-x>تم</button></div>`, { label: tr('إخفاء التنبيه'), onClose: async () => {
    const list = [...s.sheet.querySelectorAll('[data-ih]:checked')].map((x) => +x.dataset.ih);
    S.settings.liveIssueHidden = { ...(S.settings.liveIssueHidden || {}), [c.id]: list };
    await saveSettingsNow();
    sendSnapshot(); if (S.ui.presenting === c.id) presentClass(c.id);
    if (route().name === 'live') render();
  } });
  s.sheet.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) s.close(); });
}

afterRender.live = () => {
  if (L.phase === 'scan') startScanner();
  if (L.phase === 'answer' && main().querySelector('[data-answer-qr]')) paintAnswerQR();
};

function setLiveState(st) {
  if (st === 'closed') { if (route().name === 'live') render(); return; }
  if (!L.link) return;
  if (st !== L.state && (st === 'connected' || st === 'disconnected')) llog(st === 'disconnected' && L.link.reason ? 'disconnected:' + L.link.reason : st);
  L.state = st;
  if (st === 'connected') {
    L.phase = 'connected';
    L.resumeT0 = 0; clearTimeout(L.resumeTimer);
    stopScanner(); stopFrames();
    sendHello();
    if (L.mode === 'manage') sendState(); else sendSnapshot();
    if (document.hidden && L.link.setAway) L.link.setAway(true);
    if (L.link && L.link.room) L.room = L.link.room;
    saveLiveRoom();
    const c0 = cls(L.classId);
    if (platform.sharingStart) platform.sharingStart(L.mode === 'manage' ? tr('متصل بالكمبيوتر — اضغط للعودة') : T`${c0 ? c0.label : tr('الصف')} — اضغط للعودة`);
    toast(tr('تم الاتصال بالكمبيوتر ✓'));
  } else if (st === 'disconnected' && (L.phase === 'connected' || L.phase === 'answer')) {
    L.phase = 'lost';
    // نحاول الرجوع تلقائيًا ونستمر بالمحاولة (في أندرويد يعمل حتى والجوال في الجيب)
    tryResume();
  }
  if (route().name === 'live') render(); else renderShareBar();
}

// تذكّر الربط على هذا الجوال فقط (مفتاح المصافحة — لا أسماء ولا درجات) حتى يرجع الاتصال تلقائيًا
// بعد إطفاء الجوال أو إغلاق التطبيق، ما دامت صفحة الكمبيوتر مفتوحة. يُمسح عند «إيقاف المشاركة».
const LIVE_KEY = 'gfu-live';
const LIVE_KEEP_MS = 12 * 60 * 60 * 1000;
function saveLiveRoom() {
  if (REMOTE || !L.room) return;
  try { localStorage.setItem(LIVE_KEY, JSON.stringify({ key: L.room.key, topic: L.room.topic, mode: L.mode, classId: L.classId, t: Date.now() })); } catch { /* تصفح خاص */ }
}
function clearLiveRoom() { try { localStorage.removeItem(LIVE_KEY); } catch { /* */ } }
function restoreLive() {
  if (REMOTE) return;
  let o = null;
  try { o = JSON.parse(localStorage.getItem(LIVE_KEY) || 'null'); } catch { o = null; }
  if (!o) return;
  if (typeof o.key !== 'string' || typeof o.topic !== 'string' || !(Date.now() - Number(o.t) < LIVE_KEEP_MS)) { clearLiveRoom(); return; }
  if (o.mode === 'display' && !cls(o.classId)) { clearLiveRoom(); return; }
  L.room = { key: o.key, topic: o.topic };
  if (o.mode === 'display' || o.mode === 'manage') L.mode = o.mode;
  if (o.classId && cls(o.classId)) L.classId = o.classId;
  L.phase = 'lost'; L.state = 'disconnected';
  llog('restored');
  tryResume();
}

// الرجوع التلقائي: نجلب رمز الكمبيوتر الجديد من الوسيط (بنفس المفتاح) ونتصل بلا مسح
// بعد ~٢٠ ثانية بلا رجوع نطلب من المعلم تصوير/كتابة الرمز الجديد (بدل «جارٍ إعادة الاتصال» بلا نهاية)
const RESUME_SLOW_MS = 20000;
function resumeSlow() { return !!L.resumeT0 && Date.now() - L.resumeT0 > RESUME_SLOW_MS; }
async function tryResume() {
  if (!L.room || L.resumeLoop || L.state === 'connected') return;
  L.resumeLoop = true;
  L.resumeT0 = Date.now();
  clearTimeout(L.resumeTimer);
  L.resumeTimer = setTimeout(() => {
    if (L.state !== 'connected' && (L.phase === 'resuming' || L.phase === 'lost')) { if (route().name === 'live') render(); else renderShareBar(); }
  }, RESUME_SLOW_MS + 300);
  const m = await liveMod();
  const t0 = Date.now();
  try {
    // نكرر المحاولة حتى يعود الاتصال (٣٠ دقيقة كحد أقصى) — لا ننتظر رجوع المعلم للتطبيق
    while (L.room && L.state !== 'connected' && (L.phase === 'lost' || L.phase === 'resuming') && Date.now() - t0 < 30 * 60 * 1000) {
      L.phase = 'resuming';
      if (route().name === 'live') render(); else renderShareBar();
      llog('resume-try');
      const ac = new AbortController();
      L.resumeAbort = ac;
      const code = await m.fetchLatestOffer(L.room, L.usedOffers, { timeoutMs: 15000, signal: ac.signal });
      if (L.phase !== 'resuming') return; // أُلغي
      if (code) {
        llog('resume-offer');
        await startLiveFromCode(code);
        // ننتظر الاتصال؛ إن لم يتم (رد لم يصل للوسيط مثلًا) نعيد المحاولة بنفس الرمز
        const t1 = Date.now();
        while (L.room && L.state !== 'connected' && Date.now() - t1 < 20000 && (L.phase === 'answer' || L.phase === 'connecting')) await new Promise((res) => setTimeout(res, 500));
        if (L.state === 'connected' || !L.room || L.phase === 'setup') return;
        L.usedOffers.delete(code);
        llog('resume-none');
        L.phase = 'lost';
        continue;
      }
      llog('resume-none');
      L.phase = 'lost';
      if (route().name === 'live') render(); else renderShareBar();
      await new Promise((res) => setTimeout(res, document.hidden ? 6000 : 2500));
    }
  } finally { L.resumeLoop = false; }
}
// أندرويد: النظام يخبرنا بالخروج من التطبيق والرجوع إليه (الصفحة تبقى «ظاهرة» عمدًا حتى لا يتوقف الاتصال)
function onAppActive(active) {
  llog(active ? 'app-foreground' : 'app-background');
  if (L.link && L.state === 'connected' && L.link.setAway) L.link.setAway(!active);
  if (active && L.phase === 'lost') tryResume();
  else if (active && L.phase === 'connected' && L.link && L.link.transportDown && L.link.transportDown()) { L.phase = 'lost'; L.state = 'disconnected'; tryResume(); }
}
if (platform.isNative && !REMOTE) {
  try { const A = platform.plugin('App'); if (A) A.addListener('appStateChange', (s) => onAppActive(!!(s && s.isActive))); } catch { /* */ }
}
document.addEventListener('visibilitychange', () => {
  if (REMOTE || platform.isNative) return; // أندرويد: appStateChange أعلاه
  onAppActive(!document.hidden);
});
// إيقاف من إشعار أندرويد
window.__gfuStopSharing = () => { liveStop(); render(); toast(tr('أُوقفت المشاركة')); };

async function startLiveFromCode(code) {
  const m = await liveMod();
  L.phase = 'connecting';
  if (route().name === 'live') render();
  try {
    if (L.link) L.link.stop();
    L.link = new m.PhoneLink({
      iceServers: m.iceServersFrom(S.settings), onState: setLiveState,
      onWant: () => { sendHello(); if (L.mode === 'manage') sendState(); else sendSnapshot(); },
      // يقبل الجوال تعديلات الكمبيوتر فقط في وضع الإدارة الذي اختاره المعلم بنفسه
      // وضع الإدارة: كل التعديلات. وضع العرض: الرصد فقط (درجات/غياب/نجمة) إن سمح المعلم
      acceptData: () => L.state === 'connected' && (L.mode === 'manage' || displayEditAllowed()),
      onData: (msg) => {
        if (msg.type === 'edit' && L.mode === 'display') applyDisplayEdit(msg);
        else if (msg.type !== 'edit' && L.mode === 'manage') applyRemoteOp(msg);
        else if (L.link) L.link.droppedCount++; // نوع غير مسموح في هذا الوضع: يُرفض
      },
    });
    L.state = 'connecting';
    L.usedOffers.add(code);
    L.answer = await L.link.acceptOffer(code);
    if (L.link.relaySent) L.link.relaySent.then(() => { if (route().name === 'live' && L.phase === 'answer') render(); }).catch(() => {});
    // رموز صغيرة متتابعة بمربعات كبيرة: أسهل بكثير لكاميرا الكمبيوتر من رمز واحد كثيف
    L.frames = m.splitFrames(L.answer, 110);
    L.phase = 'answer';
    L.slow = false;
    clearTimeout(L.slowTimer);
    L.slowTimer = setTimeout(() => { if (L.phase === 'answer' && L.state !== 'connected') { L.slow = true; if (route().name === 'live') render(); } }, 12000);
  } catch (e) {
    stopScanner();
    L.phase = 'setup'; L.state = 'idle';
    toast(e && /[؀-ۿ]/.test(e.message || '') ? e.message : tr('الرمز غير صالح. أنشئ رمزًا جديدًا على الكمبيوتر.'), { err: true, ms: 5000 });
  }
  if (route().name === 'live') render();
}

async function startScanner() {
  const video = main().querySelector('[data-live-video]');
  if (!video || (L.scanner && L.scanner.running)) return;
  stopScanner(); // كاميرا مُبقاة من محاولة سابقة
  const m = await liveMod();
  L.collector = new m.FrameCollector();
  L.scanner = new m.QrScanner(video, (text) => {
    const full = L.collector.push(text);
    const prog = main().querySelector('[data-scan-progress]');
    const pr = L.collector.progress();
    if (prog && pr.total > 1) prog.textContent = T`قرأنا ${ar(pr.got)} من ${ar(pr.total)} أجزاء… أبقِ الكاميرا على الرمز`;
    if (full) {
      haptic('success');
      // نُبقي الكاميرا شغالة أثناء الاتصال (شرط في آيفون ليصل الكمبيوتر إلى الجوال مباشرة)، وتُغلق عند الاتصال أو بعد دقيقة
      L.scanner.pause();
      clearTimeout(L.camTimer);
      L.camTimer = setTimeout(() => { if (L.scanner && !L.scanner.running) stopScanner(); }, 60000);
      startLiveFromCode(full);
    }
  });
  try {
    await L.scanner.start('environment');
  } catch (e) {
    stopScanner();
    L.phase = 'setup';
    render();
    const msg = e && e.code === 'denied'
      ? (platform.isIOS ? tr('رُفض إذن الكاميرا. فعّله من: الإعدادات ← Safari ← الكاميرا ← سماح، ثم أعد المحاولة.') : tr('رُفض إذن الكاميرا. فعّله من إعدادات الجهاز ← التطبيقات ← الأذونات ← الكاميرا.'))
      : e && e.code === 'notfound' ? tr('لا توجد كاميرا متاحة. اضغط «اكتب الرمز الظاهر في الكمبيوتر».')
        : e && e.code === 'insecure' ? tr('الكاميرا تحتاج رابطًا آمنًا (https).') : tr('تعذّر فتح الكاميرا. اضغط «اكتب الرمز الظاهر في الكمبيوتر».');
    toast(msg, { err: true, ms: 7000 });
  }
}
function stopScanner() { clearTimeout(L.camTimer); if (L.scanner) { L.scanner.stop(); L.scanner = null; } }

async function paintAnswerQR() {
  const m = await liveMod();
  const canvas = main().querySelector('[data-answer-qr]');
  if (!canvas) return;
  stopFrames();
  let i = 0;
  const label = main().querySelector('[data-frame-label]');
  const paint = () => {
    const cv = main().querySelector('[data-answer-qr]');
    if (!cv) return stopFrames();
    m.renderQR(cv, L.frames[i], { size: 720, ec: 'L' });
    if (label) label.textContent = L.frames.length > 1 ? T`جزء ${ar(i + 1)} من ${ar(L.frames.length)} — يتبدّل تلقائيًا` : '';
    i = (i + 1) % L.frames.length;
  };
  paint();
  if (L.frames.length > 1) L.frameTimer = setInterval(paint, 1100);
}
function stopFrames() { clearInterval(L.frameTimer); L.frameTimer = null; }

function liveSend(msg) {
  if (L.link && L.state === 'connected') { try { L.link.send({ v: 1, ...msg }); } catch { /* تجاهل */ } }
}
function sendHello() {
  const c = cls(L.classId);
  liveSend({ type: 'hello', lang: lang(), mode: L.mode, allowEdit: displayEditAllowed(), showIssues: !!S.settings.liveShowIssues, teacher: S.settings.teacher, subject: S.settings.subject, classLabel: L.mode === 'manage' ? '' : (c ? c.label : ''), criteria: CRIT.map((x) => x.label), slots: SLOT_OF, weights: WEIGHTS, finals: FINS.map((f) => ({ label: f.label, max: f.max })) });
}
function sendSnapshot() {
  if (L.mode === 'manage') return;
  const c = cls(L.classId);
  if (!c) return;
  const only = L.scope.kind === 'student' ? L.scope.idx : null;
  liveSend({ type: 'snapshot', scope: { ...L.scope }, hideNames: L.hideNames, names: displayNames(c, L.hideNames, only), data: displayData(c, only) });
}
// وضع العرض: هل يُسمح للمعلم بالرصد من شاشة الكمبيوتر؟
function displayEditAllowed() {
  return L.mode === 'display' && S.settings.liveAllowEdit !== false && L.scope.kind === 'class' && !!cls(L.classId);
}
// رصد من شاشة العرض: درجة بند، كامل، غياب، نجمة، درجة نهائية — للصف المعروض فقط
function applyDisplayEdit(m) {
  if (!displayEditAllowed()) return;
  const c = cls(L.classId);
  const res = applyEditOp(c, m);
  if (!res) return;
  const ack = typeof m.oid === 'number' || typeof m.oid === 'string' ? String(m.oid).slice(0, 20) : undefined;
  markDirty(c.id);
  if (res.kind === 'fin') livePatchFin(c.id, res.i, ack);
  else if (res.kind === 'items') livePatchItems(c.id, res.w, res.i, ack);
  softRender();
}
// يطبّق تعديلًا واحدًا (درجة/كامل/غياب/نجمة/ملاحظة/نهائي) على بيانات الصف. يرجع ما تغيّر أو null
function applyEditOp(c, m) {
  const d = dataOf(c.id);
  const i = Number(m.idx);
  if (!Number.isInteger(i) || i < 0 || i >= c.names.length) return null;
  const w = Number(m.week);
  const okWeek = Number.isInteger(w) && w >= 1 && w <= ALL_WEEKS;
  if (m.kind === 'item' && okWeek) {
    // k = خانة التخزين [b, t, a, p] (نفس ترقيم شاشات العرض القديمة) → البند الظاهر؛ «الأدوات» المحذوفة تُرفض
    const k = SLOT_OF.indexOf(Number(m.k));
    if (!(k >= 0 && k < ITEMS)) return null;
    const res = m.value == null ? { ok: true, value: null } : parseScore(String(m.value), CONFIG.itemMax);
    if (!res.ok) return null;
    setItem(d, w, i, k, res.value);
  } else if (m.kind === 'full' && okWeek) {
    for (let k = 0; k < ITEMS; k++) setItem(d, w, i, k, CONFIG.itemMax);
  } else if (m.kind === 'absent' && okWeek) {
    setAbsent(d, w, i, m.on === true);
  } else if (m.kind === 'star' && okWeek) {
    setStar(d, w, i, m.on === true);
  } else if (m.kind === 'note') {
    const text = typeof m.text === 'string' ? m.text.trim().slice(0, 500) : '';
    const issue = m.issue === true && okWeek;
    if (!text && !issue) return null;
    addNote(d, i, text || tr('تنبيه'), new Date(), okWeek ? { week: w, issue } : {});
    if (!okWeek) return { kind: 'note', i };
  } else if (m.kind === 'issue-off' && okWeek) {
    clearWeekIssues(d, w, i);
  } else if (m.kind === 'fin') {
    const k = Number(m.k);
    if (!(k >= 0 && k < FINS.length)) return null;
    const res = m.value == null ? { ok: true, value: null } : parseScore(String(m.value), FINS[k].max);
    if (!res.ok) return null;
    setFin(d, i, k, res.value);
    return { kind: 'fin', i };
  } else return null;
  return { kind: 'items', w, i };
}
// الكمبيوتر (الإدارة): رصد من شاشة «عرض للطلاب» — يُحفظ في الجوال عبر الحفظ العادي
function presentEdit(m) {
  if (!REMOTE || !S.ui.presenting) return;
  const c = cls(S.ui.presenting);
  if (!c || !applyEditOp(c, m)) return;
  markDirty(c.id);
  softRender();
  presentClass(c.id);
}
// الكمبيوتر: إظهار/إخفاء النجوم والتنبيهات والأسماء من شاشة العرض نفسها
function presentOpt(key, on) {
  if (!REMOTE || !S.ui.presenting) return;
  if (key === 'hide') L.hideNames = !!on;
  else if (key === 'liveShowStars' || key === 'liveShowIssues') { S.settings[key] = !!on; saveSettingsNow(); }
  else return;
  presentClass(S.ui.presenting);
  softRender();
}

// وضع الإدارة: نسخة كاملة لتطبيق الكمبيوتر (في ذاكرته فقط)
function sendState() {
  if (S.dirty.size) flushSave();
  liveSend({ type: 'state', classes: S.classes, grades: S.grades, settings: pickTeacher(S.settings), lastBackupAt: S.meta.lastBackupAt || null });
}
function manageSend(msg) {
  if (L.mode === 'manage' && L.state === 'connected' && !L.applyingRemote) liveSend(msg);
}
// تعديل وصل من الكمبيوتر (يُقبل فقط في وضع الإدارة الذي فعّله المعلم من جواله)
async function applyRemoteOp(m) {
  if (L.mode !== 'manage') return;
  L.applyingRemote = true;
  try {
    if (m.type === 'put-classes' && Array.isArray(m.classes)) {
      const clean = m.classes.filter((c) => c && typeof c.id === 'string' && c.id.length < 40 && typeof c.label === 'string' && Array.isArray(c.names))
        .slice(0, 100).map((c) => ({ id: c.id, label: c.label.slice(0, 100), names: c.names.slice(0, MAX_STUDENTS).map((x) => String(x ?? '').slice(0, 120)), ...soloOf(cls(c.id)) })); // «خاص» يبقى كما هو في الجوال
      const ids = new Set(clean.map((c) => c.id));
      for (const id of Object.keys(S.grades)) if (!ids.has(id)) { delete S.grades[id]; await localStore.deleteGrades(id); }
      for (const c of clean) if (!S.grades[c.id]) { S.grades[c.id] = emptyClassData(); await localStore.saveGrades(c.id, S.grades[c.id]); }
      S.classes = clean;
      await localStore.saveClasses(S.classes);
      L.applyingRemote = false; autoPlans(); L.applyingRemote = true;
    } else if (m.type === 'put-grades' && typeof m.id === 'string' && cls(m.id)) {
      S.grades[m.id] = localStore.sanitizeClassData(m.data);
      await localStore.saveGrades(m.id, S.grades[m.id]);
    } else if (m.type === 'del-grades' && typeof m.id === 'string') {
      delete S.grades[m.id]; await localStore.deleteGrades(m.id);
    } else if (m.type === 'put-settings' && m.settings) {
      Object.assign(S.settings, pickTeacher(m.settings));
      await localStore.saveSettings(S.settings);
    } else return;
    noteChange();
    setSaveState('saved');
    if (route().name !== 'live') softRender();
  } finally { L.applyingRemote = false; }
}
function livePatchItems(classId, w, i, ack) {
  if (L.mode === 'manage' || L.classId !== classId || L.state !== 'connected') return;
  if (L.scope.kind === 'student' && L.scope.idx !== i) return;
  const c = cls(classId); const o = displayOpts(c); const d = dataOf(classId);
  // values = مصفوفة التخزين كاملة [b, t, a, p] (الأدوات null) — نفس شكل الرسائل القديمة فلا تختلط البنود
  liveSend({ type: 'patch', kind: 'items', week: w, idx: i, values: getSlots(d, w, i), absent: isAbsent(d, w, i), star: o.stars && isStar(d, w, i), starRaw: isStar(d, w, i), issue: o.issues && !o.hidden.has(i) && weekIssues(d, w, i).length > 0, ack });
}
function livePatchFin(classId, i, ack) {
  if (L.mode === 'manage' || L.classId !== classId || L.state !== 'connected') return;
  if (L.scope.kind === 'student' && L.scope.idx !== i) return;
  liveSend({ type: 'patch', kind: 'fin', idx: i, values: getFin(dataOf(classId), i), ack });
}
function livePatchMeta(classId, w) {
  if (L.mode === 'manage' || L.classId !== classId || L.state !== 'connected') return;
  const m = getWeekMeta(dataOf(classId), w);
  liveSend({ type: 'patch', kind: 'meta', week: w, date: m.date, lesson: m.lesson });
}
function liveResync(classId) { if (L.mode !== 'manage' && L.classId === classId && L.state === 'connected') { sendHello(); sendSnapshot(); } }
function liveStop() {
  const link = L.link;
  L.link = null;
  L.room = null; L.usedOffers = new Set();
  clearLiveRoom();
  if (L.resumeAbort) { L.resumeAbort.abort(); L.resumeAbort = null; }
  L.resumeT0 = 0; clearTimeout(L.resumeTimer);
  if (link) llog('stopped');
  if (platform.sharingStop) platform.sharingStop();
  L.state = 'idle'; L.phase = 'setup'; L.blank = false;
  if (link) { try { link.stop(); } catch { /* */ } }
  stopScanner(); stopFrames();
  liveMod().then((m) => m.wakeLock(false));
}

// =====================================================================
// معالجات الأحداث (تفويض)
// =====================================================================
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  if (el.closest('#overlay-root') && !el.closest('.sheet')) return;
  const act = el.dataset.act;
  const r = route();
  const p = r.p;
  // آخر نشاط (لرئيس القسم في «المتصلون الآن»): رصد غياب / درجات / نجوم / ملاحظات
  const KIND = { absent: 'absent', full: 'grades', chip: 'grades', other: 'grades', star: 'star', 'note-add': 'notes', 'bulk-fill': 'grades' };
  if (KIND[act] && (r.name === 'class' || r.name === 'student') && cls(p.id)) { C.lastKind = { kind: KIND[act], cls: cls(p.id).label, at: Date.now() }; setTimeout(() => sendPresence(), 0); }
  switch (act) {
    case 'nav': if (route().name !== el.dataset.to || S.stack.length > 1) go(el.dataset.to); break;
    case 'back': back(); break;
    case 'go': go(el.dataset.to, el.dataset.id ? { id: el.dataset.id } : {}); break;
    case 'new-class': go('editor', {}); break;
    case 'import-classes': importClassesFromFile(); break;
    case 'delete-class-id': deleteClass(el.dataset.id); break;
    case 'delete-pick': { const c = await pickClass(tr('أي صف تريد حذفه؟')); if (c) deleteClass(c.id); break; }
    case 'handover-pick': { const c = await pickClass(tr('أي صف تريد تسليمه؟')); if (c) doHandover(c); break; }
    case 'handover': doHandover(cls(el.dataset.id)); break;
    case 'move-class': { const c = cls(el.dataset.id); if (c && secKey(c)) await moveClassTo(secKey(c), c); break; }
    case 'transfer-cloud': await moveStudentsToSection(p); break;
    case 'dept-assign': await moveClassTo(el.dataset.k, shareOwn().get(el.dataset.k) || null); break;
    case 'dept-release': { const ok = await confirmDialog({ title: tr('تحرير الشعبة؟'), text: tr('تصبح متاحة لأي معلم يختارها، وتبقى بياناتها كما هي.'), ok: tr('تحرير') }); if (ok) { releaseSection(el.dataset.k, 'free'); render(); } break; }
    case 'transfer-pick': { const c = await pickClass(tr('نقل طلاب من أي صف؟')); if (c) go('transferOut', { id: c.id }); break; }
    case 'report-grades': pickGradesReport(cls(el.dataset.id)); break;
    case 'report-attendance': printReport('attendance', cls(el.dataset.id)); break;
    case 'report-student': {
      const c = cls(el.dataset.id);
      if (!c || !c.names.length) { toast(tr('لا يوجد طلاب في هذا الصف')); break; }
      const i = await pickStudent(c, tr('تقرير أي طالب؟'));
      if (i != null) printReport('student', c, i);
      break;
    }
    case 'print-student': printReport('student', cls(el.dataset.id), +el.dataset.idx); break;
    case 'report-4060': pick4060(cls(el.dataset.id)); break;
    case 'cert-student': openCertificate(cls(el.dataset.id), +el.dataset.idx); break;
    case 'challenge': showChallenge(); break;
    case 'open-class': S.ui.selected = null; setFilter('all'); go('class', { id: el.dataset.id }); break;
    case 'resume': {
      e.stopPropagation();
      const c = cls(el.dataset.id); const d = dataOf(c.id);
      const tab = firstIncompleteWeek(d, c.names.length);
      const first = tab === 'fin' ? c.names.findIndex((_, i) => getFin(d, i).some((v) => v == null)) : c.names.findIndex((_, i) => !studentComplete(d, tab, i));
      S.ui.tab[c.id] = tab; S.ui.selected = null; setFilter('all');
      go('class', { id: c.id, tab, scrollTo: first >= 0 ? first : null });
      break;
    }
    case 'edit-class': e.stopPropagation(); go('editor', { id: el.dataset.id }); break;
    case 'add-student': e.stopPropagation(); openAddStudent(cls(el.dataset.id)); break;
    case 'del-student': deleteStudent(cls(el.dataset.id), Number(el.dataset.idx)); break;
    case 'tab': {
      S.ui.undo = null;
      p.tab = el.dataset.tab === 'fin' ? 'fin' : +el.dataset.tab;
      S.ui.tab[p.id] = p.tab; S.ui.search = '';
      p.painted = true;
      render();
      break;
    }
    case 'missing': setFilter(el.checked ? 'missing' : 'all'); rerenderList(); break;
    case 'filter': setFilter(S.ui.filter === el.dataset.f ? 'all' : el.dataset.f); rerenderList(); break;
    case 'fscope': S.ui.fscope = el.dataset.s === 'all' ? 'all' : 'week'; rerenderList(); break;
    case 'filter-share': shareFilter(cls(p.id), p.tab); break;
    case 'filter-sheet': openFilterSheet(cls(p.id), p.tab); break;
    case 'cloud-login': openCloudLogin(); break;
    case 'cloud-account': openAccountSheet(false); break;
    case 'school-grade': go('school', { grade: el.dataset.g, pick: new Set() }); break; // صفحة مستقلة: «رجوع» يعيد لاختيار الصف
    case 'school-save': saveSchoolPick(p); break;
    case 'school-import': importSchoolFile(); break;
    case 'school-reload': loadSchoolRoster().then((r) => { if (!r) toast(tr('القوائم غير موجودة في الخادم بعد.'), { err: true }); }); break;
    case 'new-class-manual': go('editor', { manual: true }); break;
    case 'show-paste': p.showPaste = true; render(); setTimeout(() => { const t = main().querySelector('[data-paste]'); if (t) t.focus(); }, 30); break;
    case 'copy-site': if (await platform.copyText(siteUrl())) toast(tr('نُسخ الرابط ✓')); break;
    case 'cloud-logout': cloudLogout(); break;
    case 'cloud-sync': if (C.sync) { C.sync.pull(); C.sync.flushSoon(10); toast(tr('جارٍ المزامنة…')); } break;
    case 'side-toggle':
      S.ui.sideHidden = !S.ui.sideHidden; setDeskPref('gfu-side', S.ui.sideHidden);
      // الفلتر يعيش في اللوحة: إخفاؤها يلغيه (لا تبقى القائمة مفلترة بلا أي إشارة)
      if (S.ui.sideHidden && ((S.ui.filter || 'all') !== 'all' || S.ui.missingOnly)) { setFilter('all'); toast(tr('أُلغي فلتر الطلاب — أظهر لوحة الأدوات لاستعماله')); }
      render(); break;
    case 'school-code': if (C.session) openSchoolCodeSheet(); break;
    case 'dept': if (C.session) openDeptSheet(C.dept === ''); break;
    case 'dept-open': await deptOpen(el.dataset.k); break;
    case 'dept-sec': deptSecSheet(el.dataset.k); break;
    case 'dept-tab': S.ui.deptTab = el.dataset.v; if (el.dataset.v === 'teachers') C.headAcc = null; render(); break;
    case 'acc-toggle': await toggleAccount(el.dataset.u, el.dataset.v === '1'); break;
    case 'pick-resetter': pickResetter(); break;
    case 'reset-pass': await openResetSheet(); break;
    case 'dept-away': await setAway(el.dataset.n, el.dataset.v === '1'); break;
    case 'dept-report': await deptReport(); break;
    case 'dept-sec-report': await deptSectionReport(); break;
    case 'dept-sec-excel': { const x = await deptPickSection(tr('كشف أي شعبة؟')); if (x) await exportXlsxFor(virtualClass(x)); break; }
    case 'no-account': S.meta.noAccount = true; await store.setMeta('noAccount', true).catch(() => {}); S.stack = [{ name: 'home', p: {} }]; render(); break;
    case 'notif': openNotif(); break;
    case 'day-view': S.ui.dayView = el.dataset.v === 'today' ? 'today' : 'next'; render(); break;
    case 'sub-absent': openSubSheet('absent'); break;
    case 'sub-urgent': openSubSheet('urgent'); break;
    case 'sub-accept': await acceptSub(el.dataset.id); break;
    case 'sub-decline': declineSub(el.dataset.id); break;
    case 'sub-cancel': await cancelSub(el.dataset.id); break;
    case 'sub-reopen': reopenSub(el.dataset.id); break;
    case 'sub-withdraw': await withdrawSub(el.dataset.id); break;
    case 'host-full': hostCmd('full'); break;
    case 'host-disconnect': hostCmd('disconnect'); break;
    case 'rail-toggle': setDeskPref('gfu-rail', !deskPref('gfu-rail')); renderNav(); break;
    case 'undo-bulk': if (S.ui.undo) S.ui.undo.fn(); break;
    case 'quick-note': quickNote(cls(p.id), typeof p.tab === 'number' ? p.tab : null, +el.dataset.idx); break;
    case 'star': {
      const c = cls(p.id); const w = p.tab; const i = +el.dataset.idx; const d = dataOf(c.id);
      const on = !isStar(d, w, i);
      const topBefore = [...topStars(d, c.names.length)].join();
      setStar(d, w, i, on);
      const topNow = topStars(d, c.names.length);
      const cupMoved = topBefore !== [...topNow].join();
      markDirty(c.id); livePatchItems(c.id, w, i); haptic(on ? 'success' : 'light');
      { const row = main().querySelector(`[data-stu="${i}"]`); if (row && (row.tagName === 'TR' || cupMoved)) rerenderList(); else if (row) row.outerHTML = stuRow(c, d, w, i); }
      if (on && cupMoved && topNow.has(i) && topNow.size === 1) toast(T`🏆 ${c.names[i].split(' ')[0]}: صار الأكثر نجومًا!`);
      else if (on && cupMoved && topNow.has(i)) toast(T`🏆 ${c.names[i].split(' ')[0]}: تعادل على الأكثر نجومًا!`);
      else if (on) toast(T`⭐ ${c.names[i].split(' ')[0]}: نجمة تميّز في الأسبوع ${ar(w)}`);
      break;
    }
    case 'absent': {
      const c = cls(p.id); const w = p.tab; const i = +el.dataset.idx; const d = dataOf(c.id);
      const on = !isAbsent(d, w, i);
      const wasDone = studentComplete(d, w, i);
      const prev = setAbsent(d, w, i, on);
      markDirty(c.id); livePatchItems(c.id, w, i); haptic(on ? 'error' : 'light');
      const row = main().querySelector(`[data-stu="${i}"]`);
      if (row && row.tagName === 'TR') rerenderList(); else if (row) row.outerHTML = stuRow(c, d, w, i);
      refreshStudent(c, w, i);
      if (on) {
        toast(T`${c.names[i].split(' ')[0]}: غائب (لا يُحسب عليه)`, { ms: 10000, action: { label: tr('تراجع'), fn: () => {
          setAbsent(d, w, i, false); prev.forEach((v, k) => setItem(d, w, i, k, v));
          markDirty(c.id); livePatchItems(c.id, w, i);
          if (route().name === 'class') repaintRow(c, w, i);
        } } });
        if (!wasDone) { advanceFrom(c, w, i); hideIfMissingOnly(i); }
      }
      break;
    }
    case 'note-add': {
      const c = cls(el.dataset.id); const i = +el.dataset.idx;
      const ta = document.querySelector(`[data-note-input="${i}"]`);
      const text = (ta && ta.value || '').trim();
      if (!text) { toast(tr('اكتب الملاحظة أولًا'), { err: true }); break; }
      const iss = document.querySelector(`[data-note-issue="${i}"]`);
      addNote(dataOf(c.id), i, text, new Date(), iss ? { week: +iss.dataset.week, issue: iss.checked } : {});
      markDirty(c.id);
      toast(tr('أُضيفت الملاحظة ✓'));
      if (route().name === 'student') render(); else refreshAside();
      break;
    }
    case 'note-del': {
      const c = cls(el.dataset.id); const i = +el.dataset.idx;
      const ok = await confirmDialog({ title: tr('حذف الملاحظة؟'), ok: tr('حذف'), danger: true });
      if (!ok) break;
      deleteNote(dataOf(c.id), i, el.dataset.t); markDirty(c.id);
      if (route().name === 'student') render(); else refreshAside();
      break;
    }
    case 'missing-toggle': setFilter(S.ui.missingOnly ? 'all' : 'missing'); rerenderList(); break;
    case 'box': (ND_M ? ndmPicker : openPicker)(cls(p.id), p.tab, +el.dataset.idx, +el.dataset.k); break;
    case 'fin-box': {
      const c = cls(p.id); const i = +el.dataset.idx; const k = +el.dataset.k;
      const res = await keypad({ title: `${FINS[k].label} — ${c.names[i]}`, max: FINS[k].max, value: getFin(dataOf(c.id), i)[k] });
      if (!res) break;
      const wasDone = finDone(dataOf(c.id), i);
      setFin(dataOf(c.id), i, k, res.value);
      markDirty(c.id); livePatchFin(c.id, i); haptic('light');
      refreshStudent(c, 'fin', i, { rerenderInputs: true });
      if (!wasDone && finDone(dataOf(c.id), i)) hideIfMissingOnly(i, () => finDone(dataOf(c.id), i));
      break;
    }
    case 'week-step': {
      const order = [...Array(ALL_WEEKS).keys()].map((x) => x + 1).concat(['fin']);
      const j = order.indexOf(p.tab) + +el.dataset.dir;
      if (j >= 0 && j < order.length) { S.ui.undo = null; p.tab = order[j]; S.ui.tab[p.id] = p.tab; S.ui.search = ''; p.painted = true; render({ scrollTop: true }); }
      break;
    }
    case 'week-pick': showWeekPicker(p); break;
    case 'week-tools': showWeekTools(p); break;
    case 'class-menu': showClassMenu(p); break;
    case 'open-student': {
      const idx = +el.dataset.idx;
      if (ND_M && !WIDE.matches && r.name === 'class') ndmStuSheet(cls(p.id), idx, p.tab);
      else if (ND && WIDE.matches && r.name === 'class') openStuSheet(cls(p.id), idx, p.tab);
      else if (ASIDE.matches && r.name === 'class' && !S.ui.sideHidden) { S.ui.selected = { id: p.id, idx }; refreshAside(); revealAside(); }
      else go('student', { id: p.id, idx, week: typeof p.tab === 'number' ? p.tab : null });
      break;
    }
    case 'close-aside': S.ui.selected = null; refreshAside(); break;
    case 'stu-nav': { const c = cls(p.id); const j = p.idx + +el.dataset.dir; if (j >= 0 && j < c.names.length) { p.idx = j; render({ scrollTop: true }); } break; }
    case 'share-student': shareStudent(el.dataset.id, +el.dataset.idx); break;
    case 'chip': case 'full': case 'other': await onScoreAction(act, el, p); break;
    case 'fill': quickFill(p, el.dataset.k); break;
    // التصميم الجديد (شاشة الصف على الكمبيوتر)
    case 'nd-menu': ndMenu(el.dataset.m); break;
    case 'lesson-edit': ndLessonEdit(p); break;
    case 'nd-present': ndAllPresent(p); break;
    case 'nd-clear': ndClearWeek(p); break;
    case 'nd-stu-full': go('student', { id: p.id, idx: +el.dataset.idx, week: typeof p.tab === 'number' ? p.tab : null }); break;
    case 'fill-fin': quickFillFin(p, el.dataset.k); break;
    case 'random-pick': openRandomPick(p); break;
    case 'today': {
      const d = new Date();
      const v = ar(`${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`);
      setWeekMeta(dataOf(p.id), p.tab, 'date', v);
      const inp = document.querySelector('[data-meta="date"]'); if (inp) inp.value = v;
      markDirty(p.id); livePatchMeta(p.id, p.tab); haptic('light');
      toast(tr('أُضيف تاريخ اليوم'));
      break;
    }
    case 'export-xlsx': exportXlsx(el.dataset.id, { draft: true }); break; // صفحة الصف: «متابعة» دائمًا
    case 'export-xlsx-official': exportXlsx(el.dataset.id); break;       // شاشة التقارير: الرسمي (بعد اكتمال الرصد)
    case 'go-live': if (L.classId !== el.dataset.id) { L.classId = el.dataset.id; L.scope = { kind: 'class', idx: 0 }; liveResync(L.classId); } go('live'); break;
    case 'backup': doBackup(); break;
    case 'restore': doRestore(); break;
    case 'wipe': doWipe(); break;
    case 'tour': showTour(); break;
    case 'update-check': checkForUpdate(); break;
    case 'report-class-pick': pickClassSheet(S.ui.reportClass, (id) => { S.ui.reportClass = id; render(); }); break;
    case 'update-now': applyUpdate(); break;
    case 'dismiss-guide': try { sessionStorage.setItem('iosGuideSeen', '1'); } catch { /* */ } go('home'); break;
    case 'slot-add': openSlotSheet(); break;
    case 'plan-sheet': openPlanSheet(); break;
    case 'log-copy': {
      const txt = L.log.map((e) => new Date(e.t).toISOString().slice(11, 19) + ' ' + e.ev).join('\n');
      if (await platform.copyText(txt)) toast(tr('نُسخ السجل ✓'));
      break;
    }
    case 'slot-del': {
      const sid = el.dataset.sid;
      const before = sanitizeSchedule(S.settings.schedule);
      S.settings.schedule = before.filter((x) => x.id !== sid);
      await saveSettingsNow(); await syncReminders(); render();
      toast(tr('حُذفت الحصة'), { action: { label: tr('تراجع'), fn: async () => { S.settings.schedule = before; await saveSettingsNow(); await syncReminders(); render(); } } });
      break;
    }
    case 'remind-min': S.settings.remindBefore = String(Number(el.dataset.v) || 10); await saveSettingsNow(); await syncReminders(); render(); break;
    case 'rem-retry': await syncReminders(); render(); break;
    case 'slot-ics': exportScheduleICS(); render(); break;
    case 'set-lang': {
      const v = el.dataset.v === 'en' ? 'en' : 'ar';
      if (v === lang()) break;
      S.settings.lang = v;
      await saveSettingsNow();
      rememberLang(v);
      { let stored = null; try { stored = localStorage.getItem('gfu-lang'); } catch { /* */ }
        const ok = (stored === 'en') === (v === 'en');
        const q = new URLSearchParams(location.search); q.delete('lang'); if (!ok) q.set('lang', v);
        location.replace(location.pathname + (q.toString() ? '?' + q : '') + location.hash); }
      break;
    }
    case 'set': {
      S.settings[el.dataset.key] = el.dataset.v;
      applyTheme();
      await saveSettingsNow();
      render();
      break;
    }
    // المحرر
    case 'add-names': {
      const ta = main().querySelector('[data-paste]');
      const lines = (ta.value || '').split(/\r?\n/);
      const res = addNamesToDraft(p, lines);
      if (res.names.length) { ta.value = ''; render(); }
      break;
    }
    case 'add-one': {
      if (p.draft.rows.length >= MAX_STUDENTS) { toast(T`الحد الأقصى ${ar(MAX_STUDENTS)} طالبًا`, { err: true }); break; }
      p.draft.rows.push({ name: '', from: null }); p.dirty = true; render();
      const inputs = main().querySelectorAll('[data-name-row]');
      const last = inputs[inputs.length - 1]; if (last) { last.focus(); last.scrollIntoView({ block: 'center' }); }
      break;
    }
    case 'import-file': importFileToDraft(p); break;
    case 'del-row': {
      const j = +el.dataset.row; const row = p.draft.rows[j];
      const c = p.id ? cls(p.id) : null;
      if (c && row.from != null && studentHasGrades(dataOf(c.id), row.from)) {
        const ok = await confirmDialog({ title: T`حذف «${row.name}»؟`, text: tr('لهذا الطالب درجات مرصودة وستُحذف عند الحفظ. إن كان منتقلًا لمعلم آخر فاستعمل «نقل طلاب» لترسل درجاته.'), ok: tr('حذف'), danger: true });
        if (!ok) break;
      }
      p.draft.rows.splice(j, 1); p.dirty = true; render();
      toast(tr('حُذف الطالب من القائمة'), { action: { label: tr('تراجع'), fn: () => { p.draft.rows.splice(j, 0, row); render(); } } });
      break;
    }
    case 'sort-az': p.draft.rows.sort((a, b) => arCompare(a.name, b.name)); p.dirty = true; render(); toast(tr('رُتّبت الأسماء أبجديًا')); break;
    case 'save-class': saveEditor(p); break;
    case 'delete-class': deleteClass(p.id); break;
    // النقل
    case 'sel-all': { const c = cls(p.id); p.sel = el.dataset.v === '1' ? new Set(c.names.map((_, i) => i)) : new Set(); render(); break; }
    case 'transfer-file': doTransferFile(p); break;
    case 'transfer-move': doTransferMove(p); break;
    case 'pick-transfer': pickTransfer(p); break;
    case 'pick-all': p.pick = el.dataset.v === '1' ? new Set(p.tr.students.map((_, i) => i)) : new Set(); render(); break;
    case 'apply-transfer': applyTransferUI(p); break;
    // العرض الحي
    case 'live-mode': if (L.phase === 'setup' || L.phase === 'lost') { L.mode = el.dataset.v; render(); } break;
    case 'issue-hide': showIssueHide(cls(el.dataset.id)); break;
    case 'present': presentClass(el.dataset.id); break;
    case 'live-scope': L.scope = { kind: el.dataset.v, idx: L.scope.idx || 0 }; if (L.state === 'connected') sendHello(); sendSnapshot(); render(); break;
    case 'live-scan': L.phase = 'scan'; render(); break;
    case 'live-cancel': stopScanner(); L.phase = 'setup'; render(); break;
    case 'live-paste': {
      const s = openSheet(T`<h2>اكتب رمز الكمبيوتر</h2><p>في الكمبيوتر اضغط «اعرض الرمز المكتوب» تحت رمز QR، واكتب الأحرف الثمانية هنا.</p>
        <label class="otp" data-otp>
          <input data-code class="otp-input" dir="ltr" inputmode="text" autocapitalize="characters" autocomplete="one-time-code" autocorrect="off" spellcheck="false" aria-label="رمز الكمبيوتر (٨ أحرف)">
          <span class="otp-boxes" dir="ltr" aria-hidden="true">${Array.from({ length: 8 }, (_, i) => `<span class="otp-box" data-ob="${i}"></span>${i === 3 ? '<span class="otp-dash">-</span>' : ''}`).join('')}</span>
        </label>
        <div class="actions"><button type="button" class="btn" data-x="0">إلغاء</button><button type="button" class="btn primary" data-x="1" disabled>اتصال</button></div>`, { label: tr('رمز الكمبيوتر') });
      const inp = s.sheet.querySelector('[data-code]');
      const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const paintOtp = () => {
        let v = inp.value;
        if (v.length <= 12) { // رمز قصير: أحرف كبيرة دائمًا، والمسموح فقط
          v = v.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).toUpperCase().replace(/O/g, '0').split('').filter((ch) => ABC.includes(ch)).join('').slice(0, 8);
          if (v !== inp.value) inp.value = v;
        }
        const short = inp.value.length <= 12;
        s.sheet.querySelectorAll('[data-ob]').forEach((b, i) => { b.textContent = short ? (v[i] || '') : '•'; b.classList.toggle('on', short && i === Math.min(v.length, 7)); b.classList.toggle('full', !!v[i]); });
        const ready = short ? v.length === 8 : inp.value.length > 12;
        s.sheet.querySelector('[data-x="1"]').disabled = !ready;
        if (short && v.length === 8 && !s.autoGo) { s.autoGo = true; setTimeout(() => { const go = s.sheet.querySelector('[data-x="1"]'); if (go && !go.disabled) go.click(); }, 250); }
        if (short && v.length < 8) s.autoGo = false;
      };
      inp.addEventListener('input', paintOtp);
      paintOtp();
      setTimeout(() => inp.focus(), 60);
      s.sheet.addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-x]'); if (!b) return;
        const code = s.sheet.querySelector('[data-code]').value.trim();
        s.close();
        if (b.dataset.x === '1' && code) {
          // رمز جديد من المعلم: نوقف محاولة الرجوع للقديم (المرحلة أولًا حتى لا تعود حلقة الرجوع للعمل)
          if (L.phase === 'resuming' || L.phase === 'lost') { L.phase = 'connecting'; if (L.resumeAbort) { try { L.resumeAbort.abort(); } catch { /* */ } } }
          liveMod().then(async (m) => {
            const sc = m.normShortCode(code);
            if (sc) {
              // رمز قصير: نجلب رمز العرض المشفّر من الوسيط
              L.phase = 'connecting'; if (route().name === 'live') render();
              const full = await m.fetchLatestOffer(await m.shortRoom(sc), new Set(), { timeoutMs: 15000 });
              if (full) return startLiveFromCode(full);
              L.phase = 'setup'; if (route().name === 'live') render();
              toast(tr('لم يُعثر على الرمز. تأكد من الأحرف ومن اتصال الجهازين بالإنترنت، أو اضغط «رمز جديد» في الكمبيوتر.'), { err: true, ms: 7000 });
              return;
            }
            const col = new m.FrameCollector(); let full = null; for (const part of code.split(/\s+/)) full = col.push(part) || full; startLiveFromCode(full || code);
          });
        }
      });
      break;
    }
    case 'qr-full': {
      const box = el; box.classList.toggle('full');
      document.body.classList.toggle('qr-fullscreen', box.classList.contains('full'));
      break;
    }
    case 'live-copy': if (await platform.copyText(L.answer || '')) toast(tr('نُسخ رمز الرد ✓')); break;
    case 'copy-view': { let u = S.settings.viewUrl || defaultViewUrl(); if (lang() === 'en' && u) u += (u.includes('?') ? '&' : '?') + 'lang=en'; if (await platform.copyText(u)) toast(tr('نُسخ الرابط ✓')); break; }
    case 'live-blank': L.blank = !L.blank; liveSend({ type: 'blank', on: L.blank }); haptic('light'); render(); break;
    case 'live-stop': liveStop(); render(); toast(tr('أُوقف العرض')); break;
    case 'live-stop-quick': liveStop(); renderShareBar(); toast(tr('أُوقفت المشاركة')); break;
    case 'live-reset': L.phase = 'setup'; L.state = 'idle'; render(); break;
    default: break;
  }
});

// =====================================================================
// التصميم الجديد للجوال (ND_M) — مقفل حتى يعتمده صاحب التطبيق (CONFIG.newPhoneDesign). الأنماط في nd-m.css.
// كل ما هنا لا يُستدعى إلا مع ND_M؛ الجوال الحالي والكمبيوتر لا يتأثران.
// =====================================================================
const NDM_SVG = {
  userX: '<path d="M15 20a6 6 0 0 0-12 0"/><circle cx="9" cy="9" r="4"/><path d="M17 8l5 5M22 8l-5 5"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  backspace: '<path d="M21 5H8.5L3 12l5.5 7H21a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z"/><path d="M12 9l6 6M18 9l-6 6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9M12 3C9.5 5.7 8.2 8.7 8.2 12s1.3 6.3 3.8 9"/>',
  key: '<circle cx="7.5" cy="15.5" r="4"/><path d="M10.4 12.6 20 3M15.5 7.5l2.5 2.5M18 5l2 2"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  text: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>',
};
const mIcon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${NDM_SVG[n] || ND_SVG[n] || ''}</svg>`;
const ndmMax = () => CONFIG.itemMax * ITEMS;
/** حلقة نسبة الرصد (أخضر مكتمل، أصفر ناقص، رمادي ما بدأ) */
function ndmRing(pct, st) {
  const r = 16; const c = 2 * Math.PI * r;
  return `<span class="ndm-ring ${st}" role="img" aria-label="${esc(tr('نسبة الرصد'))} ${ar(pct)}%"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="${r}" class="bg"/><circle cx="20" cy="20" r="${r}" class="fg" stroke-dasharray="${((c * pct) / 100).toFixed(1)} ${c.toFixed(1)}"/></svg><b class="num">${st === 'none' ? '·' : st === 'done' ? icon('check') : ar(pct)}</b></span>`;
}
function ndmClassRow(c) {
  const w = ndWeek(); const s = ndWeekStat(c, w);
  const sub = s.n ? `${students(s.n)} · ${s.st === 'none' ? tr('ما بدأ') : T`الأسبوع ${ar(w)}`}` : tr('بلا طلاب بعد');
  return `<button type="button" class="list-item ndm-crow" data-act="open-class" data-id="${esc(c.id)}">${ndmRing(s.pct, s.st)}<span class="grow"><b>${esc(c.label)}</b><small class="num">${esc(sub)}</small></span>${icon('fwd')}</button>`;
}
/** الرئيسية: سطر التاريخ والتحية والجرس، ثم «حصصي» بالشكل الجديد، ثم «صفوفي» مختصرة */
function ndmHomeHTML(body, loginBtn) {
  const day = myDayCard();
  const tName = String(S.settings.teacher || '').replace(/^\s*(أ\.|أ\s|الأستاذ|استاذ|أستاذ)\s*/, '').trim();
  const d = new Date();
  const date = `${ndDateLine()}${S.classes.length ? ' · ' + T`الأسبوع ${ar(ndWeek())}` : ''}`;
  const g = d.getHours() < 12 ? tr('صباح الخير') : tr('مساء الخير');
  const hello = tName ? T`${g}، أ. ${tName}` : g;
  const many = S.classes.length > 5;
  const list = S.classes.length
    ? `<div class="ndm-sec-h"><h2>${esc(tr('صفوفي'))}</h2><button type="button" class="ndm-all" data-act="nav" data-to="classes">${esc(T`الكل ${ar(S.classes.length)}`)}</button></div>
      <div class="list ndm-clist">${S.classes.slice(0, many ? 4 : 5).map(ndmClassRow).join('')}</div>`
    : body;
  return `<header class="appbar ndm-hero-h"><div class="appbar-row"><div class="ndm-hello"><small class="num">${esc(date)}</small><h1>${esc(hello)}</h1></div>${loginBtn}${bellBtn()}</div></header>
    <div class="wrap stack home-wrap ndm-home">${movedHTML()}${day}${list}
      <p class="hint version-line num" data-testid="app-version">${platform.isNative || REMOTE ? T`الإصدار ${ar(CONFIG.version)}` : T`<button type="button" class="ver-check" data-act="update-check">${icon('refresh')} الإصدار ${ar(CONFIG.version)} · ابحث عن تحديث</button>`}</p>
    </div>`;
}
/** تبويب «صفوفي»: كل الصفوف + أضف صفًا + تحدي الشعب */
function ClassesM() {
  if (!ND_M) return Home();
  if (C.loading) return Home();
  const ch = S.classes.filter((c) => c.names.length).length >= 2 ? T`<button type="button" class="card challenge-card" data-act="challenge"><span class="ch-ico" aria-hidden="true">⚔️</span><span class="grow"><strong>تحدي الشعب</strong><small>أي شعبة أكثر نجوم وحضور؟ اعرضها للطلاب</small></span>${icon('next')}</button>` : '';
  return `${appbar({ title: tr('صفوفي'), backBtn: false, save: true })}
    <div class="wrap stack ndm-classes">${S.classes.length ? `<div class="list ndm-clist">${S.classes.map(ndmClassRow).join('')}</div>` : ''}
      <button type="button" class="card add-card" data-act="new-class">${icon('plus')}<span>${esc(tr('أضف صفًا'))}</span></button>${ch}</div>`;
}
/** شريط التبويب: اليوم، صفوفي، التقارير، الإعدادات (الإدارة والعرض والقسم من «الإعدادات») */
function ndmTabs(cur) {
  const sel = ['tools', 'live', 'dept', 'schedule'].includes(cur) ? 'settings' : cur;
  const nReq = REMOTE ? 0 : openSubsForMe().length;
  const items = [['home', ndIcon('sun'), tr('اليوم')], ['classes', icon('users'), tr('صفوفي')], ['reports', icon('sheet'), tr('التقارير')], ['settings', icon('gear'), tr('الإعدادات')]];
  return items.map(([n, ic, label]) => `<button type="button" class="tab" data-act="nav" data-to="${n}" ${sel === n ? 'aria-current="page"' : ''} title="${esc(label)}"><span class="tab-ico">${ic}${n === 'home' && nReq ? `<b class="tab-bdg num" aria-label="${esc(T`${ar(nReq)} طلب احتياط`)}">${ar(nReq)}</b>` : ''}</span><span class="tab-label">${esc(label)}</span></button>`).join('');
}
/** البطاقة الكبيرة: الحصة الجارية (أو التالية اليوم) مع الوقت الباقي وزر «افتح الصف» */
function ndmHeroHTML(L0, hm) {
  const { x, kind, r } = L0;
  const mins = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const d0 = new Date(); const cur = d0.getHours() * 60 + d0.getMinutes() + d0.getSeconds() / 60;
  const s = mins(x.t); const e = mins(x.end);
  const now = x.t <= hm;
  const span = x.span === 2 ? 2 : 1; const seg = (e - s) / span;
  const bars = Array.from({ length: span }, (_, j) => `<span><i style="width:${Math.max(0, Math.min(100, ((cur - s - j * seg) / Math.max(1, seg)) * 100)).toFixed(0)}%"></i></span>`).join('');
  const own = kind === 'mine' && S.classes.find((k) => k.label === x.label);
  let done = '';
  if (own && own.names.length) {
    const dd = dataOf(own.id); const n = own.names.length;
    const t0 = S.ui.tab[own.id] ?? firstIncompleteWeek(dd, n);
    const w = typeof t0 === 'number' ? t0 : ndWeek();
    done = `<span>${esc(T`رُصد ${ar(n - weekRemaining(dd, w, n))}`)}/${ar(n)}</span>`;
  }
  const left = now ? T`باقي ${ar(Math.max(0, Math.ceil(e - cur)))} د` : T`بعد ${ar(Math.max(1, Math.ceil(s - cur)))} د`;
  const head = `${now ? tr('الحين') : tr('التالية')} · ${lessonPer(x)}`;
  const act = own ? `<button type="button" class="ndm-open" data-act="open-class" data-id="${esc(own.id)}">${esc(tr('افتح الصف'))} ${icon('fwd')}</button>`
    : kind === 'cover' ? `<p class="ndm-hero-note">${esc(T`احتياط: بتاخذ حصة ${r.from.name}`)}</p>` : '';
  return `<div class="ndm-hero ${now ? 'now' : 'next'}" data-testid="ndm-now"><div class="ndm-now"><span class="live" aria-hidden="true"></span>${esc(head)}</div>
    <h2>${esc(x.label)}</h2>
    <div class="ndm-meta num"><span>${ar(ndHM(x.t))} – ${ar(ndHM(x.end))}</span><b>${esc(left)}</b>${done}</div>
    ${now ? `<div class="ndm-hbar" role="progressbar" aria-label="${esc(tr('الوقت المنقضي من الحصة'))}">${bars}</div>` : ''}${act}</div>`;
}
/** «حصصي» بالتصميم الجديد: اليوم|بكرة، البطاقة الكبيرة، شريط الحصص، «بغيب بكرة؟» و«استئذان طارئ»، والطلبات */
function ndmDayHTML(o) {
  const { view, key, tK, nK, hm, todaySchool, mineOn, covers, hasTt, empty, open, mineHTML, coversHTML, canAsk, absentLabel, leftFree } = o;
  const ls = (view === 'today' && !todaySchool ? [] : myLessons(key)).map((x) => ({ x, kind: 'mine' }));
  for (const r of covers.filter((q) => q.date === key)) for (const x of r.lessons) ls.push({ x, kind: 'cover', r });
  ls.sort((a, b) => a.x.t.localeCompare(b.x.t));
  let heroI = -1;
  if (key === tK && todaySchool) {
    heroI = ls.findIndex(({ x }) => !x.meet && x.t <= hm && hm < x.end);
    if (heroI < 0) heroI = ls.findIndex(({ x }) => !x.meet && x.t > hm);
  }
  const rowHTML = ({ x, kind, r }) => {
    const done = key === tK && x.end <= hm; const now = key === tK && x.t <= hm && hm < x.end;
    let c = done ? 'done' : now ? 'now' : ''; let tag = '';
    if (kind === 'cover') { c += ' cover'; tag = tr('احتياط'); } else if (x.meet) c += ' meet';
    else {
      const q = mineOn.find((m) => m.lessons.some((y) => lessonId(y) === lessonId(x)));
      if (q && q.takenBy) { c += ' covered'; tag = T`يغطيها ${q.takenBy.name}`; } else if (q) { c += ' pending'; tag = tr('بانتظار معلم احتياط'); }
    }
    const own = kind === 'mine' && !x.meet && S.classes.find((k) => k.label === x.label);
    const inner = `<small class="num">${done ? icon('check') : ''}<span>${ar(ndHM(x.t))}${tag ? ` · ${esc(tag)}` : ''}</span></small><b>${esc(x.label)}</b>`;
    const attrs = `class="sd-row ndm-les ${c}" data-t="${esc(x.t)}"${kind === 'cover' ? ' data-testid="sd-cover"' : ''}`;
    return own ? `<button type="button" ${attrs} data-act="open-class" data-id="${esc(own.id)}">${inner}</button>` : `<div ${attrs}>${inner}</div>`;
  };
  const hero = heroI >= 0 ? ndmHeroHTML(ls[heroI], hm) : '';
  const strip = ls.filter((_, j) => j !== heroI);
  const list = hasTt || covers.length ? (strip.length ? `<div class="sd-list ndm-strip" data-day="${key}">${strip.map(rowHTML).join('')}</div>` : hero ? '' : `<p class="hint sd-empty">${esc(empty)}</p>`) : '';
  const seg = hasTt || covers.length ? `<div class="seg sd-seg ndm-seg" role="group" aria-label="${esc(tr('حصصي'))}"><button type="button" data-act="day-view" data-v="today" aria-pressed="${view === 'today'}">${esc(tr('اليوم'))}</button><button type="button" data-act="day-view" data-v="next" aria-pressed="${view === 'next'}">${esc(dayLabel(nK))}</button></div>` : '';
  const acts = canAsk ? `<div class="ndm-acts ${leftFree.length ? '' : 'one'}"><button type="button" class="btn sd-btn" data-act="sub-absent">${icon('calendar')} ${esc(absentLabel)}</button>${leftFree.length ? `<button type="button" class="btn sd-btn sd-urgent" data-act="sub-urgent">${icon('bolt')} ${esc(tr('استئذان طارئ'))}</button>` : ''}</div>` : '';
  return `<section class="my-day ndm-day" data-testid="my-day" aria-label="${esc(tr('حصصي'))}">${seg}${hero}${list}${acts}${open.map(subAlertHTML).join('')}${mineHTML}${coversHTML}</section>`;
}
/** شاشة الصف (أ): رأس بسطرين — رجوع، الاسم، زر الأسبوع، «⋯» — ثم البحث وبداخله الفلتر، وشريط تقدّم رفيع */
function ndmSubText(c, d, w) {
  const n = c.names.length;
  if (w === 'fin') return `${students(n)} · ${finalsRemaining(d, n) ? T`باقي ${ar(finalsRemaining(d, n))}` : tr('مكتملة ✓')}`;
  return `${students(n)} · ${T`رُصد ${ar(n - weekRemaining(d, w, n))}`}`;
}
function ndmProg(c, d, w) {
  const n = c.names.length;
  if (!n) return '';
  let done = 0; let part = 0;
  c.names.forEach((_, i) => {
    if (w === 'fin') { const f = getFin(d, i); if (f.every((v) => v != null)) done++; else if (f.some((v) => v != null)) part++; } else if (studentComplete(d, w, i)) done++; else if (getItems(d, w, i).some((v) => v != null)) part++;
  });
  return `<i style="width:${((done / n) * 100).toFixed(1)}%"></i><u style="width:${((part / n) * 100).toFixed(1)}%"></u>`;
}
function ndmWeekBtn(c, d, w) {
  const n = c.names.length;
  const st = w === 'fin' ? (n && !finalsRemaining(d, n) ? 'done' : 'part') : ndWeekState(c, d, w);
  return `<button type="button" class="ndm-wk ${st}" id="ndm-wk" data-act="week-pick" aria-label="${esc(tr('اختر الأسبوع'))}"><span class="d" aria-hidden="true"></span><span class="num">${esc(w === 'fin' ? tr('النهائية') : T`الأسبوع ${ar(w)}`)}</span>${mIcon('down')}</button>`;
}
function ndmFBtn(c, d, w) {
  const fin = w === 'fin';
  const f = S.ui.filter || 'all';
  const on = fin ? !!S.ui.missingOnly : f !== 'all';
  const cnt = !on ? '' : fin ? finalsRemaining(d, c.names.length) : filterCount(c, d, w, f);
  const lbl = fin ? tr('لم يُرصد فقط') : tr('فلتر الطلاب');
  return `<button type="button" class="ndm-fbtn ${on ? 'on' : ''}" id="ndm-fbtn" data-act="${fin ? 'missing-toggle' : 'filter-sheet'}" aria-pressed="${on}" aria-label="${esc(lbl)}" title="${esc(lbl)}">${icon('filter')}${on ? `<span class="num">${ar(cnt)}</span>` : ''}</button>`;
}
function ndmClassHead(c, d, p) {
  const w = p.tab;
  return `<div class="cls-head ndm-head">
    <div class="ndm-r1">
      <button type="button" class="icon-btn ndm-ib" data-act="back" aria-label="${esc(tr('رجوع'))}">${icon('back')}</button>
      <div class="ndm-t"><h1>${esc(c.label)}</h1><small class="num" id="ndm-sub">${esc(ndmSubText(c, d, w))}</small></div>
      ${ndmWeekBtn(c, d, w)}
      <button type="button" class="icon-btn ndm-ib" data-act="class-menu" aria-label="${esc(tr('خيارات الصف'))}">${icon('more')}</button>
    </div>
    <div class="ndm-r2"><div class="search ndm-search">${icon('search')}<input class="input" type="search" data-search placeholder="${esc(tr('ابحث عن طالب'))}" value="${esc(S.ui.search)}" aria-label="${esc(tr('ابحث عن طالب'))}" autocomplete="off">${ndmFBtn(c, d, w)}</div></div>
    <div class="ndm-prog" id="ndm-prog" aria-hidden="true">${ndmProg(c, d, w)}</div>
    ${REMOTE ? `<div class="host-ctl" data-host>${hostCtlHTML()}</div>` : ''}
  </div>`;
}
/** تحديث الرأس بعد أي رصد/فلتر (يُستدعى من paintNdHead) */
function ndmPaintHead(c, d, w) {
  const sub = document.getElementById('ndm-sub'); if (sub) sub.textContent = ndmSubText(c, d, w);
  const pr = document.getElementById('ndm-prog'); if (pr) pr.innerHTML = ndmProg(c, d, w);
  const wk = document.getElementById('ndm-wk'); if (wk) wk.outerHTML = ndmWeekBtn(c, d, w);
  const fb = document.getElementById('ndm-fbtn'); if (fb) fb.outerHTML = ndmFBtn(c, d, w);
}
function ndmSort(c, d, w, idxs) {
  const m = S.ui.msort;
  if (m === 'name') return idxs.slice().sort((a, b) => arCompare(c.names[a], c.names[b]) || a - b);
  if (m === 'total') {
    const v = (i) => (w === 'fin' ? finalTotal(d, i) : isAbsent(d, w, i) ? -1 : weekTotal(d, w, i));
    return idxs.slice().sort((a, b) => (v(b) ?? -2) - (v(a) ?? -2) || a - b);
  }
  return idxs;
}
/** شريط الأوامر السفلي (قريب من الإبهام): تراجع، عشوائي، اعرض، «الكل ٥ للباقين» */
function ndmBar(c, w) {
  const undoOn = S.ui.undo && S.ui.undo.classId === c.id && S.ui.undo.week === w;
  const live = REMOTE ? `data-act="present" data-id="${c.id}"` : `data-act="go-live" data-id="${c.id}"`;
  const fin = w === 'fin';
  return `<div class="ndm-bar" role="toolbar" aria-label="${esc(tr('أدوات الصف'))}">
    <button type="button" class="ndm-ab" data-act="undo-bulk" ${undoOn ? `title="${esc(T`تراجع عن «${S.ui.undo.label}»`)}"` : 'disabled'}>${icon('undo')}<span>${esc(tr('تراجع'))}</span></button>
    ${fin ? '' : `<button type="button" class="ndm-ab" data-act="random-pick">${icon('shuffle')}<span>${esc(tr('عشوائي'))}</span></button>`}
    <button type="button" class="ndm-ab" ${live}>${icon('monitor')}<span>${esc(tr('اعرض'))}</span></button>
    <button type="button" class="ndm-ab pri" ${fin ? 'data-act="fill-fin" data-k="all"' : 'data-act="fill" data-k="all"'}>${icon('check')}<b class="num">${esc(fin ? tr('الكل كامل') : T`الكل ${ar(CONFIG.itemMax)}`)}</b><small>${esc(tr('للباقين'))}</small></button>
  </div>`;
}
function ndmTHead(w) {
  const cols = w === 'fin'
    ? FINS.map((x) => `<span>${esc(x.short || x.label)}</span>`).join('')
    : CRIT.map((cr) => `<span>${esc(ITEMS > 3 ? cr.short : cr.label)}</span>`).join('');
  return `<div class="ndm-th" aria-hidden="true"><span class="nm">${esc(tr('الطالب'))}</span>${cols}<span class="num">/${ar(w === 'fin' ? 100 : ndmMax())}</span></div>`;
}
function ndmWeek(c, d, w, visible, f, q) {
  const rows = ndmSort(c, d, w, visible).map((i) => stuRow(c, d, w, i)).join('');
  const empty = `<p class="hint ndm-empty">${f !== 'all' && !q ? filterEmpty(f) : tr('لا نتائج')}</p>`;
  return `<div class="ndm-body">
    <span id="week-status" hidden>${weekStatusHTML(d, w, c.names.length)}</span>
    <div id="fbar" class="fbar">${filterStrip(c, d, w)}</div>
    <div class="ndm-tbl" style="--n:${ITEMS}">${ndmTHead(w)}<div id="stu-list" class="ndm-list">${rows || empty}</div></div>
    ${ndmBar(c, w)}
  </div>`;
}
function ndmFin(c, d, idxs) {
  const rows = ndmSort(c, d, 'fin', idxs).map((i) => finRow(c, d, i)).join('');
  return `<div class="ndm-body">
    <span id="week-status" hidden></span>
    <div class="ndm-tbl fin" style="--n:${FINS.length}">${ndmTHead('fin')}<div id="stu-list" class="ndm-list">${rows || `<p class="hint ndm-empty">${tr('لا نتائج')}</p>`}</div></div>
    <p class="hint ndm-fin-hint">${FINS.map((x) => T`${esc(x.label)} من ${ar(x.max)}`).join(' · ')}</p>
    ${ndmBar(c, 'fin')}
  </div>`;
}
/** سطر الطالب في الجدول: الرقم والاسم (⭐ وملاحظة)، خانة لكل بند، المجموع — والسحب يكشف «نجمة» و«غائب» */
function ndmRow(c, d, w, i) {
  const absent = isAbsent(d, w, i); const done = studentComplete(d, w, i); const t = weekTotal(d, w, i);
  const star = isStar(d, w, i); const notes = getNotes(d, i).length; const issues = weekIssues(d, w, i).length;
  return `<div class="srow ndm-row ${done ? 'complete' : ''} ${absent ? 'absent' : ''}" data-stu="${i}">
    <span class="srow-num num">${ar(i + 1)}</span>
    <button type="button" class="srow-name" data-act="open-student" data-idx="${i}"><span class="n num" aria-hidden="true">${ar(i + 1)}</span>${issues ? `<span class="issue-mark" title="${esc(tr('تنبيه هذا الأسبوع'))}">!</span>` : ''}<span class="nm">${esc(c.names[i])}</span>${star ? `<span class="name-star" title="${esc(tr('نجمة تميّز'))}">${icon('star')}</span>` : ''}${isTopStar(d, c.names.length, i) ? cupHTML() : ''}${notes ? `<span class="name-note" title="${esc(tr('ملاحظات'))}">${icon('note')}</span>` : ''}</button>
    <div class="boxes" data-inputs>${absent ? absentPill() : rowBoxes(w, i, getItems(d, w, i), c.names[i])}</div>
    <span class="srow-total num ${t === ndmMax() ? 'full' : ''} ${absent ? 'abs' : ''}" data-total>${t == null ? '' : fmt(t)}</span>
    <span data-rowact hidden></span>
    <span class="ndm-swipe"><button type="button" class="sw-star ${star ? 'on' : ''}" data-act="star" data-idx="${i}" aria-pressed="${star}" tabindex="-1">${icon('star')}<span>${esc(tr('نجمة'))}</span></button><button type="button" class="sw-abs ${absent ? 'on' : ''}" data-act="absent" data-idx="${i}" aria-pressed="${absent}" tabindex="-1">${mIcon('userX')}<span>${esc(absent ? tr('حاضر') : tr('غائب'))}</span></button></span>
  </div>`;
}
// السحب الأفقي على سطر طالب يكشف «نجمة» و«غائب» (السحب العمودي يبقى تمريرًا عاديًا)
if (ND_M) {
  let sw = null;
  const closeSwipe = (keep) => document.querySelectorAll('.ndm-row.swiped').forEach((r) => { if (r !== keep) r.classList.remove('swiped'); });
  document.addEventListener('pointerdown', (e) => {
    const t = e.target && e.target.closest ? e.target : null;
    if (t && t.closest('.ndm-swipe')) return;
    const row = t && t.closest('#stu-list .ndm-row');
    closeSwipe(row);
    if (row && row.classList.contains('swiped')) { row.classList.remove('swiped'); row.dataset.swAt = String(Date.now()); return; }
    sw = row ? { row, x: e.clientX, y: e.clientY, id: e.pointerId, on: false, dx: 0 } : null;
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!sw || e.pointerId !== sw.id) return;
    const dx = e.clientX - sw.x; const dy = e.clientY - sw.y;
    if (!sw.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { sw = null; return; }
      if (Math.abs(dx) < 14) return;
      sw.on = true;
    }
    sw.dx = dx;
  }, true);
  const end = (e) => {
    if (!sw || e.pointerId !== sw.id) return;
    const s0 = sw; sw = null;
    if (!s0.on || Math.abs(s0.dx) < 36) return;
    s0.row.dataset.swAt = String(Date.now());
    s0.row.classList.add('swiped');
    haptic('light');
  };
  document.addEventListener('pointerup', end, true);
  document.addEventListener('pointercancel', (e) => { if (sw && e.pointerId === sw.id) sw = null; }, true);
  // ضغطة ناتجة عن السحب لا تفتح لوحة الدرجات
  document.addEventListener('click', (e) => {
    const row = e.target && e.target.closest && e.target.closest('#stu-list .ndm-row');
    if (!row || e.target.closest('.ndm-swipe')) return;
    if (Date.now() - Number(row.dataset.swAt || 0) < 450) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}
/** لوحة الدرجات (04): تبويب لكل بند، أزرار من الكاملة إلى صفر بالأنصاف، مسح/غائب/تم — وتنتقل تلقائيًا للخانة التالية */
function ndmPicker(c, w, i0, k0) {
  let i = i0; let k = k0;
  const max = CONFIG.itemMax;
  const vals = Array.from({ length: max * 2 + 1 }, (_, j) => max - j / 2);
  S.ui.pickIdx = i;
  const unmark = () => document.querySelectorAll('#stu-list .box.sel').forEach((b) => b.classList.remove('sel'));
  const s = openSheet('<div data-picker class="ndm-pk"></div>', { label: tr('اختيار الدرجة'), onClose: () => { S.ui.pickIdx = null; unmark(); syncFilter(); } });
  s.sheet.classList.add('ndm-sheet');
  const reveal = () => requestAnimationFrame(() => {
    unmark();
    const b = document.querySelector(`#stu-list [data-stu="${i}"] [data-act="box"][data-k="${k}"]`);
    if (b) b.classList.add('sel');
    const row = document.querySelector(`#stu-list [data-stu="${i}"]`);
    if (!row) return;
    const r = row.getBoundingClientRect(); const top = s.sheet.getBoundingClientRect().top;
    if (r.bottom > top - 6 || r.top < 150) window.scrollBy({ top: r.bottom - (top - 16), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  const paint = () => {
    const cur = getItems(dataOf(c.id), w, i);
    const v = cur[k];
    s.sheet.querySelector('[data-picker]').innerHTML = `
      <div class="ndm-sh-h"><span class="ndm-av num" aria-hidden="true">${ar(i + 1)}</span><div class="grow"><h2>${esc(c.names[i])}</h2><small class="num">${esc(CRIT[k].label)} · ${esc(T`من ${ar(max)}`)}</small></div></div>
      <div class="ndm-ctabs" role="tablist" style="--n:${ITEMS}">${CRIT.map((cr, j) => `<button type="button" role="tab" data-pk="${j}" aria-selected="${j === k}"><span>${esc(ITEMS > 3 ? cr.short : cr.label)}</span><b class="num">${cur[j] == null ? '—' : ar(cur[j])}</b></button>`).join('')}</div>
      <div class="ndm-pad" role="group" aria-label="${esc(CRIT[k].label)}">${vals.map((x, j) => `<button type="button" class="pv ${j === 0 ? 'five' : ''} ${v === x ? 'on' : ''}" data-pv="${x}" aria-pressed="${v === x}"><b class="num">${ar(x)}</b>${j === 0 ? ` <small>${esc(tr('كاملة'))}</small>` : ''}</button>`).join('')}
        <button type="button" class="pv fn" data-pv="clear" ${v == null ? 'disabled' : ''}>${mIcon('backspace')} ${esc(tr('مسح'))}</button>
        <button type="button" class="pv fn abs" data-pv="absent">${mIcon('userX')} ${esc(tr('غائب'))}</button>
        <button type="button" class="pv ok" data-pv="close">${esc(tr('تم'))}</button></div>
      ${S.settings.autoAdvance ? `<p class="ndm-auto">${icon('refresh')} ${esc(tr('بعد كل درجة ينتقل للخانة التالية تلقائيًا'))}</p>` : ''}`;
    reveal();
  };
  // الطالب التالي (بترتيب القائمة الظاهرة) الذي فيه خانة فارغة
  const nextStu = () => {
    const d = dataOf(c.id);
    const order = [...document.querySelectorAll('#stu-list [data-stu]')].map((e) => +e.dataset.stu);
    return order.slice(order.indexOf(i) + 1).find((j) => !isAbsent(d, w, j) && getItems(d, w, j).some((x) => x == null));
  };
  const commit = (val) => {
    const { wasDone, nowDone } = changeItem(c, w, i, k, val);
    haptic('light');
    refreshStudent(c, w, i, { rerenderInputs: true });
    if (val != null) {
      const cur = getItems(dataOf(c.id), w, i);
      const nk = [...Array(ITEMS).keys()].map((j) => (k + 1 + j) % ITEMS).find((j) => cur[j] == null);
      if (nk != null) k = nk;
      else {
        if (!wasDone && nowDone) hideIfMissingOnly(i);
        const j = S.settings.autoAdvance ? nextStu() : null;
        if (j == null) { s.close(); return; }
        i = j; S.ui.pickIdx = j;
        k = Math.max(0, getItems(dataOf(c.id), w, j).findIndex((x) => x == null));
      }
    }
    paint();
  };
  paint();
  s.sheet.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-pk]');
    if (tab) { k = +tab.dataset.pk; paint(); return; }
    const b = e.target.closest('[data-pv]');
    if (!b || b.disabled) return;
    const v = b.dataset.pv;
    if (v === 'close') { s.close(); return; }
    if (v === 'clear') { commit(null); return; }
    if (v === 'absent') {
      const ab = document.querySelector(`#stu-list [data-stu="${i}"] [data-act="absent"]`);
      s.close();
      if (ab && !isAbsent(dataOf(c.id), w, i)) ab.click();
      return;
    }
    commit(+v);
  });
}
/** نافذة الطالب (05): غائب، نجمة، ملاحظة، ملاحظات بضغطة، وروابط صفحته والنقل */
function ndmStuSheet(c, i, w) {
  if (!c || i >= c.names.length) return;
  const d = dataOf(c.id);
  const wk = typeof w === 'number';
  const abs = wk && isAbsent(d, w, i); const star = wk && isStar(d, w, i);
  const t = wk ? weekTotal(d, w, i) : finalTotal(d, i);
  const sub = wk ? `${T`الأسبوع ${ar(w)}`} · ${abs ? tr('غائب') : t == null ? tr('لم يكتمل بعد') : T`${fmt(t)} من ${ar(ndmMax())}`}` : `${tr('الدرجات النهائية')} · ${t == null ? tr('لم يكتمل بعد') : T`${fmt(t)} من ${ar(100)}`}`;
  const QN = [tr('ممتاز اليوم'), tr('ما جاب الكتاب'), tr('كثير الكلام'), tr('متأخر')];
  const li = (attrs, ic, title, small = '') => `<button type="button" class="list-item" ${attrs}><span class="ndm-ico">${ic}</span><span class="grow"><strong>${esc(title)}</strong>${small ? `<small>${esc(small)}</small>` : ''}</span>${icon('fwd')}</button>`;
  const s = openSheet(`<div class="ndm-sh-h"><span class="ndm-av num" aria-hidden="true">${ar(i + 1)}</span><div class="grow"><h2>${esc(c.names[i])}${isTopStar(d, c.names.length, i) ? cupHTML() : ''}</h2><small class="num">${esc(sub)}</small></div></div>
    ${wk ? `<div class="ndm-tiles">
      <button type="button" class="ndm-tile t-abs ${abs ? 'on' : ''}" data-act="absent" data-idx="${i}" aria-pressed="${abs}">${mIcon('userX')}<span>${esc(abs ? tr('تسجيل حضور') : tr('غائب'))}</span></button>
      <button type="button" class="ndm-tile t-star ${star ? 'on' : ''}" data-act="star" data-idx="${i}" aria-pressed="${star}">${icon('star')}<span>${esc(tr('نجمة'))}</span></button>
      <button type="button" class="ndm-tile" data-act="quick-note" data-idx="${i}">${icon('note')}<span>${esc(tr('ملاحظة'))}</span></button></div>
    <div class="ndm-lbl">${esc(tr('ملاحظة بضغطة'))}</div>
    <div class="ndm-chips">${QN.map((x) => `<button type="button" class="ndm-chip" data-qn-quick="${esc(x)}">${esc(x)}</button>`).join('')}<button type="button" class="ndm-chip dash" data-act="quick-note" data-idx="${i}">${icon('plus')} ${esc(tr('اكتب'))}</button></div>` : ''}
    <div class="list ndm-links">
      ${li(`data-act="nd-stu-full" data-idx="${i}"`, icon('user'), tr('صفحة الطالب'), tr('كل أسابيعه وملاحظاته'))}
      ${li(`data-act="share-student" data-id="${c.id}" data-idx="${i}"`, icon('share'), tr('لولي الأمر'), tr('مشاركة بطاقة الطالب مع ولي الأمر'))}
      ${li(`data-act="cert-student" data-id="${c.id}" data-idx="${i}"`, icon('sparkle'), tr('شهادة تقدير'))}
      ${REMOTE ? '' : li(`data-act="go" data-to="transferOut" data-id="${c.id}"`, icon('users'), tr('نقل لشعبة ثانية'))}
    </div>`, { label: tr('بطاقة الطالب') });
  s.sheet.classList.add('ndm-sheet');
  s.sheet.addEventListener('click', (e) => {
    const q = e.target.closest('[data-qn-quick]');
    if (q && wk) {
      const dn = dataOf(c.id);
      addNote(dn, i, q.dataset.qnQuick, new Date(), { week: w, issue: false });
      markDirty(c.id); livePatchItems(c.id, w, i);
      s.close();
      const row = main().querySelector(`#stu-list [data-stu="${i}"]`);
      if (row) row.outerHTML = stuRow(c, dn, w, i);
      toast(tr('حُفظت الملاحظة ✓'));
      return;
    }
    if (e.target.closest('[data-act]')) setTimeout(() => s.close(), 0);
  });
}
/** نافذة الفلتر (03c): خيارات بعددها (المختار بالأصفر) + النطاق + الترتيب */
function ndmFilterHTML(c, d, w, f, sc) {
  const ic = { all: icon('users'), missing: mIcon('grid'), low: mIcon('sliders'), full: icon('check'), absent: mIcon('userX'), star: icon('star'), notes: icon('note') };
  const ms = ['name', 'total'].includes(S.ui.msort) ? S.ui.msort : 'num';
  return `<div class="ndm-sh-h"><div class="grow"><h2>${icon('filter')} ${esc(tr('اعرض'))}</h2></div></div>
    <div class="ndm-fgrid">${FILTER_KEYS.map((k) => `<button type="button" class="ndm-fopt f-${k}" data-fk="${k}" aria-pressed="${f === k}">${ic[k]}<span class="grow">${esc(fLabel(k))}</span><em class="num">${ar(filterCount(c, d, w, k))}</em></button>`).join('')}</div>
    ${STAT_F.includes(f) ? `<div class="ndm-lbl">${esc(tr('النطاق'))}</div><div class="seg fscope ndm-seg" role="group" aria-label="${esc(tr('النطاق'))}"><button type="button" data-fsc="week" aria-pressed="${sc === 'week'}">${esc(T`الأسبوع ${ar(w)}`)}</button><button type="button" data-fsc="all" aria-pressed="${sc === 'all'}">${esc(tr('كل الأسابيع'))}</button></div>` : ''}
    <div class="ndm-lbl">${esc(tr('الترتيب'))}</div>
    <div class="seg ndm-seg" role="group" aria-label="${esc(tr('الترتيب'))}">${[['num', tr('بالرقم')], ['name', tr('بالاسم')], ['total', tr('بالمجموع')]].map(([v, l]) => `<button type="button" data-fsort="${v}" aria-pressed="${ms === v}">${esc(l)}</button>`).join('')}</div>`;
}
/** اختيار الأسبوع (03d): شبكة الأسابيع (أخضر مكتمل، برتقالي ناقص)، الإضافية، والدرجات النهائية */
function ndmWeekSheet(p) {
  const c = cls(p.id); const d = dataOf(c.id); const n = c.names.length;
  let last = 0;
  for (let w = 1; w <= ALL_WEEKS; w++) if (weekRemaining(d, w, n) < n) last = w;
  const cell = (w) => {
    const done = n && weekComplete(d, w, n); const rem = weekRemaining(d, w, n); const started = rem < n;
    const st = done ? 'ok' : started ? 'pa' : '';
    const txt = done ? tr('مكتمل') : started ? T`باقي ${ar(rem)}` : w > last ? tr('لاحقًا') : tr('ما بدأ');
    return `<button type="button" class="ndm-wcell ${st} ${p.tab === w ? 'cur' : ''}" data-act="tab" data-tab="${w}" aria-pressed="${p.tab === w}" aria-label="${esc(T`الأسبوع ${ar(w)}`)} — ${esc(txt)}"><b class="num">${ar(w)}</b><small class="num">${esc(txt)}</small></button>`;
  };
  const range = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, j) => a + j);
  const finDone = n && !finalsRemaining(d, n);
  const s = openSheet(`<div class="ndm-sh-h"><div class="grow"><h2>${icon('calendar')} ${esc(tr('اختر الأسبوع'))}</h2><small>${esc(tr('الأخضر مكتمل · البرتقالي ناقص'))}</small></div></div>
    <div class="ndm-wgrid">${range(1, WEEKS).map(cell).join('')}</div>
    ${ALL_WEEKS > WEEKS ? `<div class="ndm-lbl">${esc(tr('أسابيع إضافية'))}</div><div class="ndm-wgrid">${range(WEEKS + 1, ALL_WEEKS).map(cell).join('')}</div>` : ''}
    <button type="button" class="ndm-finbtn ${finDone ? 'ok' : ''} ${p.tab === 'fin' ? 'cur' : ''}" data-act="tab" data-tab="fin">${icon('file')} <span>${esc(tr('الدرجات النهائية'))} — ${esc(FINS.map((x) => x.short || x.label).join(tr('، ')))}</span></button>`, { label: tr('اختر الأسبوع') });
  s.sheet.classList.add('ndm-sheet');
  s.sheet.addEventListener('click', (e) => { if (e.target.closest('[data-act="tab"]')) setTimeout(() => s.close(), 0); });
}
const NDM_REASONS = () => [tr('موعد طبي'), tr('ظرف عائلي'), tr('دورة')];
/** «بغيب بكرة؟» (06a) و«استئذان طارئ» (06b) بالشكل الجديد — نفس الحقول والأزرار (data-sb-*) */
function ndmSubBody({ urgent, days, st, avail, n, covHTML }) {
  const hm = nowHM(); const today = st.day === todayK();
  const rows = avail.map((x, i) => `<label class="list-item sb-row"><input type="checkbox" class="check ndm-ck" data-sb-l="${i}" ${st.picked.has(lessonId(x)) ? 'checked' : ''}><span class="grow"><strong>${esc(x.label)}${urgent && today && x.t <= hm && hm < x.end ? ` <span class="ndm-tag">${esc(tr('الحين'))}</span>` : ''}</strong><small class="num">${esc(lessonPer(x))} · ${ar(ndHM(x.t))}–${ar(ndHM(x.end))}</small></span></label>`).join('');
  const R = NDM_REASONS();
  const other = st.other || (st.reason && !R.includes(st.reason));
  const send = n ? (urgent ? T`أرسل الاستئذان (${countText(n)})` : T`إرسال (${countText(n)})`) : tr('إرسال');
  return `<div class="ndm-sh-h"><div class="grow"><h2 class="${urgent ? 'urg' : ''}">${icon(urgent ? 'bolt' : 'calendar')} ${esc(urgent ? tr('استئذان طارئ') : tr('بغيب — طلب احتياط'))}</h2><small>${esc(urgent ? tr('حصصك الباقية اليوم — يوصل لزملائك الحين') : tr('يوصل الطلب لزملائك في القسم'))}</small></div></div>
    ${urgent ? '' : `<div class="seg sd-seg ndm-seg" role="group" aria-label="${esc(tr('اليوم'))}">${days.map((k) => `<button type="button" data-sb-day="${k}" aria-pressed="${k === st.day}">${esc(dayLabel(k))}</button>`).join('')}</div>`}
    ${covHTML}
    <div class="ndm-lbl">${esc(tr('الحصص اللي تحتاج احتياط'))}</div>
    ${rows ? `<div class="list sb-list ndm-sbl">${rows}</div>` : `<p class="hint" data-testid="sb-none">${esc(tr('ما عندك حصص تحتاج احتياط في هذا اليوم.'))}</p>`}
    <div class="ndm-lbl">${esc(tr('مين يغطيها؟'))}</div>
    <div class="seg sd-seg ndm-seg" role="group" aria-label="${esc(tr('مين يغطيها؟'))}"><button type="button" data-sb-mode="any" aria-pressed="${!st.to}">${esc(urgent ? tr('أي معلم فاضي الحين') : tr('أي معلم فاضي'))}</button><button type="button" data-sb-mode="pick" aria-pressed="${!!st.to}">${esc(st.to ? T`زميل: ${st.to.name}` : tr('اختار زميل'))}</button></div>
    <small class="hint ndm-sb-hint">${esc(st.to ? tr('يوصل الطلب لهذا الزميل فقط.') : tr('يشوفه كل معلمي القسم، وأول واحد يقبله ياخذه.'))}</small>
    <div class="ndm-lbl">${esc(tr('السبب (اختياري)'))}</div>
    <div class="ndm-chips">${R.map((x) => `<button type="button" class="ndm-chip" data-sb-rc="${esc(x)}" aria-pressed="${st.reason === x}">${esc(x)}</button>`).join('')}<button type="button" class="ndm-chip dash" data-sb-rc="" aria-pressed="${!!other}">${icon('plus')} ${esc(tr('غيره'))}</button></div>
    ${other ? `<input id="sb-reason" class="input ndm-reason" maxlength="80" data-sb-reason value="${esc(R.includes(st.reason) ? '' : st.reason)}" placeholder="${esc(tr('اكتب السبب'))}" aria-label="${esc(tr('السبب (اختياري)'))}" autocomplete="off">` : ''}
    ${urgent ? `<div class="ndm-note">${icon('bell')}<span>${esc(tr('رئيس القسم يوصله تنبيه بالاستئذان تلقائيًا.'))}</span></div>` : ''}
    <button type="button" class="btn ndm-send ${urgent ? 'danger' : 'primary'}" data-sb-act="send" ${n ? '' : 'disabled'}>${icon('send')} ${esc(send)}</button>`;
}
/** الإعدادات (08): بطاقة المعلم، الرصد، المظهر واللغة، البيانات، الحساب، أخرى — كل ميزات الإعدادات القديمة باقية */
function ndmSettings() {
  const st = S.settings;
  const seg = (key, opts) => `<div class="seg ndm-seg sm" role="group">${opts.map(([v, l]) => `<button type="button" data-act="set" data-key="${key}" data-v="${v}" aria-pressed="${String(st[key]) === String(v)}">${esc(l)}</button>`).join('')}</div>`;
  const ico = (h) => `<span class="ndm-ico">${h}</span>`;
  const btn = (attrs, ic, title, small = '', end = icon('fwd')) => `<button type="button" class="list-item" ${attrs}>${ico(ic)}<span class="grow"><strong>${title}</strong>${small ? `<small>${small}</small>` : ''}</span>${end}</button>`;
  const sw = (key, ic, label, hint = '') => `<label class="list-item">${ico(ic)}<span class="grow"><strong>${esc(label)}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</span><input type="checkbox" class="switch" data-setting-bool="${key}" ${st[key] ? 'checked' : ''}></label>`;
  const line = (ic, title, end) => `<div class="list-item ndm-segrow">${ico(ic)}<span class="grow"><strong>${esc(title)}</strong></span>${end}</div>`;
  const name = String(st.teacher || (C.session && C.session.u) || '').trim();
  const nC = S.classes.length;
  const cc = nC === 1 ? tr('صف واحد') : nC === 2 ? tr('صفّان') : nC ? T`${ar(nC)} صفوف` : '';
  const unit = C.session && C.dept ? deptName(C.dept) : st.subject ? subjectLabel(st.subject) : '';
  const head = C.role === 'head' && C.session;
  const inst = platform.isNative ? tr('مثبّت كتطبيق أندرويد') : platform.isStandalone ? tr('مثبّت على الشاشة الرئيسية') : tr('يعمل داخل المتصفح');
  const bak = S.meta.lastBackupAt ? T`آخر نسخة ${sinceText(S.meta.lastBackupAt)}` : tr('لم تحفظ نسخة بعد');
  return `${appbar({ title: tr('الإعدادات'), backBtn: false, save: true })}
  <div class="wrap stack ndm-set">
    <div class="card ndm-prof"><span class="ndm-avt" aria-hidden="true">${esc(name.charAt(0) || '·')}</span><span class="grow"><b dir="auto">${esc(name || tr('أهلًا بك'))}</b>${unit || cc ? `<small>${esc([unit, cc].filter(Boolean).join(' · '))}</small>` : ''}${C.session ? `<small class="ndm-sync"><i class="dot s-${C.state}" aria-hidden="true"></i><span data-cloud-state>${esc(tr(CLOUD_TEXT[C.state] || ''))}</span></small>` : ''}</span></div>

    <div class="section-title">${esc(tr('طريقة الرصد'))}</div>
    <div class="list">
      ${line(mIcon('grid'), tr('إدخال الدرجة'), seg('inputMode', [['chips', tr('لوحة الأرقام')], ['fields', tr('كتابة الرقم')]]))}
      ${sw('autoAdvance', icon('refresh'), tr('الانتقال التلقائي'), tr('للخانة التالية بعد كل درجة، ثم الطالب التالي'))}
      ${sw('haptics', icon('bell'), tr('الاهتزاز الخفيف'))}
    </div>

    <div class="section-title">${esc(tr('المظهر واللغة'))}</div>
    <div class="list">
      ${line(ndIcon('moon'), tr('المظهر'), seg('theme', [['light', tr('فاتح')], ['dark', tr('داكن')], ['auto', tr('تلقائي')]]))}
      ${REMOTE ? '' : line(mIcon('globe'), tr('اللغة'), `<div class="seg ndm-seg sm" role="group"><button type="button" data-act="set-lang" data-v="ar" aria-pressed="${lang() === 'ar'}">العربية</button><button type="button" data-act="set-lang" data-v="en" aria-pressed="${lang() === 'en'}">English</button></div>`)}
      ${line(mIcon('text'), tr('حجم الخط'), seg('textScale', [['normal', tr('عادي')], ['large', tr('كبير')]]))}
    </div>

    <div class="section-title">${esc(tr('البيانات'))}</div>
    <div class="list">
      ${btn('data-act="backup"', icon('download'), esc(tr('النسخة الاحتياطية')), esc(bak))}
      ${btn('data-act="restore"', icon('upload'), esc(tr('استرجاع نسخة')))}
      ${C.session ? btn('data-act="school-code"', mIcon('key'), esc(tr('رمز المدرسة')), '', S.meta.schoolCode ? `<span class="ndm-ok">${esc(tr('مفعّل'))} ${icon('check')}</span>` : `<span class="ndm-warn">${esc(tr('غير مفعّل'))}</span>`) : ''}
      ${btn('data-act="nav" data-to="tools"', icon('shield'), esc(tr('الإدارة')), esc(tr('إنشاء الصفوف من ملف، النقل والتسليم، حذف البيانات')))}
    </div>

    ${CLOUD_ON ? `<div class="section-title">${esc(tr('الحساب والمزامنة'))}</div><div class="list">${C.session
      ? `${btn('data-act="dept" data-testid="dept-row"', icon('users'), esc(tr('القسم')), C.dept ? esc(deptName(C.dept)) : esc(tr('لم تختره بعد — اختره لتظهر لك شعب قسمك')))}
        ${btn('data-act="cloud-account"', icon('edit'), esc(tr('تغيير اسم المستخدم أو كلمة السر')), `<span dir="ltr">${esc(C.session.u)}</span>`)}
        ${C.resetter ? btn('data-act="reset-pass"', icon('lock'), esc(tr('كلمة سر جديدة لمعلم')), esc(tr('أنت مسؤول كلمات السر — لمعلم نسى كلمة سره'))) : ''}
        ${btn('data-act="cloud-sync"', icon('refresh'), esc(tr('مزامنة الآن')), esc(C.session.eph ? tr('جلسة مؤقتة: لا يُحفظ شيء على هذا الجهاز') : tr('درجاتك على هذا الجهاز + نسخة مشفّرة في حسابك')), '')}
        ${btn('data-act="cloud-logout"', icon('logout'), esc(tr('خروج من الحساب')), '', '')}`
      : btn('data-act="cloud-login"', icon('cloud'), esc(tr('تسجيل الدخول')), esc(tr('احفظ درجاتك مشفّرة واستخدمها من الكمبيوتر — بدون ربط ولا QR')))}</div>` : ''}

    <div class="section-title">${esc(tr('أخرى'))}</div>
    <div class="list">
      ${head ? btn('data-act="nav" data-to="dept"', icon('shield'), esc(tr('القسم')), esc(tr('متابعة المعلمين والشعب والاحتياط'))) : ''}
      ${head || REMOTE ? '' : btn('data-act="nav" data-to="live"', icon('monitor'), esc(IOS_WEB ? tr('الكمبيوتر') : tr('العرض')), esc(tr('اعرض الدرجات على الكمبيوتر أو البروجكتر')))}
      ${btn('data-act="go" data-to="guide"', icon('phone'), esc(tr('إرشادات التثبيت')), `${esc(tr('آيفون وأندرويد'))} · ${esc(inst)}`)}
      ${btn('data-act="tour"', icon('sparkle'), esc(tr('إعادة الجولة التعريفية')))}
    </div>

    <div class="section-title">${esc(tr('بياناتي'))}</div>
    <div class="card stack">
      <div class="field"><label for="s-teacher">${esc(tr('اسم المعلم'))}</label><input id="s-teacher" class="input" data-setting="teacher" value="${esc(st.teacher)}" placeholder="${esc(tr('اكتب اسمك'))}" autocomplete="name"></div>
      <div class="field"><label for="s-subject">${esc(tr('المادة (المجال الدراسي)'))}</label><input id="s-subject" class="input" data-setting="subject" value="${esc(subjectLabel(st.subject))}" placeholder="${esc(tr('مثل: الحاسوب'))}"></div>
      <div class="field"><label for="s-year">${esc(tr('العام الدراسي'))}</label><input id="s-year" class="input" data-setting="year" value="${esc(st.year)}" placeholder="${esc(tr('مثل: 2026 / 2027'))}"></div>
      <p class="hint">${esc(tr('تظهر في رأس الكشوف والتقارير وبطاقة الطالب.'))}</p>
    </div>

    ${REMOTE ? '' : `<div class="section-title">${esc(tr('التحديثات'))}</div><div class="card stack" data-testid="update-card">${updateCardHTML()}</div>`}

    ${REMOTE ? '' : T`<details class="card advanced">
      <summary>${icon('gear')} خيارات متقدمة (للفني فقط)</summary>
      <p class="hint">لا يحتاجها المعلم عادةً: رابط صفحة العرض مضبوط مسبقًا، والاتصال يعمل بدون خادم TURN في أغلب الشبكات.</p>
      <div class="field"><label for="s-view">رابط صفحة العرض</label><input id="s-view" class="input" dir="ltr" data-setting="viewUrl" value="${esc(st.viewUrl)}" placeholder="${esc(defaultViewUrl() || 'https://…/view.html')}"></div>
      <div class="field"><label for="s-turn">خادم TURN</label><input id="s-turn" class="input" dir="ltr" data-setting="turnUrl" value="${esc(st.turnUrl)}" placeholder="turn:example.com:3478"></div>
      <div class="meta-grid" style="grid-template-columns:1fr 1fr">
        <div class="field"><label for="s-tu">اسم المستخدم</label><input id="s-tu" class="input" dir="ltr" data-setting="turnUser" value="${esc(st.turnUser)}" autocomplete="off"></div>
        <div class="field"><label for="s-tp">كلمة المرور</label><input id="s-tp" class="input" dir="ltr" type="password" data-setting="turnPass" value="${esc(st.turnPass)}" autocomplete="off"></div>
      </div>
    </details>`}
    <p class="hint" style="text-align:center;margin:16px 0">${icon('shield')} ${REMOTE ? tr('وضع الإدارة: البيانات محفوظة في جوالك، ولا شيء يُحفظ على هذا الكمبيوتر.') : (C.session ? tr('درجاتك على هذا الجهاز، ونسخة مشفّرة بكلمة سرك في حسابك.') : tr('لا حسابات: كل الدرجات على هذا الجهاز فقط.'))}</p>
  </div>`;
}

// ----- نوافذ شاشة الرصد (الجوال) -----
function showWeekPicker(p) {
  if (ND_M) { ndmWeekSheet(p); return; }
  const c = cls(p.id); const d = dataOf(c.id); const n = c.names.length;
  const cell = (w) => {
    const done = weekComplete(d, w, n);
    const rem = weekRemaining(d, w, n);
    const started = rem < n;
    const meta = getWeekMeta(d, w);
    return T`<button type="button" class="wk ${done ? 'done' : ''}${ND_M && started && !done ? ' part' : ''} ${p.tab === w ? 'on' : ''}" data-act="tab" data-tab="${w}">
      <b>أسبوع ${ar(w)}</b><small>${done ? tr('✓ مكتمل') : started ? T`باقي ${ar(rem)}` : tr('لم يبدأ')}${meta.date ? ` · ${esc(meta.date)}` : ''}</small></button>`;
  };
  const finDone = !finalsRemaining(d, n);
  const s = openSheet(T`<h2>اختر الأسبوع</h2>
    <div class="wk-grid">${[...Array(ALL_WEEKS).keys()].map((x) => cell(x + 1)).join('')}</div>
    <button type="button" class="wk wide ${finDone ? 'done' : ''} ${p.tab === 'fin' ? 'on' : ''}" data-act="tab" data-tab="fin"><b>الدرجات النهائية</b><small>${finDone ? tr('✓ مكتملة') : T`باقي ${ar(finalsRemaining(d, n))}`}</small></button>`, { label: tr('اختر الأسبوع') });
  s.sheet.addEventListener('click', (e) => { if (e.target.closest('[data-act="tab"]')) setTimeout(() => s.close(), 0); });
}

function showWeekTools(p) {
  const c = cls(p.id); const d = dataOf(c.id);
  if (p.tab === 'fin') return;
  const meta = getWeekMeta(d, p.tab);
  const s = openSheet(T`<h2>خيارات الأسبوع ${ar(p.tab)}</h2>
    <div class="stack">
      <div class="field"><label for="wdate">التاريخ</label><div class="row"><input id="wdate" class="input grow" data-meta="date" value="${esc(meta.date)}" placeholder="مثال: 12/10" autocomplete="off"><button type="button" class="btn" data-act="today">${icon('calendar')} اليوم</button></div></div>
      <div class="field"><label for="wlesson">عنوان الدرس</label><input id="wlesson" class="input" data-meta="lesson" value="${esc(meta.lesson)}" placeholder="اكتب عنوان الدرس" autocomplete="off"></div>
      <div class="field"><span class="label">تعبئة سريعة (الخانات الفارغة فقط)</span>
        <div class="fill-grid" style="--n:${CRIT.length}">${CRIT.map((cr, k) => `<button type="button" class="btn soft" data-act="fill" data-k="${k}">${esc(cr.label)} ${ar(CONFIG.itemMax)}</button>`).join('')}
        <button type="button" class="btn success" data-act="fill" data-k="all">${icon('check')} الكل ${ar(CONFIG.itemMax)}</button></div></div>
    </div>
    <div class="actions"><button type="button" class="btn primary" data-x autofocus>تم</button></div>`, { label: tr('خيارات الأسبوع'), onClose: () => {
    // نحفظ قيم الحقول عند الإغلاق أيضًا (لو أُغلقت النافذة قبل وصول حدث الكتابة)
    let changed = false;
    const dn = dataOf(c.id); // بيانات الصف الحالية (لا نسخة قديمة التُقطت عند فتح النافذة)
    s.sheet.querySelectorAll('[data-meta]').forEach((inp) => { if (getWeekMeta(dn, p.tab)[inp.dataset.meta] !== inp.value) { setWeekMeta(dn, p.tab, inp.dataset.meta, inp.value); changed = true; } });
    if (changed) { markDirty(c.id); livePatchMeta(c.id, p.tab); }
    if (route().name === 'class') rerenderList();
  } });
  s.sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-x]') || e.target.closest('[data-act="fill"]')) setTimeout(() => s.close(), 0);
  });
}

function showClassMenu(p) {
  const c = cls(p.id);
  const item = (act, ic, t, sub, extra = '') => `<button type="button" class="list-item" data-act="${act}" data-id="${c.id}" ${extra}>${icon(ic)}<span class="grow"><strong>${t}</strong><small>${sub}</small></span></button>`;
  const s = openSheet(T`<h2>${esc(c.label)}</h2>
    <div class="list">
      ${ND_M && typeof p.tab === 'number' ? item('week-tools', 'calendar', T`خيارات الأسبوع ${ar(p.tab)}`, tr('التاريخ وعنوان الدرس، وتعبئة بند واحد')) : ''}
      ${item('add-student', 'plus', tr('إضافة طالب جديد'), tr('طالب جاء من مدرسة ثانية — ينضاف حسب الترتيب الأبجدي'))}
      ${item('edit-class', 'users', tr('الطلاب'), tr('إضافة، تعديل الأسماء، حذف، ترتيب'))}
      ${item('export-xlsx', 'sheet', tr('تصدير Excel'), tr('كشف متابعة غير نهائي — في أي وقت'))}
      ${item('go-live', 'monitor', tr('عرض على الكمبيوتر'), tr('اعرض الدرجات على البروجكتر'))}
      ${C.share && secKey(c) ? item('move-class', 'send', tr('نقل الصف لمعلم آخر'), tr('يصله فورًا بكل طلابه ودرجاته — بلا ملفات')) : item('handover', 'send', tr('تسليم الصف لمعلم آخر'), tr('كل الطلاب مع الدرجات والغياب والملاحظات'))}
      ${item('go', 'move', tr('نقل طلاب'), tr('طالب أو أكثر لمعلم آخر أو لصف آخر'), 'data-to="transferOut"')}
      ${item('go', 'inbox', tr('استقبال طلاب منقولين'), tr('من ملف أرسله معلم آخر'), 'data-to="transferIn"')}
    </div>
    <div class="list danger-list" style="margin-top:12px">
      ${item('delete-class-id', 'trash', tr('حذف الصف'), tr('مع كل درجاته — تقدر تتراجع بعدها'))}
    </div>
    <div class="actions"><button type="button" class="btn" data-x>إغلاق</button></div>`, { label: tr('خيارات الصف') });
  if (ND_M) s.sheet.classList.add('ndm-sheet');
  s.sheet.addEventListener('click', (e) => { if (e.target.closest('[data-act]') || e.target.closest('[data-x]')) setTimeout(() => s.close(), 0); });
}

function rerenderList() {
  const r = route();
  if (r.name !== 'class') return render();
  const c = cls(r.p.id);
  const box = document.getElementById('cls-body');
  if (!box || !c) return render();
  const active = document.activeElement && document.activeElement.matches('[data-search]');
  const pos = active ? document.activeElement.selectionStart : null;
  // نحفظ مكان التمرير (الصفحة وجدول الطلاب) ونرجعه بعد إعادة الرسم — حتى لا تقفز الصفحة لأعلى عند نجمة/غياب/درجة
  const keyOf = (el) => `${el.tagName}#${el.id}.${el.className}`;
  const scrollers = [...box.querySelectorAll('*')].filter((el) => el.scrollTop || el.scrollLeft).map((el) => [keyOf(el), el.scrollTop, el.scrollLeft]);
  const winY = window.scrollY;
  box.innerHTML = r.p.tab === 'fin' ? finTab(c, dataOf(c.id)) : weekTab(c, dataOf(c.id), r.p.tab);
  if (scrollers.length) {
    const all = [...box.querySelectorAll('*')];
    for (const [key, top, left] of scrollers) {
      const el = all.find((x) => keyOf(x) === key);
      if (el) { el.scrollTop = top; el.scrollLeft = left; }
    }
  }
  if (window.scrollY !== winY) window.scrollTo(0, winY);
  // الكمبيوتر: البحث في الرأس (خارج المنطقة المعاد رسمها) فيبقى مركّزًا كما هو
  const sIn = active && box.querySelector('[data-search]');
  if (sIn) { sIn.focus(); try { sIn.setSelectionRange(pos, pos); } catch { /* */ } }
  // الكمبيوتر: حالة الأسبوع في الرأس (خارج منطقة الجدول التي أُعيد رسمها)
  const hs = WIDE.matches && document.querySelector('.hdr-status');
  if (hs) { const d = dataOf(c.id); const n = c.names.length; const w = r.p.tab;
    hs.innerHTML = w === 'fin' ? (finalsRemaining(d, n) ? T`<span class="status-pill">${icon('warn')} باقي ${ar(finalsRemaining(d, n))} من ${ar(n)} طالب</span>` : T`<span class="status-pill ok">${icon('checkCircle')} اكتملت الدرجات النهائية</span>`) : weekStatusHTML(d, w, n); }
  const sub = document.getElementById('week-sub');
  if (sub) { const d = dataOf(c.id); const n = c.names.length; const w = r.p.tab;
    sub.textContent = w === 'fin' ? (finalsRemaining(d, n) ? T`باقي ${ar(finalsRemaining(d, n))}` : tr('مكتملة ✓')) : (weekComplete(d, w, n) ? tr('مكتمل ✓') : T`باقي ${ar(weekRemaining(d, w, n))} من ${ar(n)}`); }
  paintNdHead();
}

async function onScoreAction(act, el, p) {
  const c = cls(p.id); const w = p.tab; const i = +el.dataset.idx;
  const d = dataOf(c.id);
  if (act === 'full') {
    const prev = getItems(d, w, i);
    const wasDone = studentComplete(d, w, i);
    for (let k = 0; k < ITEMS; k++) setItem(d, w, i, k, CONFIG.itemMax);
    markDirty(c.id); livePatchItems(c.id, w, i);
    haptic('success');
    refreshStudent(c, w, i, { rerenderInputs: true });
    toast(T`${c.names[i].split(' ')[0]}: كامل`, { ms: 6000, action: { label: tr('تراجع'), fn: () => { prev.forEach((v, k) => setItem(dataOf(c.id), w, i, k, v)); markDirty(c.id); livePatchItems(c.id, w, i); if (route().name === 'class') repaintRow(c, w, i); } } });
    if (!wasDone) { advanceFrom(c, w, i); hideIfMissingOnly(i); }
    return;
  }
  const k = +el.dataset.k;
  let v;
  if (act === 'chip') {
    v = +el.dataset.v;
    if (getItems(d, w, i)[k] === v) v = null; // ضغطة ثانية على نفس الرقم تمسحه
  } else {
    const res = await keypad({ title: `${CRIT[k].label} — ${c.names[i]}`, max: CONFIG.itemMax, value: getItems(d, w, i)[k] });
    if (!res) return;
    v = res.value;
  }
  const { wasDone, nowDone } = changeItem(c, w, i, k, v);
  haptic('light');
  refreshStudent(c, w, i, { rerenderInputs: true });
  if (!wasDone && nowDone) { advanceFrom(c, w, i); hideIfMissingOnly(i); }
}

// يربط ترتيب الطلاب وقت التعبئة (before) بالترتيب الحالي (now): old index → new index أو null إن تعذّر.
// ١) نفس المكان ونفس الاسم ٢) نفس الاسم بالترتيب (الأسماء المكررة: الأول للأول والثاني للثاني)
// ٣) طالب غُيّر اسمه في مكانه — فقط إن لم يُعَد ترتيب القائمة (كل من طابق بقي في مكانه ونفس العدد)،
//    أو طالب واحد فقط تغيّر اسمه وإن أُعيد الترتيب. غير ذلك: null (لا نخمّن، ويُبلَّغ المعلم)
function mapStudentsSince(before, now) {
  const map = new Array(before.length).fill(null);
  const used = new Set();
  const same = before.length === now.length;
  if (same) before.forEach((nm, j) => { if (now[j] === nm) { map[j] = j; used.add(j); } });
  before.forEach((nm, j) => {
    if (map[j] != null) return;
    const x = now.findIndex((v, y) => v === nm && !used.has(y));
    if (x >= 0) { map[j] = x; used.add(x); }
  });
  const inPlace = same && map.every((x, j) => x == null || x === j);
  if (inPlace) {
    const old = new Set(before);
    map.forEach((x, j) => { if (x == null && !used.has(j) && !old.has(now[j])) { map[j] = j; used.add(j); } });
  } else if (same) {
    // أُعيد الترتيب لكن طالب واحد فقط تغيّر اسمه: لا لبس فيه
    const lostOld = map.map((x, j) => (x == null ? j : -1)).filter((j) => j >= 0);
    const freeNow = now.map((_, y) => y).filter((y) => !used.has(y));
    if (lostOld.length === 1 && freeNow.length === 1) map[lostOld[0]] = freeNow[0];
  }
  return map;
}
async function quickFill(p, which) {
  const c = cls(p.id); const w = p.tab; const d = dataOf(c.id);
  const ks = which === 'all' ? CRIT.map((_, k) => k) : [+which];
  const plan = [];
  c.names.forEach((_, i) => {
    if (isAbsent(d, w, i)) return; // الغائب لا يُعبَّأ
    const vals = getItems(d, w, i);
    ks.forEach((k) => { if (vals[k] == null) plan.push([i, k]); });
  });
  if (!plan.length) { toast(tr('لا توجد خانات فارغة لتعبئتها')); return; }
  const label = which === 'all' ? tr('كل البنود') : CRIT[+which].label;
  const who = new Set(plan.map(([i]) => i)).size;
  const ok = await confirmDialog({ title: T`تعبئة ${label} بـ ${ar(CONFIG.itemMax)}؟`, text: T`سيوضع ${ar(CONFIG.itemMax)} في ${cells(plan.length)} فارغة لـ ${students(who)} في الأسبوع ${ar(w)}. الخانات التي فيها درجات والطلاب الغائبون لا يتغيرون، ويمكنك التراجع بعدها.`, ok: tr('عبّئ') });
  if (!ok) return;
  plan.forEach(([i, k]) => setItem(d, w, i, k, CONFIG.itemMax));
  markDirty(c.id);
  const touched = [...new Set(plan.map(([i]) => i))];
  touched.forEach((i) => livePatchItems(c.id, w, i));
  haptic('success');
  // التراجع يتبع الطالب (لو تغيّر الترتيب أو أُضيف طالب)، ولا يمس خانة عدّلها المعلم بعد التعبئة ولا طالبًا صار غائبًا
  const namesAt = c.names.slice();
  const undo = () => {
    S.ui.undo = null;
    const cc = cls(c.id);
    if (!cc) return;
    const dd = dataOf(cc.id);
    const map = mapStudentsSince(namesAt, cc.names);
    const changed = new Set();
    const lost = new Set();
    plan.forEach(([i0, k]) => {
      const i = map[i0];
      if (i == null) { lost.add(i0); return; }
      if (isAbsent(dd, w, i)) return;
      if (getItems(dd, w, i)[k] === CONFIG.itemMax) { setItem(dd, w, i, k, null); changed.add(i); }
    });
    if (changed.size) { markDirty(cc.id); changed.forEach((i) => livePatchItems(cc.id, w, i)); }
    if (route().name === 'class') { rerenderList(); refreshChip(cc, w); refreshAside(); }
    if (lost.size) toast(T`تم التراجع — ما عدا ${students(lost.size)} تغيّر اسمهم أو ترتيبهم؛ راجع درجاتهم بنفسك`, { err: true, ms: 6000 });
    else toast(tr('تم التراجع'));
  };
  // يبقى زر التراجع ظاهرًا في شريط الإجراءات حتى تعبئة أخرى أو تغيير الأسبوع
  S.ui.undo = { classId: c.id, week: w, label: which === 'all' ? T`الكل ${ar(CONFIG.itemMax)}` : `${CRIT[+which].short} ${ar(CONFIG.itemMax)}`, fn: undo };
  rerenderList(); refreshChip(c, w); refreshAside();
  toast(T`عُبّئت ${cells(plan.length)} (${label})`, { action: { label: tr('تراجع'), fn: () => S.ui.undo && S.ui.undo.fn === undo && undo() } });
}

// ===== اختيار طالب عشوائي للإجابة (عجلة تدور)، ثم درجة المشاركة =====
// الغائب لا يُختار، ولا يتكرر طالب حتى يأخذ الجميع دورهم (جولة لكل صف وأسبوع، في الذاكرة فقط)
const PART_K = Math.max(0, CONFIG.criteria.findIndex((cr) => cr.key === 'p'));
const pickedRound = new Map(); // `${classId}:${week}` → Set
const SPIN_MS = 4200;
const WHEEL_R = 98;
const WHEEL_COLORS = 6; // seg0…seg5 في app.css
// مسار شريحة رقم j من n (تبدأ من الأعلى مع عقارب الساعة)
function wheelSegPath(j, n) {
  const R = WHEEL_R; const a = 360 / n;
  const pt = (deg) => { const t = (deg * Math.PI) / 180; return `${(100 + R * Math.sin(t)).toFixed(2)} ${(100 - R * Math.cos(t)).toFixed(2)}`; };
  return `M100 100 L${pt(j * a)} A${R} ${R} 0 ${a > 180 ? 1 : 0} 1 ${pt((j + 1) * a)} Z`;
}
// العجلة: شريحة لكل طالب حاضر. الاسم الأول على الشريحة، وإن كثر الطلاب (أكثر من ٢٤) رقم الطالب عند الحافة
// والاسم الكامل يظهر في البطاقة تحت العجلة أثناء الدوران
function wheelSVG(c, all) {
  const n = all.length; const R = WHEEL_R; const a = 360 / n;
  const big = n > 24;
  const fs = n <= 8 ? 12 : n <= 14 ? 10 : n <= 24 ? 8.5 : n <= 40 ? 7 : 5.6;
  const label = (i) => {
    if (big) return ar(i + 1);
    const first = String(c.names[i] || '').split(' ')[0];
    return esc(first.length > 9 ? first.slice(0, 8) + '…' : first);
  };
  const ty = (100 - R * (big ? 0.87 : 0.6)).toFixed(1);
  const segs = all.map((i, j) => {
    // ٦ ألوان بالتناوب (والأخيرة لا تشبه الأولى المجاورة لها)
    const cls = `seg seg${n > 1 && j === n - 1 && j % WHEEL_COLORS === 0 ? 3 : j % WHEEL_COLORS}`;
    const shape = n === 1 ? `<circle cx="100" cy="100" r="${R}" class="${cls}"/>` : `<path class="${cls}" d="${wheelSegPath(j, n)}"/>`;
    const mid = (j * a + a / 2).toFixed(2);
    // الاسم على نصف قطر الشريحة، والرقم (في الصفوف الكبيرة) مماسّ للحافة
    const tf = big ? `rotate(${mid} 100 100)` : `rotate(${mid} 100 100) rotate(90 100 ${ty})`;
    return `${shape}<text class="seg-t" x="100" y="${ty}" font-size="${fs}" transform="${tf}" text-anchor="middle" dominant-baseline="central">${label(i)}</text>`;
  }).join('');
  return `<svg viewBox="0 0 200 200" aria-hidden="true" class="${n > 40 ? 'thin' : ''}">${segs}<path class="seg-win" d=""/></svg>`;
}
// إطار العجلة الثابت: حلقة داكنة عليها لمبات صغيرة تومض عند ظهور الطالب
function wheelRimSVG() {
  const B = 20;
  const bulbs = Array.from({ length: B }, (_, k) => {
    const t = ((k + 0.5) * 2 * Math.PI) / B;
    return `<circle class="bulb b${k % 2}" cx="${(100 + 95.6 * Math.sin(t)).toFixed(2)}" cy="${(100 - 95.6 * Math.cos(t)).toFixed(2)}" r="2.1"/>`;
  }).join('');
  return `<svg class="rp-rim" viewBox="0 0 200 200" aria-hidden="true"><circle class="rim" cx="100" cy="100" r="99.5"/>${bulbs}</svg>`;
}
// قصاصات احتفال خفيفة على canvas (بلا مكتبات)، تنطلق من (ox, oy) ثم تسقط وتختفي — نفس ألوان احتفال شاشة العرض
function wheelConfetti(ox, oy) {
  const W = window.innerWidth; const H = window.innerHeight;
  const cv = document.createElement('canvas');
  const ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  cv.className = 'rp-confetti'; cv.setAttribute('aria-hidden', 'true');
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  ctx.scale(dpr, dpr);
  document.querySelector('canvas.rp-confetti')?.remove();
  document.body.appendChild(cv);
  const colors = ['#f5b301', '#ff5d5d', '#3ecf8e', '#4c8dff', '#c77dff'];
  const wide = W >= 700; const N = wide ? 110 : 70; const pow = wide ? 1.35 : 1;
  const ps = Array.from({ length: N }, (_, k) => {
    const ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.7; const sp = (4 + Math.random() * 9) * pow;
    return { x: ox, y: oy, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 3 * pow, w: 5 + Math.random() * 5, h: 8 + Math.random() * 8, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.35, c: colors[k % colors.length], dot: k % 4 === 0 };
  });
  const LIFE = 2400; const t0 = performance.now(); let last = t0;
  const step = (now) => {
    const t = now - t0; const dt = Math.min(3, (now - last) / 16.67); last = now;
    if (t >= LIFE || !cv.isConnected) { cv.remove(); return; }
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = t > LIFE * 0.65 ? Math.max(0, 1 - (t - LIFE * 0.65) / (LIFE * 0.35)) : 1;
    const drag = Math.pow(0.975, dt);
    for (const p of ps) {
      p.vx *= drag; p.vy = p.vy * drag + 0.3 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt;
      ctx.fillStyle = p.c;
      if (p.dot) { ctx.beginPath(); ctx.arc(p.x, p.y, p.w / 2, 0, 6.29); ctx.fill(); continue; }
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.scale(1, Math.cos(p.r * 2.3)); // تقلّب القصاصة
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function openRandomPick(p) {
  const c = cls(p.id); const w = p.tab;
  if (!c || typeof w !== 'number') return;
  const key = c.id + ':' + w;
  const s = openSheet(T`<h2>${icon('shuffle')} اختيار عشوائي</h2>
    <div class="rp-wheel">${wheelRimSVG()}<div class="rp-disc" data-wheel></div><span class="rp-hub" aria-hidden="true"></span><span class="rp-pointer" aria-hidden="true"><svg viewBox="0 0 30 38"><path d="M15 37 L3.6 16 A12.6 12.6 0 1 1 26.4 16 Z"/><circle cx="15" cy="12.5" r="4.4"/></svg></span></div>
    <div data-rp></div>`, { label: tr('اختيار عشوائي') });
  const box = s.sheet.querySelector('[data-rp]');
  const wheelBox = s.sheet.querySelector('[data-wheel]');
  const wheelEl = s.sheet.querySelector('.rp-wheel');
  const pointer = s.sheet.querySelector('.rp-pointer');
  let cur = null; let fresh = false; let saved = false; let spinning = false;
  let rot = 0; let wheelFor = ''; let pop = false;
  const present = () => c.names.map((_, i) => i).filter((i) => !isAbsent(dataOf(c.id), w, i));
  // يبقى التركيز داخل النافذة بعد إعادة الرسم (حتى يعمل Escape) — نفس الزر إن وُجد، وإلا النافذة نفسها
  s.sheet.tabIndex = -1;
  const keepFocus = (fn) => {
    const a = document.activeElement;
    const was = a && (box.contains(a) || a === document.body || a === s.sheet);
    const sel = a && box.contains(a) ? (a.dataset.rv != null ? `[data-rv="${a.dataset.rv}"]` : a.hasAttribute('data-rp-next') ? '[data-rp-next]' : null) : null;
    fn();
    if (!was || !s.sheet.isConnected) return;
    const t = sel && box.querySelector(sel);
    if (t && !t.disabled) t.focus({ preventScroll: true }); else if (document.activeElement !== s.sheet) s.sheet.focus({ preventScroll: true });
  };
  const paint = () => keepFocus(paintNow);
  const paintNow = () => {
    const all = present();
    if (!all.length) { box.innerHTML = T`<p class="hint">لا يوجد طلاب حاضرون في هذا الأسبوع</p>`; wheelBox.innerHTML = ''; return; }
    const used = pickedRound.get(key) || new Set();
    const v = cur == null || spinning ? null : getItems(dataOf(c.id), w, cur)[PART_K];
    const dis = spinning ? 'disabled' : '';
    box.innerHTML = T`
      <div class="rp-card${spinning ? ' spin' : ''}${pop ? ' win' : ''}" aria-live="polite">
        ${spinning || cur == null ? T`<span class="rp-num num" data-tick-num aria-hidden="true">&nbsp;</span><b class="rp-name muted" data-tick aria-hidden="true">&nbsp;</b><span class="sr-only">العجلة تدور…</span>` : `<span class="rp-num num">${ar(cur + 1)}</span><b class="rp-name">${esc(c.names[cur])}</b>`}
        <small class="muted">اختير ${ar(used.size)} من ${ar(all.length)}${fresh ? ' · ' + tr('جولة جديدة') : ''}</small>
      </div>
      <div class="rp-label"><b>درجة ${esc(CRIT[PART_K].label)} — الأسبوع ${ar(w)}</b>${saved ? T`<span class="rp-ok">حُفظت ✓</span>` : ''}</div>
      <div class="score-chips rp-scores" role="group" aria-label="${esc(CRIT[PART_K].label)}">${CONFIG.chipValues.map((x) => `<button type="button" class="sc" data-rv="${x}" aria-pressed="${v === x}" ${dis}>${ar(x)}</button>`).join('')}</div>
      <div class="actions"><button type="button" class="btn primary" data-rp-next ${dis}>${icon('shuffle')} لفّ العجلة مرة ثانية</button></div>`;
  };
  const pick = () => {
    if (spinning) return;
    const all = present();
    if (!all.length) { paint(); return; }
    let used = pickedRound.get(key) || new Set();
    let pool = all.filter((i) => !used.has(i));
    fresh = !pool.length;
    if (fresh) { used = new Set(); pool = all; } // الكل أخذ دوره: جولة جديدة
    pickedRound.set(key, used);
    cur = pool[Math.floor(Math.random() * pool.length)];
    used.add(cur); saved = false;
    // العجلة تُرسم من جديد فقط إن تغيّر الحاضرون (غياب أثناء الحصة)
    const sig = all.join(',');
    if (sig !== wheelFor) { wheelBox.innerHTML = wheelSVG(c, all); wheelFor = sig; }
    const g = wheelBox.querySelector('svg');
    const n = all.length; const a = 360 / n; const j = all.indexOf(cur);
    // تتوقف العجلة ومنتصف شريحة الطالب (مع إزاحة بسيطة) تحت المؤشر في الأعلى
    const target = -(j * a + a / 2 + (Math.random() - 0.5) * a * 0.6);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = rot;
    rot = Math.ceil(rot / 360) * 360 + (reduce ? 0 : 360 * 6) + (((target % 360) + 360) % 360);
    const win = g.querySelector('.seg-win');
    // إبراز شريحة الطالب المختار (والباقي يخفت)
    const mark = (on) => {
      wheelEl.classList.toggle('done', on);
      g.querySelectorAll('.seg.win').forEach((el) => el.classList.remove('win'));
      if (on) g.querySelectorAll('.seg')[j]?.classList.add('win');
      win.setAttribute('d', on && n > 1 ? wheelSegPath(j, n) : '');
    };
    if (reduce) { g.style.transform = `rotate(${rot}deg)`; mark(true); paint(); return; }
    mark(false);
    spinning = true; paint();
    // أثناء الدوران: البطاقة تعرض اسم الطالب الذي تحت المؤشر الآن، والمؤشر «يطقّ» عند كل شريحة
    const tickName = box.querySelector('[data-tick]'); const tickNum = box.querySelector('[data-tick-num]');
    const to = rot; const t0 = performance.now(); let lastSeg = -1; let lastTick = 0;
    const frame = (now) => {
      if (!s.sheet.isConnected) { spinning = false; return; }
      const t = Math.min(1, (now - t0) / SPIN_MS);
      const deg = from + (to - from) * (1 - Math.pow(1 - t, 3.6)); // تبدأ سريعة ثم تهدأ ببطء
      g.style.transform = `rotate(${deg.toFixed(2)}deg)`;
      const under = Math.min(n - 1, Math.floor(((((-deg) % 360) + 360) % 360) / a));
      if (under !== lastSeg) {
        lastSeg = under;
        if (tickName) { tickName.textContent = c.names[all[under]]; tickNum.textContent = ar(all[under] + 1); }
        if (now - lastTick > 70 && pointer.animate) {
          lastTick = now;
          pointer.animate([{ transform: 'rotate(-16deg)' }, { transform: 'rotate(0deg)' }], { duration: 110, easing: 'ease-out' });
        }
      }
      if (t < 1) { requestAnimationFrame(frame); return; }
      spinning = false;
      mark(true);
      haptic('success');
      pop = true; paint(); pop = false;
      const r = wheelEl.getBoundingClientRect();
      wheelConfetti(r.left + r.width / 2, r.top + r.height * 0.3);
      s.sheet.querySelector('[data-rv]')?.focus({ preventScroll: true });
    };
    requestAnimationFrame(frame);
  };
  s.sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-rp-next]') || e.target.closest('.rp-wheel')) { pick(); return; }
    const b = e.target.closest('[data-rv]');
    if (!b || cur == null || spinning) return;
    changeItem(c, w, cur, PART_K, +b.dataset.rv);
    haptic('light'); saved = true;
    if (route().name === 'class') refreshStudent(c, w, cur, { rerenderInputs: true });
    paint();
  });
  pick();
}

// الدرجات النهائية (المشاريع والعملي): الدرجة الكاملة لكل الفارغين، ثم يعدّل المعلم من لا يستحق
async function quickFillFin(p, which) {
  const c = cls(p.id); const d = dataOf(c.id);
  const ks = which === 'all' ? FINS.map((_, k) => k) : [+which];
  const plan = [];
  c.names.forEach((_, i) => {
    const fin = getFin(d, i);
    ks.forEach((k) => { if (fin[k] == null) plan.push([i, k]); });
  });
  if (!plan.length) { toast(tr('لا توجد خانات فارغة لتعبئتها')); return; }
  const label = which === 'all' ? tr('كل الدرجات النهائية') : FINS[+which].label;
  const who = new Set(plan.map(([i]) => i)).size;
  const ok = await confirmDialog({ title: T`تعبئة ${label} بالدرجة الكاملة؟`, text: T`ستوضع الدرجة الكاملة في ${cells(plan.length)} فارغة لـ ${students(who)}. الخانات التي فيها درجات لا تتغير، ويمكنك التراجع بعدها.`, ok: tr('عبّئ') });
  if (!ok) return;
  plan.forEach(([i, k]) => setFin(d, i, k, FINS[k].max));
  markDirty(c.id);
  const touched = [...new Set(plan.map(([i]) => i))];
  touched.forEach((i) => livePatchFin(c.id, i));
  haptic('success');
  const undo = () => {
    // ما عدّله المعلم بعد التعبئة يبقى كما هو
    plan.forEach(([i, k]) => { if (getFin(d, i)[k] === FINS[k].max) setFin(d, i, k, null); });
    markDirty(c.id);
    touched.forEach((i) => livePatchFin(c.id, i));
    S.ui.undo = null;
    rerenderList(); refreshChip(c, 'fin'); refreshAside();
    toast(tr('تم التراجع'));
  };
  S.ui.undo = { classId: c.id, week: 'fin', label: which === 'all' ? tr('الكل كامل') : `${FINS[+which].short || FINS[+which].label} ${ar(FINS[+which].max)}`, fn: undo };
  rerenderList(); refreshChip(c, 'fin'); refreshAside();
  toast(T`عُبّئت ${cells(plan.length)} (${label})`, { action: { label: tr('تراجع'), fn: () => S.ui.undo && S.ui.undo.fn === undo && undo() } });
}

// إدخال الحقول (الأرقام، البيانات، الإعدادات، البحث)
let searchTimer = null;
document.addEventListener('input', (e) => {
  const t = e.target;
  const r = route();
  if (t.matches('[data-score]')) return onScoreInput(t, r.p);
  if (t.matches('[data-meta]')) {
    setWeekMeta(dataOf(r.p.id), r.p.tab, t.dataset.meta, t.value);
    markDirty(r.p.id); livePatchMeta(r.p.id, r.p.tab);
    return;
  }
  if (t.matches('[data-search]')) {
    S.ui.search = t.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => (r.name === 'class' ? rerenderList() : (() => { const pos = t.selectionStart; render(); const s = main().querySelector('[data-search]'); if (s) { s.focus(); try { s.setSelectionRange(pos, pos); } catch { /* */ } } })()), 140);
    return;
  }
  if (t.matches('[data-setting]')) return onSettingInput(t.dataset.setting, t.value);
  if (t.matches('[data-draft-label]')) { r.p.draft.label = t.value; r.p.dirty = true; return; }
  if (t.matches('[data-name-row]')) { r.p.draft.rows[+t.dataset.nameRow].name = t.value; r.p.dirty = true; return; }
  if (t.matches('[data-new-label]')) { r.p.newLabel = t.value; return; }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  const r = route();
  if (t.matches('[data-setting-bool]')) { S.settings[t.dataset.settingBool] = t.checked; await saveSettingsNow(); if (t.dataset.settingBool === 'remindersOn' || t.dataset.settingBool === 'ttAuto') { await syncReminders(); render(); } return; }
  if (t.matches('[data-week-select]') && r.name === 'class') { S.ui.undo = null; r.p.tab = t.value === 'fin' ? 'fin' : +t.value; S.ui.tab[r.p.id] = r.p.tab; S.ui.search = ''; r.p.painted = true; render(); return; }
  if (t.matches('[data-sec]')) { const x = t.dataset.sec; r.p.pick ||= new Set(); if (t.checked) r.p.pick.add(x); else r.p.pick.delete(x); render(); return; }
  if (t.matches('[data-sel]')) { const i = +t.dataset.sel; if (t.checked) r.p.sel.add(i); else r.p.sel.delete(i); render(); return; }
  if (t.matches('[data-pick-st]')) { const i = +t.dataset.pickSt; if (t.checked) r.p.pick.add(i); else r.p.pick.delete(i); render(); return; }
  if (t.matches('[data-tgt]')) { r.p.target = t.dataset.tgt; render(); return; }
  if (t.matches('[data-split]')) { r.p.split = t.checked; render(); return; }
  if (t.matches('[data-st-tgt]')) { (r.p.per ||= {})[t.dataset.stTgt] = t.value; render(); return; }
  if (t.matches('[data-report-class]')) { S.ui.reportClass = t.value; render(); return; }
  if (t.matches('[data-present-pick]')) { S.ui.presentPick = t.value; render(); return; }
  if (t.matches('[data-live="class"]')) { L.classId = t.value; L.scope.idx = 0; liveResync(L.classId); render(); return; }
  if (t.matches('[data-live="student"]')) { L.scope.idx = +t.value; sendSnapshot(); return; }
  if (t.matches('[data-live="hide"]')) { L.hideNames = t.checked; sendSnapshot(); if (S.ui.presenting) presentClass(S.ui.presenting); return; }
  if (t.matches('[data-live-opt]')) {
    S.settings[t.dataset.liveOpt] = t.checked;
    await saveSettingsNow();
    if (L.state === 'connected' && L.mode === 'display') sendHello();
    sendSnapshot(); if (S.ui.presenting) presentClass(S.ui.presenting);
    render();
    return;
  }
});

function onScoreInput(t, p) {
  const c = cls(p.id); const i = +t.dataset.idx; const k = +t.dataset.k;
  const isFin = t.dataset.score === 'fin';
  const max = isFin ? FINS[k].max : CONFIG.itemMax;
  const res = parseScore(t.value, max);
  const errEl = t.parentElement.querySelector('[data-err]');
  if (!res.ok) {
    t.classList.add('bad');
    t.setAttribute('aria-invalid', 'true');
    if (errEl) errEl.innerHTML = `${icon('warn')}${esc(res.error)}`;
    haptic('error');
    return;
  }
  t.classList.remove('bad');
  t.removeAttribute('aria-invalid');
  if (errEl) errEl.textContent = '';
  const d = dataOf(c.id);
  if (isFin) {
    const wasDone = finDone(d, i);
    setFin(d, i, k, res.value);
    markDirty(c.id); livePatchFin(c.id, i);
    const el = main().querySelector(`[data-stu="${i}"]`);
    refreshStudent(c, 'fin', i);
    paintConv(el, d, i);
    if (!wasDone && finDone(d, i)) hideIfMissingOnly(i, () => finDone(dataOf(c.id), i));
  } else {
    const { wasDone, nowDone } = changeItem(c, p.tab, i, k, res.value);
    refreshStudent(c, p.tab, i);
    if (!wasDone && nowDone) hideIfMissingOnly(i);
  }
}

// Enter ينقل للحقل التالي ثم للطالب التالي؛ ↑↓ في الجدول
// بطاقة الصف (role=button): Enter أو مسافة تفتحها
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.class-card[data-act="open-class"]')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (!t.matches || !t.matches('input[data-score]')) return;
  // التصميم الجديد: صف الغائب (خاناته مخفية) يُتخطّى في التنقل
  const all = [...main().querySelectorAll('input[data-score]')].filter((x) => x === t || !x.closest('tr.nd-row.absent'));
  const pos = all.indexOf(t);
  let next = null;
  if (e.key === 'Enter') { e.preventDefault(); next = all[pos + 1]; if (!next) t.blur(); }
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && t.closest('table')) {
    e.preventDefault();
    const per = t.closest('tr').querySelectorAll('input[data-score]').length;
    next = all[pos + (e.key === 'ArrowDown' ? per : -per)];
  }
  if (next) { next.focus(); next.select(); keepVisible(next); }
});
// التصميم الجديد (جدول الكمبيوتر): ←/→ بين خانات الطالب، و«ك»/F = الدرجة الكاملة، و«غ»/A = غياب
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (!t.matches || !t.matches('tr.nd-row input[data-score]') || e.ctrlKey || e.metaKey || e.altKey) return;
  const row = t.closest('tr');
  const ins = [...row.querySelectorAll('input[data-score]')];
  const k = ins.indexOf(t);
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    if (t.value && !(t.selectionStart === 0 && t.selectionEnd === t.value.length)) return; // المؤشر داخل الرقم: يتحرك فيه
    const fwd = (e.key === 'ArrowLeft') === (document.documentElement.dir === 'rtl');
    const nx = ins[k + (fwd ? 1 : -1)];
    if (nx) { e.preventDefault(); nx.focus(); nx.select(); }
    return;
  }
  if (t.dataset.score !== 'item') return;
  const r = route();
  if (r.name !== 'class' || typeof r.p.tab !== 'number') return;
  const i = +t.dataset.idx;
  const below = () => {
    const rows = [...main().querySelectorAll('#stu-list tr.nd-row')];
    const at = rows.findIndex((x) => +x.dataset.stu === i);
    const nr = rows.slice(at + 1).find((x) => !x.classList.contains('absent'));
    const inp = nr && nr.querySelectorAll('input[data-score]')[k];
    if (inp) { inp.focus(); inp.select(); keepVisible(inp); }
  };
  if (['ك', 'f', 'F'].includes(e.key)) {
    e.preventDefault();
    t.value = ar(CONFIG.itemMax);
    onScoreInput(t, r.p);
    below();
  } else if (['غ', 'a', 'A'].includes(e.key)) {
    e.preventDefault();
    const b = row.querySelector('[data-act="absent"]');
    if (b) b.click();
    below();
  }
});
// التصميم الجديد (جدول الكمبيوتر): الضغط بالفأرة على خانة يحدد ما فيها، فالكتابة تستبدل الدرجة (مثل Tab/Enter/الأسهم) ولا تُلحق بها
let ndMouseCell = null;
document.addEventListener('mousedown', (e) => {
  const t = e.target;
  ndMouseCell = t && t.matches && t.matches('tr.nd-row input[data-score]') && document.activeElement !== t ? t : null;
}, true);
document.addEventListener('click', (e) => {
  const t = ndMouseCell;
  ndMouseCell = null;
  if (t && e.target === t && document.activeElement === t) t.select();
}, true);
// رسالة خطأ قديمة (بقيت بعد إرجاع القيمة المرفوضة) تختفي عند العودة للخانة
document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (!t || !t.matches || !t.matches('tr.nd-row input[data-score]:not(.bad)')) return;
  const errEl = t.parentElement.querySelector('[data-err]');
  if (errEl && errEl.textContent) errEl.textContent = '';
});
// الأرقام الهندية/الفارسية والفاصلة العربية تظهر في الخانة كباقي الخانات (1 2 3 و.) أثناء الكتابة
document.addEventListener('input', (e) => {
  const t = e.target;
  if (!t || !t.matches || !t.matches('tr.nd-row input[data-score]')) return;
  const v = t.value.replace(/[٠-٩]/g, (x) => String(x.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (x) => String(x.charCodeAt(0) - 0x06F0)).replace(/[٫،,]/g, '.');
  if (v === t.value) return;
  const pos = t.selectionStart;
  t.value = v;
  try { t.setSelectionRange(pos, pos); } catch { /* */ }
}, true);
// قيمة مرفوضة (مثل ٧ من ٥، أو ١٥ من ١٠) لا تبقى في الخانة بعد الخروج منها: نرجع الدرجة التي كانت قبل الكتابة
// (حتى لا يبقى «١» من أول حرف في «١٥») ونُبقي رسالة الخطأ
const scoreOf = (t) => {
  const r = route();
  const c = r.name === 'class' && cls(r.p.id);
  if (!c) return undefined;
  const d = dataOf(c.id); const i = +t.dataset.idx; const k = +t.dataset.k;
  if (t.dataset.score === 'fin') return getFin(d, i)[k];
  return typeof r.p.tab === 'number' ? getItems(d, r.p.tab, i)[k] : undefined;
};
document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (!t.matches || !t.matches('input[data-score]')) return;
  const v = scoreOf(t);
  if (v !== undefined) t.dataset.orig = v == null ? '' : String(v);
});
document.addEventListener('focusout', (e) => {
  const t = e.target;
  if (!t.matches || !t.matches('input[data-score].bad') || t.dataset.orig == null) return;
  const r = route();
  if (r.name !== 'class' || scoreOf(t) === undefined) return;
  const errEl = t.parentElement.querySelector('[data-err]');
  const msg = errEl ? errEl.innerHTML : '';
  t.value = t.dataset.orig === '' ? '' : ar(+t.dataset.orig);
  onScoreInput(t, r.p); // يرجع الدرجة المحفوظة لما كانت عليه (ويحدّث المجموع والعرض الحي)
  if (errEl) errEl.innerHTML = msg;
});
function keepVisible(el) { setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50); }
document.addEventListener('focusin', (e) => {
  if (e.target.matches && e.target.matches('input, textarea') && navigator.maxTouchPoints > 0) setTimeout(() => e.target.scrollIntoView({ block: 'center' }), 300);
});

// إعادة الرسم عند تغيير عرض الشاشة (جوال ↔ كمبيوتر)
WIDE.addEventListener('change', () => { if (!document.activeElement || !document.activeElement.matches('input, textarea')) render(); });

// =====================================================================
// التشغيل
// =====================================================================
async function loadState() {
  const all = await store.loadAll();
  S.classes = all.classes || [];
  S.settings = { ...CONFIG.defaultSettings, ...(all.settings || {}) };
  // المادة الافتراضية «الحاسوب» (أو Computer في الواجهة الإنجليزية) إن كانت فارغة أو هي الافتراضية باللغة الأخرى
  // تُحفظ دائمًا بالعربي (تدخل كشف الإكسل) — وإن كانت محفوظة بالإنجليزي من نسخة سابقة نرجّعها عربية
  { const ds = CONFIG.defaultSubject; const dep = CONFIG.departments.find((x) => x.en === S.settings.subject);
    if (!S.settings.subject || S.settings.subject === ds.en) S.settings.subject = ds.ar; else if (dep) S.settings.subject = dep.ar; }
  S.grades = all.grades || {};
  S.meta = all.meta || {};
  // الأسماء دائمًا بالترتيب الأبجدي: كل صف قديم غير مرتب يُرتب عند التشغيل (الأسماء ودرجاتها معًا على هذا الجهاز).
  // لا نرتب عند وصول بيانات من الحساب أو الجوال: الأسماء والدرجات تصل منفصلة. والكمبيوتر في الإدارة يأخذ ترتيب الجوال.
  if (!REMOTE) {
    const moved = S.classes.filter((c) => sortClass(c));
    if (moved.length) {
      await store.saveClasses(S.classes);
      for (const c of moved) await store.saveGrades(c.id, S.grades[c.id]);
    }
  }
}

function maybeNagBackup() {
  if (!S.meta.changedSinceBackup) return;
  const days = (Date.now() - new Date(S.meta.changedSinceBackup).getTime()) / 86400000;
  const today = new Date().toDateString();
  if (!hasAnyGrades() || days <= CONFIG.backupReminderDays || S.meta.nagDay === today) return;
  S.meta.nagDay = today;
  store.setMeta('nagDay', today).catch(() => {});
  setTimeout(async () => {
    const ok = await confirmDialog({ title: tr('مرّ أكثر من أسبوع بدون نسخة احتياطية'), text: tr('درجاتك محفوظة على هذا الجوال فقط. احفظ نسخة الآن (ضغطة واحدة) حتى لا تضيع إن ضاع الجوال أو حُذف التطبيق.'), ok: tr('احفظ نسخة الآن'), cancel: tr('لاحقًا') });
    if (ok) doBackup();
  }, 600);
}

function registerSW() {
  if (platform.isNative || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  const hadController = !!navigator.serviceWorker.controller; // أول زيارة: لا نعيد التحميل
  fetch('version.txt', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).then((t) => { UPD.build = t.trim().slice(0, 7); paintUpdate(); }).catch(() => {});
  const bootAt = Date.now();
  let hiddenAt = 0;
  // التحديث تلقائيًا في لحظة آمنة: عند فتح التطبيق، أو الرجوع له بعد غياب — إن لم يكن هناك حفظ معلّق أو اتصال بالكمبيوتر
  const safeToApply = () => !S.dirty.size && L.phase === 'setup' && route().name !== 'live' && !document.querySelector('.sheet');
  // أول ضغطة من المعلم: بعدها لا نعيد التحميل فجأة (نعرض «تحديث متوفر» بدلًا من ذلك)
  let touched = false;
  window.addEventListener('pointerdown', () => { touched = true; }, { once: true, capture: true });
  window.addEventListener('keydown', () => { touched = true; }, { once: true, capture: true });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.update().catch(() => {}); // نفحص فور الفتح دائمًا
    const ask = (w, atBoot = false) => {
      // نسخة جديدة عند الفتح (جاهزة من قبل أو نزلت للتو) والمعلم لم يبدأ بعد: نطبّقها فورًا. وإلا: إشعار فقط
      if ((atBoot || Date.now() - bootAt < 15000) && !touched && safeToApply()) { w.postMessage({ type: 'skip-waiting' }); return; }
      UPD.state = 'ready'; UPD.worker = w; paintUpdate();
      toast(tr('تحديث متوفر، أعد التشغيل'), { ms: 0, action: { label: tr('أعد التشغيل'), fn: () => w.postMessage({ type: 'skip-waiting' }) } });
    };
    if (reg.waiting && hadController) ask(reg.waiting, true);
    // النسخة الجديدة تتفعّل بنفسها (انظر controllerchange أدناه)
    // آيفون يُبقي التطبيق معلّقًا في الخلفية: نفحص التحديث كلما رجع المعلم للتطبيق
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      const away = hiddenAt && Date.now() - hiddenAt > 60 * 1000;
      if (reg.waiting && hadController && away && safeToApply()) { reg.waiting.postMessage({ type: 'skip-waiting' }); return; }
      if (UPD.reload && away && safeToApply()) { location.reload(); return; }
      reg.update().catch(() => {});
    });
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
  }).catch(() => {});
  // نسخة جديدة تولّت: نعيد التحميل فورًا إن كانت اللحظة آمنة، وإلا نعرض «أعد التشغيل» (ويُطبَّق تلقائيًا عند الرجوع للتطبيق)
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return;
    if (UPD.applying || (!touched && safeToApply())) { reloaded = true; location.reload(); return; }
    UPD.state = 'ready'; UPD.worker = null; UPD.hard = false; UPD.reload = true; paintUpdate();
    if (!UPD.checking) toast(tr('تحديث متوفر، أعد التشغيل'), { ms: 0, action: { label: tr('أعد التشغيل'), fn: applyUpdate } });
  });
}

async function boot() {
  const cloudSession = CLOUD_ON ? cloud.readSession() : null;
  if (DESK_WEB && !cloudSession && !new URLSearchParams(location.search).has('login') && toPcHome()) return;
  if (cloudSession && cloudSession.eph) localStore.useMemory(); // كمبيوتر مشترك: لا نقرأ ولا نكتب بيانات هذا الجهاز
  try {
    await loadState();
    // الكمبيوتر (ذاكرة فقط): اللغة تفضيل هذا الجهاز (gfu-lang) — لا نفرض العربية الافتراضية بعد كل تحميل
    if (cloudSession && cloudSession.eph) { S.settings.tourDone = true; S.settings.lang = lang(); }
    if (IOS_WEB && !cloudSession) S.settings.tourDone = true; // شاشة الدخول أولًا
  } catch {
    main().innerHTML = T`<div class="wrap"><div class="alert err">${icon('warn')}<div class="grow"><strong>تعذّر فتح التخزين</strong><p>قد يكون المتصفح في وضع التصفح الخاص أو يمنع حفظ البيانات. افتح التطبيق في وضع عادي.</p></div></div></div>`;
    return;
  }
  S.booted = true;
  if (!REMOTE && (S.settings.lang === 'en') !== (lang() === 'en') && !new URLSearchParams(location.search).has('lang')) {
    // اللغة المحفوظة في الإعدادات تختلف (مثلًا بعد استرجاع نسخة): نطابقها مرة واحدة.
    // إن تعذّر حفظ التفضيل (تصفح خاص) نضعها في الرابط بدل إعادة التحميل بلا نهاية.
    const want = S.settings.lang === 'en' ? 'en' : 'ar';
    rememberLang(want);
    let stored = null; try { stored = localStorage.getItem('gfu-lang'); } catch { /* */ }
    if ((stored === 'en') === (want === 'en')) location.reload();
    else location.replace(location.pathname + '?lang=' + want + location.hash);
    return;
  }
  translateStatic(document.body);
  applyTheme();
  autoPlans();
  restoreLive();
  loadBundledRoster();
  loadBundledTimetable();
  if (cloudSession) setTimeout(() => startCloud(cloudSession), 0); // بعد أول رسم للشاشة
  else if (CLOUD_ON && new URLSearchParams(location.search).has('login')) {
    // من صفحة العرض («تسجيل الدخول بحسابي»): نفتح نافذة الدخول مباشرة بلا جولة
    S.settings.tourDone = true;
    setTimeout(() => { history.replaceState(history.state, '', location.pathname + location.hash); openCloudLogin(true); }, 300);
  }
  try { const why = sessionStorage.getItem('gfu-cloud-ended'); if (why) { sessionStorage.removeItem('gfu-cloud-ended'); setTimeout(() => toast(why === 'lesson' ? tr('انتهت الحصة — خرجت من حسابك. سجّل الدخول من جديد للمتابعة.') : why === 'out' ? tr('خرجت من حسابك. سجّل الدخول من جديد للمتابعة.') : tr('خرجت من حسابك تلقائيًا (مرّت ساعة ونصف). سجّل الدخول من جديد للمتابعة.'), { ms: 9000 }), 500); } } catch { /* */ }
  if (platform.isNative && !REMOTE) {
    const LN = platform.plugin('LocalNotifications');
    if (LN) {
      try {
        LN.addListener('localNotificationActionPerformed', (ev) => {
          const id = ev && ev.notification && ev.notification.extra && ev.notification.extra.classId;
          if (id && cls(id)) go('class', { id });
        });
      } catch { /* */ }
      setTimeout(() => { syncReminders().catch(() => {}); }, 1500);
    }
  }
  if (REMOTE) {
    // على الكمبيوتر: لا تخزين، لا جولة، لا Service Worker — البيانات في الجوال
    S.stack = [{ name: 'home', p: {} }];
    history.replaceState({ depth: 1 }, '');
    document.body.classList.add('remote');
    render();
    setSaveState(S.classes.length ? 'saved' : '');
    return;
  }
  if (S.meta.persist == null || S.meta.persist === 'denied') {
    store.requestPersist().then((st) => { S.meta.persist = st; store.setMeta('persist', st); }).catch(() => {});
  }
  let seen = false;
  try { seen = sessionStorage.getItem('iosGuideSeen') === '1'; } catch { /* */ }
  S.stack = [{ name: 'home', p: {} }];
  history.replaceState({ depth: 1 }, '');
  if (platform.isIOS && !platform.isStandalone && !seen) {
    S.stack.push({ name: 'guide', p: {} });
    history.pushState({ depth: 2 }, '');
    try { sessionStorage.setItem('iosGuideSeen', '1'); } catch { /* */ }
  }
  render();
  setSaveState(S.classes.length ? 'saved' : '');
  if (!S.settings.tourDone) setTimeout(showTour, 400);
  else maybeNagBackup();
  registerSW();
}

// واجهة صغيرة للاختبارات الآلية فقط (لا تحوي بيانات)
window.__app = { S, L, C, go, flushSave, render, toast, askLessonEnd };

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

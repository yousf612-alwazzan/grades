// منطق الدرجات الصافي: بلا DOM، قابل للاستيراد من Node للاختبارات.
import CONFIG from './config.js';
import { T, tr, trCrit } from './i18n.js';

export const WEEKS = CONFIG.weeks;                        // الحد الأدنى للأسابيع المحسوبة (١٠)
// أسابيع بعد العاشر (١١–١٥): تدخل في الحساب إذا رُصد فيها شيء (انظر countedWeeks)
export const EXTRA_WEEKS = CONFIG.extraWeeks || 0;
export const ALL_WEEKS = WEEKS + EXTRA_WEEKS;
export const isExtraWeek = (w) => Number(w) > WEEKS;
export const ITEMS = CONFIG.criteria.length;              // البنود الظاهرة (٣)
export const ITEM_MAX = CONFIG.itemMax;
export const FIN_MAX = CONFIG.finals.map(f => f.max);
export const MAX_STUDENTS = CONFIG.maxStudents;
export const SLOTS_PER_STUDENT = WEEKS * ITEMS + FIN_MAX.length;

// المصفوفة المخزّنة لكل طالب/أسبوع: SLOTS خانات [b, t, a, p] (لا تتغير حتى لا تختلط البنود عند الأجهزة القديمة).
// الخانة «الأدوات» محذوفة: تبقى null دائمًا ولا تُقرأ ولا تُحسب.
export const SLOTS = CONFIG.slots || ITEMS;
export const SLOT_OF = CONFIG.criteria.map((c, k) => (Number.isInteger(c.slot) ? c.slot : k));
export const RETIRED_SLOTS = Array.from({ length: SLOTS }, (_, k) => k).filter(k => !SLOT_OF.includes(k));
export const WEIGHTS = CONFIG.criteria.map(c => Number(c.weight) || ITEM_MAX);
export const WEEK_MAX = ITEMS * ITEM_MAX;                        // ١٥
export const FORMATIVE_MAX = WEIGHTS.reduce((a, b) => a + b, 0);  // ٤٠
export const TOTAL_MAX = FORMATIVE_MAX + FIN_MAX.reduce((a, b) => a + b, 0); // ١٠٠
// ترتيب البنود في التقارير الرسمية (فهارس البنود الظاهرة): السلوك، المشاركة، التطبيق
export const REPORT_ORDER = (() => {
  const keys = CONFIG.reportOrder || [];
  const order = keys.map(k => CONFIG.criteria.findIndex(c => c.key === k)).filter(k => k >= 0);
  return order.length === ITEMS ? order : CONFIG.criteria.map((_, k) => k);
})();

const isNum = v => typeof v === 'number' && Number.isFinite(v);

// ---------- الأرقام ----------

export function normalizeDigits(str) {
  return String(str ?? '')
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[،٫,]/g, '.')
    .replace(/[−–]/g, '-')
    .trim();
}

// الأرقام تُعرض دائمًا بالإنجليزية (1 2 3) في اللغتين — قرار صاحب التطبيق.
// الإدخال يقبل أي أرقام (normalizeDigits). الاسم باقٍ كما هو حتى لا تتغير الاستدعاءات.
export function toArabicDigits(x) {
  return String(x ?? '');
}

export function round2(n) {
  return Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100;
}

export function fmt(n) {
  if (!isNum(n)) return '—';
  return toArabicDigits(String(round2(n)));
}

export function parseScore(input, max) {
  const s = normalizeDigits(input).replace(/\s+/g, '');
  if (s === '') return { ok: true, value: null };
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return { ok: false, error: tr('ليست رقمًا') };
  const v = Number(s);
  if (!Number.isFinite(v)) return { ok: false, error: tr('ليست رقمًا') };
  if (v < 0) return { ok: false, error: tr('قيمة سالبة') };
  if (v > max) return { ok: false, error: T`أكبر من ${toArabicDigits(max)}` };
  return { ok: true, value: round2(v) };
}

// ---------- الوصول إلى البيانات ----------

export function emptyClassData() {
  return { weeks: {}, fin: {}, t: 0 };
}

function ensureWeek(data, week) {
  data.weeks ||= {};
  const w = (data.weeks[week] ||= { date: '', lesson: '', s: {} });
  w.s ||= {};
  if (w.date == null) w.date = '';
  if (w.lesson == null) w.lesson = '';
  return w;
}

// ---------- خانات التخزين ----------
// slotsFromRaw: أي مصفوفة (من التخزين أو جهاز قديم) → SLOTS خانات، الخانة المحذوفة null دائمًا
export function slotsFromRaw(arr, clean = (v) => (isNum(v) ? v : null)) {
  return Array.from({ length: SLOTS }, (_, k) => (RETIRED_SLOTS.includes(k) || !Array.isArray(arr) ? null : clean(arr[k])));
}
// البنود الظاهرة (بترتيب CONFIG.criteria) → مصفوفة التخزين
export function slotsFromItems(items) {
  const out = Array(SLOTS).fill(null);
  SLOT_OF.forEach((s, k) => { out[s] = Array.isArray(items) && isNum(items[k]) ? items[k] : null; });
  return out;
}
// مصفوفة التخزين → البنود الظاهرة
export function itemsFromSlots(arr) {
  return SLOT_OF.map(s => (Array.isArray(arr) && isNum(arr[s]) ? arr[s] : null));
}
/** مصفوفة التخزين الكاملة لطالب في أسبوع (الخانة المحذوفة null) — للنقل والعرض الحي */
export function getSlots(data, week, idx) {
  return slotsFromRaw(data?.weeks?.[week]?.s?.[idx]);
}
/** مصفوفة الغائب: أصفار في البنود الظاهرة، والخانة المحذوفة null */
export const absentSlots = () => slotsFromItems(Array(ITEMS).fill(0));

export function getItems(data, week, idx) {
  return itemsFromSlots(data?.weeks?.[week]?.s?.[idx]);
}

// إدخال درجة غير صفرية لطالب مسجّل غائبًا في هذا الأسبوع يلغي علامة الغياب تلقائيًا
// (لا يبقى «غائب» وله درجات). الصفر أو المسح (null) لا يغيّران علامة الغياب.
// item = فهرس البند الظاهر (٠..ITEMS-1)؛ يُكتب في خانته من مصفوفة التخزين، والخانة المحذوفة تُمسح.
export function setItem(data, week, idx, item, value) {
  const w = ensureWeek(data, week);
  const arr = slotsFromRaw(w.s[idx]);
  if (item >= 0 && item < ITEMS) arr[SLOT_OF[item]] = isNum(value) ? value : null;
  w.s[idx] = arr;
  if (isNum(value) && value !== 0 && w.abs && w.abs[idx]) {
    delete w.abs[idx];
    if (!Object.keys(w.abs).length) delete w.abs;
    dropAbsPrev(w, idx); // درجة جديدة بعد الغياب: لا رجوع للدرجات القديمة
  }
  data.t = Date.now();
}

// absPrev: {"<idx>": [خانات التخزين]} درجات الطالب قبل تسجيله غائبًا — تعود إذا أُلغي الغياب والبنود ما زالت أصفار الغياب.
// داخلي فقط: لا يقرؤه الكشف ولا التقارير ولا العرض (يقرؤون s/abs/star بأسمائها).
function dropAbsPrev(w, idx) {
  if (!w.absPrev) return;
  delete w.absPrev[idx];
  if (!Object.keys(w.absPrev).length) delete w.absPrev;
}

// ---------- الغياب ----------
// الشكل: data.weeks["w"].abs = {"<idx>": true}. الغائب بنوده أصفار في التخزين (للأجهزة القديمة)،
// لكن أسبوع الغياب لا يُحسب عليه: يُستثنى من متوسطه هو فقط، ويُعد مكتملًا.

export function isAbsent(data, week, idx) {
  return data?.weeks?.[week]?.abs?.[idx] === true;
}

/** on=true: علامة غياب + البنود = ٠. on=false: تُزال العلامة، وإن كانت البنود أصفارًا بالضبط تعود فارغة (أو لدرجاته قبل الغياب).
 *  ترجع البنود الظاهرة السابقة (للتراجع). */
export function setAbsent(data, week, idx, on) {
  const prev = getItems(data, week, idx);
  const w = ensureWeek(data, week);
  if (on) {
    // نحفظ درجاته قبل الغياب (مرة واحدة) لتعود لو أُلغي الغياب
    if (!(w.abs && w.abs[idx] === true)) {
      dropAbsPrev(w, idx);
      if (prev.some(v => v !== null)) (w.absPrev ||= {})[idx] = slotsFromItems(prev);
    }
    w.abs ||= {};
    w.abs[idx] = true;
    w.s[idx] = absentSlots();
  } else {
    const was = w.abs && w.abs[idx] === true;
    if (w.abs) {
      delete w.abs[idx];
      if (!Object.keys(w.abs).length) delete w.abs;
    }
    const stash = was && w.absPrev && Array.isArray(w.absPrev[idx]) ? itemsFromSlots(w.absPrev[idx]) : null;
    dropAbsPrev(w, idx);
    if (prev.every(v => v === 0)) {
      if (stash && stash.some(v => isNum(v))) w.s[idx] = slotsFromItems(stash);
      else delete w.s[idx];
    }
  }
  data.t = Date.now();
  return prev;
}

export function absenceCount(data, idx) {
  let c = 0;
  for (let w = 1; w <= ALL_WEEKS; w++) if (isAbsent(data, w, idx)) c++;
  return c;
}

export function weekAbsentList(data, week, n) {
  const out = [];
  for (let i = 0; i < n; i++) if (isAbsent(data, week, i)) out.push(i);
  return out;
}

/** حالة الحضور: 'absent' | 'present' (له أي درجة في الأسبوع) | null (لم يُرصد بعد) */
export function attendanceStatus(data, week, idx) {
  if (isAbsent(data, week, idx)) return 'absent';
  return getItems(data, week, idx).some(v => v !== null) ? 'present' : null;
}

/** لكل طالب: {absent:[أرقام الأسابيع], count, present:عدد الأسابيع المرصود حضوره} */
export function attendanceSummary(data, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const absent = [];
    let present = 0;
    for (let w = 1; w <= ALL_WEEKS; w++) {
      const st = attendanceStatus(data, w, i);
      if (st === 'absent') absent.push(w);
      else if (st === 'present') present++;
    }
    out.push({ absent, count: absent.length, present });
  }
  return out;
}

// ---------- الملاحظات ----------
// الشكل: data.notes = {"<idx>": [{t: ISO, text}]} — لا تدخل في بطاقة المشاركة ولا كشف الدرجات.
export const NOTE_MAX_LEN = 500;
export const NOTES_PER_STUDENT = 200;

// شكل الملاحظة: {t, text} + اختياريًا w (رقم الأسبوع) و issue (مشكلة تظهر ❗ عند اسمه في ذلك الأسبوع)
export function noteShape(x) {
  const o = { t: x.t, text: x.text };
  const w = Number(x.w);
  if (Number.isInteger(w) && w >= 1 && w <= ALL_WEEKS) o.w = w;
  if (x.issue === true) o.issue = true;
  return o;
}

export function getNotes(data, idx) {
  const list = data?.notes?.[idx];
  return Array.isArray(list) ? list.map(noteShape) : [];
}

/** ملاحظات «مشكلة» مسجّلة على هذا الأسبوع */
export function weekIssues(data, week, idx) {
  return getNotes(data, idx).filter((n) => n.issue && n.w === Number(week));
}

/** يزيل علامة ❗ لهذا الأسبوع (الملاحظات تبقى نصًا عاديًا). يرجع عدد ما أُزيل. */
export function clearWeekIssues(data, week, idx) {
  const list = data?.notes?.[idx];
  if (!Array.isArray(list)) return 0;
  let n = 0;
  for (const x of list) if (x.issue === true && Number(x.w) === Number(week)) { delete x.issue; n++; }
  if (n) data.t = Date.now();
  return n;
}

// ----- نجمة التميّز (لكل أسبوع؛ تظهر على شاشة العرض) -----
export function isStar(data, week, idx) {
  return data?.weeks?.[String(week)]?.star?.[idx] === true;
}
export function setStar(data, week, idx, on) {
  const wk = String(week);
  data.weeks ||= {};
  const w = (data.weeks[wk] ||= { date: '', lesson: '', s: {} });
  if (on) { w.star ||= {}; w.star[idx] = true; }
  else if (w.star) { delete w.star[idx]; if (!Object.keys(w.star).length) delete w.star; }
  data.t = Date.now();
}
/** الأكثر نجومًا في الصف (كل الأسابيع): أرقامهم — كلهم عند التعادل، ولا أحد إن لم توجد نجوم */
export function topStars(data, n) {
  const counts = Array.from({ length: n }, (_, i) => starCount(data, i));
  const max = Math.max(0, ...counts);
  return new Set(max ? counts.flatMap((c, i) => (c === max ? [i] : [])) : []);
}
export function starCount(data, idx) {
  let n = 0;
  for (let w = 1; w <= ALL_WEEKS; w++) if (isStar(data, w, idx)) n++;
  return n;
}

/** يضيف ملاحظة مؤرخة (تُقص لـ ٥٠٠ حرف). نص فارغ يُتجاهل → null. ترجع الملاحظة المضافة. */
export function addNote(data, idx, text, now = new Date(), opts = {}) {
  const clean = String(text ?? '').trim().slice(0, NOTE_MAX_LEN).trim();
  if (!clean) return null;
  data.notes ||= {};
  const list = (data.notes[idx] ||= []);
  let ms = now.getTime();
  while (list.some(x => x.t === new Date(ms).toISOString())) ms++; // t فريد لكل ملاحظة
  const note = noteShape({ t: new Date(ms).toISOString(), text: clean, w: opts.week, issue: !!opts.issue });
  list.push(note);
  if (list.length > NOTES_PER_STUDENT) list.splice(0, list.length - NOTES_PER_STUDENT);
  data.t = Date.now();
  return { ...note };
}

/** يحذف الملاحظة ذات الوقت t. ترجع true إن حُذفت. */
export function deleteNote(data, idx, t) {
  const list = data?.notes?.[idx];
  if (!Array.isArray(list)) return false;
  const i = list.findIndex(x => x.t === t);
  if (i < 0) return false;
  list.splice(i, 1);
  if (!list.length) delete data.notes[idx];
  if (!Object.keys(data.notes).length) delete data.notes;
  data.t = Date.now();
  return true;
}

export function getFin(data, idx) {
  const arr = data?.fin?.[idx];
  return FIN_MAX.map((_, i) => (arr && isNum(arr[i]) ? arr[i] : null));
}

export function setFin(data, idx, k, value) {
  data.fin ||= {};
  const arr = (data.fin[idx] ||= Array(FIN_MAX.length).fill(null));
  arr[k] = isNum(value) ? value : null;
  data.t = Date.now();
}

export function getWeekMeta(data, week) {
  const w = data?.weeks?.[week];
  return { date: w?.date || '', lesson: w?.lesson || '' };
}

export function setWeekMeta(data, week, field, value) {
  const w = ensureWeek(data, week);
  w[field] = String(value ?? '');
  data.t = Date.now();
}

// ---------- الحساب ----------
// القواعد (قرار صاحب البرنامج 2026-12-07):
// - البنود الثلاثة كلها من ٥. مجموع الأسبوع من ١٥.
// - الأسابيع المحسوبة للصف = ١..max(١٠، آخر أسبوع فيه أي رصد أو غياب لأي طالب).
// - لكل بند: متوسط درجاته على الأسابيع المحسوبة التي حضرها الطالب (الغياب يُستثنى من متوسطه هو فقط)،
//   ثم يُحوَّل: × (الوزن ÷ ٥) — السلوك ٥، التطبيق ٢٥، المشاركة ١٠ → التقويم البنائي من ٤٠.
// - المجموع النهائي = البنائي + المشروع الأول (١٠) + الثاني (٢٠) + العملي (٣٠) = ١٠٠.
// - لا يُحسب البنائي (null) ما دام في الأسابيع المحسوبة بند ناقص لطالب حاضر.

const weekHasRecord = (wk) => {
  if (!wk || typeof wk !== 'object') return false;
  if (wk.abs && Object.values(wk.abs).some(v => v === true)) return true;
  return Object.values(wk.s || {}).some(arr => itemsFromSlots(arr).some(v => v !== null));
};

/** آخر أسبوع فيه أي رصد (درجة أو غياب) لأي طالب في الصف؛ ٠ إن لم يُرصد شيء */
export function lastRecordedWeek(data) {
  for (let w = ALL_WEEKS; w >= 1; w--) if (weekHasRecord(data?.weeks?.[w])) return w;
  return 0;
}

/** عدد الأسابيع المحسوبة للصف: ١٠ على الأقل، وأكثر إذا رُصد بعد العاشر */
export function countedWeeks(data) {
  return Math.max(WEEKS, lastRecordedWeek(data));
}

export const isCountedWeek = (data, w) => Number(w) >= 1 && Number(w) <= countedWeeks(data);

export function weekTotal(data, week, idx) {
  const items = getItems(data, week, idx);
  if (items.some(v => v === null)) return null;
  return items.reduce((a, b) => a + b, 0);
}

/** متوسط كل بند (من ٥) على الأسابيع المحسوبة التي حضرها الطالب.
 *  partial=false: null للكل إن نقص بند في أسبوع حضره. partial=true: متوسط الموجود حتى الآن.
 *  null أيضًا لبند ليس له أي درجة (مثل طالب غاب كل الأسابيع). */
export function criteriaAverages(data, idx, { partial = false } = {}) {
  const cw = countedWeeks(data);
  const sums = Array(ITEMS).fill(0), cnt = Array(ITEMS).fill(0);
  for (let w = 1; w <= cw; w++) {
    if (isAbsent(data, w, idx)) continue;
    const items = getItems(data, w, idx);
    if (!partial && items.some(v => v === null)) return Array(ITEMS).fill(null);
    items.forEach((v, k) => { if (v !== null) { sums[k] += v; cnt[k]++; } });
  }
  return sums.map((x, k) => (cnt[k] ? x / cnt[k] : null));
}

/** البنود بعد التحويل: السلوك من ٥، التطبيق من ٢٥، المشاركة من ١٠ (مقرّبة لمنزلتين) */
export function convertedCriteria(data, idx, opts) {
  return criteriaAverages(data, idx, opts).map((a, k) => (a === null ? null : round2(a * WEIGHTS[k] / ITEM_MAX)));
}

/** التقويم البنائي من ٤٠ = مجموع البنود المحوّلة (null إن لم يكتمل) */
export function formative(data, idx, opts) {
  const c = convertedCriteria(data, idx, opts);
  return c.some(v => v === null) ? null : round2(c.reduce((a, b) => a + b, 0));
}

/** مجموع المشاريع والعملي من ٦٠ (null إن نقص أحدها) */
export function finalsSum(data, idx) {
  const fin = getFin(data, idx);
  return fin.some(v => v === null) ? null : round2(fin.reduce((a, b) => a + b, 0));
}

export function finalTotal(data, idx) {
  const f = formative(data, idx);
  const s = finalsSum(data, idx);
  return f === null || s === null ? null : round2(f + s);
}

export function studentSummary(data, idx) {
  const cw = countedWeeks(data);
  const weeks = [];
  let absent = 0;
  for (let w = 1; w <= cw; w++) {
    weeks.push(weekTotal(data, w, idx));
    if (isAbsent(data, w, idx)) absent++;
  }
  const crit = criteriaAverages(data, idx);
  const conv = crit.map((a, k) => (a === null ? null : round2(a * WEIGHTS[k] / ITEM_MAX)));
  const form = conv.some(v => v === null) ? null : round2(conv.reduce((a, b) => a + b, 0));
  const fin = getFin(data, idx);
  const finSum = fin.some(v => v === null) ? null : round2(fin.reduce((a, b) => a + b, 0));
  return {
    cw, weeks, absent,
    crit, conv,
    formative: form,
    fin, finSum,
    total: form === null || finSum === null ? null : round2(form + finSum),
  };
}

/** مكتمل في هذا الأسبوع: غائب، أو له درجة في كل البنود الظاهرة */
export function studentComplete(data, week, idx) {
  return isAbsent(data, week, idx) || getItems(data, week, idx).every(v => v !== null);
}

export function weekRemaining(data, week, n) {
  let r = 0;
  for (let i = 0; i < n; i++) if (!studentComplete(data, week, i)) r++;
  return r;
}

export function weekComplete(data, week, n) {
  return n > 0 && weekRemaining(data, week, n) === 0;
}

export function finalsRemaining(data, n) {
  let r = 0;
  for (let i = 0; i < n; i++) if (getFin(data, i).some(v => v === null)) r++;
  return r;
}

export function firstIncompleteWeek(data, n) {
  const cw = countedWeeks(data);
  for (let w = 1; w <= cw; w++) if (!weekComplete(data, w, n)) return w;
  return 'fin';
}

/** ما ينقص قبل التقرير الرسمي/النهائي:
 *  weeks: [{week, students:[{idx, items:[فهارس البنود الناقصة]}]}] للأسابيع المحسوبة (طالب حاضر بلا درجة في بند)
 *  fin:   [{idx, items:[فهارس المشاريع/العملي الناقصة]}]
 *  count: عدد الخانات الناقصة كلها (٠ = جاهز للتصدير) */
export function missingForOfficial(data, n) {
  const cw = countedWeeks(data);
  const weeks = [];
  let count = 0;
  for (let w = 1; w <= cw; w++) {
    const students = [];
    for (let i = 0; i < n; i++) {
      if (isAbsent(data, w, i)) continue;
      const items = getItems(data, w, i).map((v, k) => (v === null ? k : -1)).filter(k => k >= 0);
      if (items.length) { students.push({ idx: i, items }); count += items.length; }
    }
    if (students.length) weeks.push({ week: w, students });
  }
  const fin = [];
  for (let i = 0; i < n; i++) {
    const items = getFin(data, i).map((v, k) => (v === null ? k : -1)).filter(k => k >= 0);
    if (items.length) { fin.push({ idx: i, items }); count += items.length; }
  }
  return { cw, weeks, fin, count };
}

export const officialReady = (data, n) => n > 0 && missingForOfficial(data, n).count === 0;

export function progress(data, n) {
  const cw = countedWeeks(data);
  let filled = 0;
  for (let i = 0; i < n; i++) {
    for (let w = 1; w <= cw; w++) filled += getItems(data, w, i).filter(v => v !== null).length;
    filled += getFin(data, i).filter(v => v !== null).length;
  }
  const total = n * (cw * ITEMS + FIN_MAX.length);
  return { filled, total, ratio: total ? filled / total : 0 };
}

export function studentCardText({ name, classLabel, subject, teacher, data, idx }) {
  const s = studentSummary(data, idx);
  const weekParts = [];
  // الغائب لا يُحسب عليه الأسبوع — نكتب «غائب» بدل الصفر
  s.weeks.forEach((t, i) => {
    if (isAbsent(data, i + 1, idx)) { weekParts.push(T`أسبوع ${toArabicDigits(i + 1)}: غائب`); return; }
    if (t === null) return;
    weekParts.push(T`أسبوع ${toArabicDigits(i + 1)}: ${fmt(t)}`);
  });
  const of = m => T`من ${toArabicDigits(m)}`;
  const crit = REPORT_ORDER.map(k => `${trCrit(CONFIG.criteria[k].label)}: ${fmt(s.conv[k])} ${of(WEIGHTS[k])}`)
    .concat(T`التقويم البنائي: ${fmt(s.formative)} ${of(FORMATIVE_MAX)}`).join(' / ');
  const lines = [
    T`الطالب: ${name}`,
    subject ? T`الصف: ${classLabel} · ${subject}` : T`الصف: ${classLabel}`,
    T`درجات الأسابيع (${of(WEEK_MAX)}): ${weekParts.length ? weekParts.join(tr('، ')) : tr('لا توجد بعد')}`,
    crit,
    CONFIG.finals.map((f, i) => `${trCrit(f.label)}: ${fmt(s.fin[i])} ${of(f.max)}`).join(' / '),
    s.total === null ? tr('المجموع النهائي: لم يكتمل بعد') : T`المجموع النهائي: ${fmt(s.total)} ${of(TOTAL_MAX)}`,
  ];
  if (teacher) lines.push(T`المعلم: ${teacher}`);
  return lines.join('\n');
}

// ---------- الأسماء ----------

const BIDI_RE = /[​-‏‪-‮⁦-⁩؜﻿]/g;
const DIACRITICS_RE = /[ً-ٰٟۖ-ۭ]/g;
const DIGIT_CLASS = '0-9٠-٩۰-۹';

// مفتاح المقارنة: توحيد الألف والتاء المربوطة والياء، حذف التطويل والتشكيل.
export function nameKey(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(BIDI_RE, '')
    .replace(DIACRITICS_RE, '')
    .replace(/ـ/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىی]/g, 'ي')
    .replace(/ھ/g, 'ه')
    .replace(/ک/g, 'ك')
    .replace(/[.:\-_]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const HEADER_WORDS = new Set([
  'الاسم', 'اسم', 'الأسم', 'اسم الطالب', 'اسم الطالبة', 'اسماء الطلاب', 'أسماء الطلاب', 'أسماء الطالبات', 'اسماء الطالبات',
  'م', 'م.', 'الرقم', 'رقم', 'الرقم التسلسلي', 'التسلسل', 'تسلسل', 'مسلسل', 'ت', 'ر', 'ن',
  'الاسم الرباعي', 'الاسم الثلاثي', 'الاسم الكامل', 'الاسم الثنائي', 'اسم التلميذ', 'اسم التلميذة', 'التلميذ', 'الطالب', 'الطالبة',
  'الصف', 'الفصل', 'الشعبة', 'ملاحظات', 'الملاحظات', 'المجموع', 'الدرجة', 'الرقم المدني', 'الجنسية', 'المادة',
  'name', 'names', 'student', 'students', 'student name', 'full name', 'no', 'no.', '#', 'id',
].map(nameKey));

// كلمات لا تأتي في أسماء الأشخاص: تظهر في ترويسات الكشوف (اسم المدرسة، الوزارة، عناوين الأعمدة، التواقيع…)
const NON_NAME_WORDS = new Set([
  'مدرسة', 'المدرسة', 'مدرسه', 'ثانوية', 'الثانوية', 'متوسطة', 'المتوسطة', 'ابتدائية', 'الابتدائية', 'روضة', 'معهد', 'كلية', 'جامعة',
  'وزارة', 'الوزارة', 'التربية', 'تربية', 'التعليم', 'تعليم', 'منطقة', 'المنطقة', 'التعليمية', 'تعليمية', 'إدارة', 'ادارة', 'الإدارة', 'الادارة', 'قسم', 'القسم',
  'كشف', 'كشوف', 'بيان', 'بيانات', 'درجات', 'الدرجات', 'درجة', 'نتائج', 'نتيجة', 'النتيجة', 'سجل', 'رصد', 'متابعة', 'المتابعة', 'حضور', 'الحضور', 'غياب', 'الغياب',
  'الفصل', 'فصل', 'الفصلي', 'الدراسي', 'الدراسية', 'دراسي', 'العام', 'عام', 'الصف', 'صف', 'الشعبة', 'شعبة', 'المرحلة', 'مرحلة', 'الفترة', 'فترة',
  'المادة', 'مادة', 'المجال', 'المعلم', 'المعلمة', 'معلم', 'معلمة', 'رئيس', 'رئيسة', 'مدير', 'مديرة', 'المدير', 'المديرة', 'الموجه', 'الموجهة', 'موجه',
  'توقيع', 'التوقيع', 'ملاحظات', 'ملاحظة', 'التاريخ', 'تاريخ', 'اليوم', 'صفحة', 'الصفحة', 'عدد', 'المجموع', 'مجموع', 'النسبة', 'نسبة', 'التقدير', 'تقدير',
  'دولة', 'الكويت', 'الحكومية', 'حكومية', 'الخاصة', 'بنين', 'بنات', 'للبنين', 'للبنات', 'الطلاب', 'طلاب', 'الطالبات', 'طالبات', 'أسماء', 'اسماء', 'التلاميذ',
  'التقويم', 'تقويم', 'اختبار', 'الاختبار', 'امتحان', 'الامتحان', 'النهائي', 'نهائي', 'الشفوي', 'التحريري', 'العملي', 'المشروع', 'مشروع', 'السلوك', 'المشاركة',
  'الرياضيات', 'العلوم', 'الإنجليزية', 'الانجليزية', 'الإسلامية', 'الاسلامية', 'الاجتماعيات', 'الحاسوب', 'الحاسب', 'البدنية', 'الفنية', 'الموسيقية', 'اللغة', 'لغة',
  'ممتاز', 'جيد', 'مقبول', 'ضعيف', 'راسب', 'ناجح', 'منقول', 'غائب', 'الجنسية', 'كويتي', 'كويتية', 'المدني', 'هاتف', 'الهاتف', 'العنوان', 'عنوان',
  'ministry', 'school', 'class', 'grade', 'grades', 'teacher', 'subject', 'date', 'page', 'total',
].map(nameKey));

/** سطر ترويسة/عنوان وليس اسم طالب: فيه كلمة لا تأتي في الأسماء، أو «عنوان: قيمة». */
export function isNonNameLine(s) {
  const t = String(s ?? '').trim();
  if (!t) return true;
  if (/[:：]/.test(t)) return true; // «المدرسة: …» «الصف: …»
  if (/^(أ|ا|د|م)\s*[./]/.test(t) || /^(الأستاذ|الاستاذ|الأستاذة|الاستاذة|المعلم|المعلمة)\s/.test(t)) return true; // «أ. فلان» توقيع المعلم
  return t.split(/[\s/\\|\-–—_.,،]+/).some((w) => w && NON_NAME_WORDS.has(nameKey(w)));
}

export function isHeaderWord(s) {
  return HEADER_WORDS.has(nameKey(s));
}

export function nameLikeness(s) {
  const t = String(s ?? '').replace(BIDI_RE, '').replace(/\s+/g, ' ').trim();
  if (!t || isHeaderWord(t) || isNonNameLine(t.replace(/^[\s\d٠-٩۰-۹().\-]+/, ''))) return 0;
  const chars = t.replace(/\s/g, '');
  if (!chars.length) return 0;
  const arabic = (chars.match(/[ء-يٱ-ۓۺ-ۿﭐ-﷿ﹰ-ﻼ]/g) || []).length;
  const marks = (chars.match(/[ً-ٰٟـ]/g) || []).length;
  const latin = (chars.match(/[A-Za-z]/g) || []).length;
  const hasDigit = new RegExp(`[${DIGIT_CLASS}]`).test(chars);
  const letterRatio = Math.min(1, (arabic + marks + latin * 0.6) / chars.length);
  const words = t.split(' ').length;
  const wordScore = words >= 2 && words <= 6 ? 1 : words === 1 ? 0.4 : 0.6;
  const lenScore = t.length > 60 ? 0.5 : 1;
  return letterRatio * wordScore * lenScore * (hasDigit ? 0.3 : 1);
}

export function cleanName(line) {
  let s = String(line ?? '').normalize('NFKC').replace(BIDI_RE, '').replace(/[  - 　]/g, ' ');
  // سطر بأعمدة (من جدول أو CSV): نختار الخلية الأشبه بالاسم
  const cells = s.split(/\t|[|;,،]/).map(c => c.trim()).filter(Boolean);
  if (cells.length > 1) {
    let best = cells[0], bestScore = -1;
    for (const c of cells) {
      const sc = nameLikeness(stripNumbering(c));
      if (sc > bestScore) { best = c; bestScore = sc; }
    }
    s = best;
  }
  s = stripNumbering(s);
  // ما بعد أول رقم ضجيج أعمدة (درجات/أرقام مدنية)
  s = s.replace(new RegExp(`[${DIGIT_CLASS}].*$`), '');
  s = s.replace(/ـ/g, '')
    .replace(/[^\p{L}\p{M}\s'’.\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s'’.\-]+|[\s'’.\-]+$/g, '')
    .trim();
  const letters = (s.match(/\p{L}/gu) || []).length;
  if (letters < 2 || isHeaderWord(s) || isNonNameLine(s)) return '';
  if (s.split(' ').length > 7) return ''; // جملة وليست اسمًا
  return s;
}

function stripNumbering(s) {
  const d = `[${DIGIT_CLASS}]+`;
  return s.trim()
    .replace(new RegExp(`^[(\\[]\\s*${d}\\s*[)\\]]\\s*[-.:ـ]?\\s*`), '')
    .replace(new RegExp(`^${d}\\s*[-.):/ـ\\]]+\\s*`), '')
    .replace(new RegExp(`^${d}\\s+`), '')
    .trim();
}

export function cleanNames(lines, existing = [], max = MAX_STUDENTS) {
  const seen = new Set((existing || []).map(nameKey));
  const names = [];
  let dup = 0, overLimit = 0, skipped = 0;
  const room = Math.max(0, max - (existing || []).length);
  for (const line of lines || []) {
    const n = cleanName(line);
    if (!n) { skipped++; continue; }
    const k = nameKey(n);
    if (seen.has(k)) { dup++; continue; }
    if (names.length >= room) { overLimit++; continue; }
    seen.add(k);
    names.push(n);
  }
  return { names, dup, overLimit, skipped };
}

let collator;
export function arCompare(a, b) {
  collator ||= new Intl.Collator('ar');
  return collator.compare(String(a ?? ''), String(b ?? ''));
}

// from[i] = الفهرس القديم للطالب الذي سيصبح في الموضع i (أو null لطالب جديد بلا درجات)
export function remapData(data, from) {
  const out = { weeks: {}, fin: {}, t: Date.now() };
  for (const [wk, w] of Object.entries(data?.weeks || {})) {
    const s = {};
    from.forEach((old, i) => {
      const arr = old == null ? null : w?.s?.[old];
      if (arr) s[i] = slotsFromRaw(arr);
    });
    out.weeks[wk] = { date: w?.date || '', lesson: w?.lesson || '', s };
    const abs = {};
    from.forEach((old, i) => { if (old != null && w?.abs?.[old] === true) abs[i] = true; });
    if (Object.keys(abs).length) out.weeks[wk].abs = abs;
    const absPrev = {};
    from.forEach((old, i) => { if (old != null && abs[i] && Array.isArray(w?.absPrev?.[old])) absPrev[i] = slotsFromRaw(w.absPrev[old]); });
    if (Object.keys(absPrev).length) out.weeks[wk].absPrev = absPrev;
    const star = {};
    from.forEach((old, i) => { if (old != null && w?.star?.[old] === true) star[i] = true; });
    if (Object.keys(star).length) out.weeks[wk].star = star;
  }
  from.forEach((old, i) => {
    const arr = old == null ? null : data?.fin?.[old];
    if (arr) out.fin[i] = arr.slice();
  });
  const notes = {};
  from.forEach((old, i) => {
    const list = old == null ? null : data?.notes?.[old];
    if (Array.isArray(list) && list.length) notes[i] = list.map(noteShape);
  });
  if (Object.keys(notes).length) out.notes = notes;
  return out;
}

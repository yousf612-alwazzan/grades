// كشوف قابلة للطباعة / الحفظ PDF (A4 أفقي). توليد HTML صافٍ: لا DOM ولا شبكة عند الاستيراد،
// فيمكن استيراده من Node للاختبار. الواجهة تضع الناتج داخل <div id="print-root"> ثم تستدعي platform.print().
//
// gradesReportHTML     : كشف الدرجات (part: 'p1' | 'p2' | 'final' | 'r4060' | 'all') — final/r4060 رسميان (OFFICIAL_PARTS)
// attendanceReportHTML : كشف الحضور والغياب
// studentReportHTML    : تقرير طالب واحد (يشمل الملاحظات — لا يُطبع إلا بطلب المعلم لهذا الطالب)
// REPORT_CSS           : تنسيق الكشوف + قواعد الطباعة (يُحقن مرة واحدة في <style>)

import CONFIG from './config.js';
import {
  WEEKS, ALL_WEEKS, weekTotal, ITEM_MAX, FIN_MAX, getItems, getWeekMeta, studentSummary, isAbsent, attendanceStatus,
  attendanceSummary, getNotes, toArabicDigits, fmt, countedWeeks, WEEK_MAX, FORMATIVE_MAX, TOTAL_MAX, WEIGHTS, REPORT_ORDER,
} from './grades-core.js';
import { T, tr, trCrit, isEn } from './i18n.js';

const HALF = Math.ceil(WEEKS / 2);                 // ٥
const FINALS_MAX = FIN_MAX.reduce((a, b) => a + b, 0); // ٦٠
const DASH = '—';
// الأسابيع المحسوبة (١٠ على الأقل)، وأي أسبوع بعدها فيه تاريخ أو رصد
function weeksShown(data, n) {
  let last = countedWeeks(data);
  for (let w = last + 1; w <= ALL_WEEKS; w++) if (weekStarted(data, w, n)) last = w;
  return Array.from({ length: last }, (_, k) => k + 1);
}
/** الكشوف الرسمية/النهائية: لا تُصدَّر إلا بعد اكتمال الرصد (انظر missingForOfficial في grades-core) */
export const OFFICIAL_PARTS = ['final', 'r4060'];
export const isOfficialPart = (part) => OFFICIAL_PARTS.includes(part);
const ABS = tr('غ');
const PRESENT = '✓';

const ar = toArabicDigits;
// عدد الأسابيع بصيغة العدد الصحيحة بعد حرف جر: أسبوع واحد، أسبوعين، ٣–١٠ أسابيع، ١١+ أسبوعًا
function weeksWord(n) {
  if (n === 1) return tr('أسبوع واحد');
  if (n === 2) return tr('أسبوعين');
  if (n % 100 >= 3 && n % 100 <= 10) return T`${ar(n)} أسابيع`;
  return T`${ar(n)} أسبوعًا`;
}
// اتجاه الكشف ولغته حسب لغة الواجهة (الإنجليزية LTR)
const dirAttr = () => (isEn() ? 'dir="ltr" lang="en"' : 'dir="rtl" lang="ar"');
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// نص يضعه المستخدم (اسم صف/طالب) معزولًا اتجاهيًا حتى لا يعيد ترتيب الترويسة الإنجليزية («الثامن / 4»)
const bdi = s => `<bdi>${esc(s)}</bdi>`;
const of = m => T`<span class="max">(من ${ar(m)})</span>`;

function dateText(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return ar(`${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`);
}
// تاريخ الأسبوع كما أدخله المعلم (غالبًا YYYY-MM-DD) بأرقام هندية؛ المختصر: يوم/شهر (لترويسات الأعمدة الضيقة)
const weekDate = s => (s ? ar(String(s).replace(/-/g, '/')) : '');
function shortDate(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s || '').trim());
  return m ? ar(`${m[3]}/${m[2]}`) : weekDate(s);
}

function headerBlock({ title, subtitle, classLabel, settings }) {
  const st = settings || {};
  const right = [tr('دولة الكويت'), tr('وزارة التربية'), st.school ? String(st.school) : '']
    .filter(Boolean).map(x => `<div>${esc(x)}</div>`).join('');
  const info = [
    [tr('الصف'), classLabel],
    [tr('المادة'), st.subject],
    [tr('المعلم'), st.teacher],
    [tr('العام الدراسي'), st.year],
  ].map(([k, v]) => `<div><span class="k">${k}:</span> <span class="v">${v ? bdi(ar(v)) : '<span class="blank-line"></span>'}</span></div>`).join('');
  return `<header class="r-head">
  <div class="r-org">${right}</div>
  <div class="r-title"><h1>${title}</h1>${subtitle ? `<div class="r-sub">${subtitle}</div>` : ''}</div>
  <div class="r-info">${info}</div>
</header>`;
}

function footerBlock(date) {
  const sig = [tr('المعلم'), tr('رئيس القسم'), tr('مدير المدرسة')]
    .map(x => T`<div class="sig"><div class="sig-k">${x}</div><div class="sig-line"></div><div class="sig-n">التوقيع</div></div>`).join('');
  return T`<footer class="r-foot"><div class="sigs">${sig}</div><div class="r-date">تاريخ الطباعة: ${dateText(date)}</div></footer>`;
}

function weekHead(w, data, extra = '', short = false) {
  const raw = getWeekMeta(data, w).date;
  const d = short ? shortDate(raw) : weekDate(raw);
  return T`<th class="r-wk"${extra}><span class="wk-n"><span class="wk-l">الأسبوع </span>${ar(w)}</span>${d ? `<span class="wk-d">${d}</span>` : ''}</th>`;
}

const cleanNames = names => (Array.isArray(names) ? names : []);
const n0 = names => Math.min(cleanNames(names).length, CONFIG.maxStudents);
const nameCell = name => `<td class="name">${esc(name)}</td>`;
// الفارغ (لم يُرصد) رمادي خفيف حتى لا يزاحم الدرجات؛ max: الدرجة أقل من النصف تُميَّز بلون
const numCell = (v, cls = '', max = 0) => {
  const nil = typeof v !== 'number';
  const low = !nil && max && v < max / 2;
  return `<td class="${['num', cls, nil ? 'nil' : '', low ? 'low' : ''].filter(Boolean).join(' ')}">${fmt(v)}</td>`;
};
// أسبوع لم يبدأ بعد (لا درجات ولا غياب لأحد ولا تاريخ): أعمدته فارغة تمامًا
function weekStarted(data, w, n) {
  if (getWeekMeta(data, w).date) return true;
  for (let i = 0; i < n; i++) if (isAbsent(data, w, i) || getItems(data, w, i).some((v) => v !== null)) return true;
  return false;
}
const avg = (xs) => { const v = xs.filter((x) => typeof x === 'number'); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
// شريط ملخص الصف أعلى الصفحة الأولى
function summaryStrip(items) {
  return `<div class="r-sum">${items.filter(Boolean).map(([k, v, cls]) => `<div class="r-sum-i ${cls || ''}"><span class="r-sum-v">${v}</span><span class="r-sum-k">${k}</span></div>`).join('')}</div>`;
}

const PARTS = {
  p1: { get title() { return tr('الفترة الأولى'); } },
  p2: { get title() { return tr('الفترة الثانية'); } },
  final: { get title() { return tr('رصد الدرجات النهائية'); } },
  r4060: { get title() { return tr('رصد 40 + 60'); } },
  all: { get title() { return tr('الكشف الشامل'); } },
};
// أسابيع كشف الفترة: الأولى ١–٥، والثانية ٦ حتى آخر أسبوع محسوب
const partWeeks = (P, data) => (P === 'p1' ? [1, HALF] : P === 'p2' ? [HALF + 1, countedWeeks(data)] : [1, countedWeeks(data)]);
const critLabel = (k) => esc(trCrit(CONFIG.criteria[k].label));

/** كشف الدرجات. p1/p2: البنود الثلاثة ومجموع كل أسبوع (من ١٥). final: البنائي والمشاريع والعملي والمجموع.
 *  r4060: رصد ٤٠ + ٦٠ (السلوك ٥، المشاركة ١٠، التطبيق ٢٥، البنائي ٤٠، المشاريع والعملي ومجموعها ٦٠، المجموع ١٠٠).
 *  all: مجاميع الأسابيع المحسوبة والبنائي والنهائي والمجموع. لا يتضمن الملاحظات. */
export function gradesReportHTML({ classLabel = '', names = [], data, settings = {}, part = 'all', date } = {}) {
  const P = PARTS[part] ? part : 'all';
  const n = n0(names);
  names = cleanNames(names);
  data = data || { weeks: {}, fin: {}, t: 0 };
  const [pw0, pw1] = partWeeks(P, data);
  const sub = P === 'p1' || P === 'p2'
    ? T`${PARTS[P].title} (الأسابيع ${ar(pw0)}–${ar(pw1)})`
    : PARTS[P].title;
  let head, rows = [];
  const finHeads = CONFIG.finals.map(f => `<th class="col-fin">${esc(trCrit(f.label))} ${of(f.max)}</th>`).join('');
  const sums = []; for (let i = 0; i < n; i++) sums.push(studentSummary(data, i));
  const absCell = `<td class="num abs-t">${ABS}</td>`;

  if (P === 'p1' || P === 'p2') {
    const ws = []; for (let w = pw0; w <= pw1; w++) ws.push(w);
    head = T`<tr><th rowspan="2" class="col-m">م</th><th rowspan="2" class="col-name">اسم الطالب</th>${ws.map(w => weekHead(w, data, ` colspan="${CONFIG.criteria.length + 1}"`)).join('')}</tr>
<tr>${ws.map(() => CONFIG.criteria.map(c => `<th class="crit">${esc(trCrit(c.short))}</th>`).join('') + T`<th class="crit tot">المجموع</th>`).join('')}</tr>`;
    for (let i = 0; i < n; i++) {
      const cells = ws.map(w => {
        if (isAbsent(data, w, i)) return T`<td class="abs" colspan="${CONFIG.criteria.length}">غائب</td><td class="num tot abs-t">${ABS}</td>`;
        return getItems(data, w, i).map(v => numCell(v, '', ITEM_MAX)).join('') + numCell(weekTotal(data, w, i), 'tot', WEEK_MAX);
      }).join('');
      rows.push(`<tr><td class="num m">${ar(i + 1)}</td>${nameCell(names[i])}${cells}</tr>`);
    }
  } else if (P === 'final') {
    head = T`<tr><th class="col-m">م</th><th class="col-name">اسم الطالب</th><th>التقويم البنائي ${of(FORMATIVE_MAX)}</th>${finHeads}<th>المجموع ${of(TOTAL_MAX)}</th></tr>`;
    for (let i = 0; i < n; i++) {
      const s = sums[i];
      rows.push(`<tr><td class="num m">${ar(i + 1)}</td>${nameCell(names[i])}${numCell(s.formative, 'tot', FORMATIVE_MAX)}${s.fin.map((v, k) => numCell(v, '', FIN_MAX[k])).join('')}${numCell(s.total, 'strong', TOTAL_MAX)}</tr>`);
    }
  } else if (P === 'r4060') {
    head = T`<tr><th rowspan="2" class="col-m">م</th><th rowspan="2" class="col-name">اسم الطالب</th><th colspan="${REPORT_ORDER.length + 1}">التقويم البنائي</th><th colspan="${CONFIG.finals.length + 1}">المشاريع والاختبار العملي</th><th rowspan="2">المجموع ${of(TOTAL_MAX)}</th></tr>
<tr>${REPORT_ORDER.map(k => `<th>${critLabel(k)} ${of(WEIGHTS[k])}</th>`).join('')}<th>${tr('البنائي')} ${of(FORMATIVE_MAX)}</th>${finHeads}<th>${tr('المجموع')} ${of(FINALS_MAX)}</th></tr>`;
    for (let i = 0; i < n; i++) {
      const s = sums[i];
      rows.push(`<tr><td class="num m">${ar(i + 1)}</td>${nameCell(names[i])}${REPORT_ORDER.map(k => numCell(s.conv[k], '', WEIGHTS[k])).join('')}${numCell(s.formative, 'tot', FORMATIVE_MAX)}${s.fin.map((v, k) => numCell(v, '', FIN_MAX[k])).join('')}${numCell(s.finSum, 'tot', FINALS_MAX)}${numCell(s.total, 'strong', TOTAL_MAX)}</tr>`);
    }
  } else {
    const ws = []; for (let w = 1; w <= pw1; w++) ws.push(w);
    const live = ws.map((w) => weekStarted(data, w, n));
    head = T`<tr><th class="col-m">م</th><th class="col-name">اسم الطالب</th>${ws.map(w => weekHead(w, data, live[w - 1] ? '' : ' data-future="1"', true)).join('')}<th>التقويم البنائي ${of(FORMATIVE_MAX)}</th>${finHeads}<th>المجموع ${of(TOTAL_MAX)}</th></tr>`;
    for (let i = 0; i < n; i++) {
      const s = sums[i];
      const wk = ws.map(w => (!live[w - 1] ? '<td class="num future"></td>' : isAbsent(data, w, i) ? absCell : numCell(s.weeks[w - 1], '', WEEK_MAX))).join('');
      rows.push(`<tr><td class="num m">${ar(i + 1)}</td>${nameCell(names[i])}${wk}${numCell(s.formative, 'tot', FORMATIVE_MAX)}${s.fin.map((v, k) => numCell(v, '', FIN_MAX[k])).join('')}${numCell(s.total, 'strong', TOTAL_MAX)}</tr>`);
    }
  }
  if (!rows.length) rows.push(T`<tr><td class="empty" colspan="99">لا يوجد طلاب في هذا الصف</td></tr>`);
  const conv = REPORT_ORDER.map(k => `${critLabel(k)} ${ar(WEIGHTS[k])}`).join(tr('، '));
  const note = P === 'p1' || P === 'p2' || P === 'all'
    ? T`<p class="r-legend">«${ABS}» = غائب في ذلك الأسبوع (لا يُحسب عليه) · «${DASH}» = لم تُرصد بعد · <span class="lg-low">ملوّن</span> = أقل من نصف الدرجة · مجموع الأسبوع من ${ar(WEEK_MAX)}</p>`
    : T`<p class="r-legend">التقويم البنائي = متوسط كل بند (من ${ar(ITEM_MAX)}) على ${weeksWord(pw1)} بعد التحويل: ${conv} · أسابيع الغياب لا تُحسب على الطالب · «${DASH}» = لم تُرصد بعد · <span class="lg-low">ملوّن</span> = أقل من نصف الدرجة</p>`;
  // ملخص الصف: عدد الطلاب، الأسابيع المرصودة، المتوسطات، ومن هم دون النصف
  let recorded = 0; for (let w = pw0; w <= pw1; w++) if (weekStarted(data, w, n)) recorded++;
  const fmtAvg = (v, m) => (v == null ? DASH : T`${fmt(v)} <small>من ${ar(m)}</small>`);
  const lowN = (k, m) => sums.filter((x) => typeof x[k] === 'number' && x[k] < m / 2).length;
  const period = P === 'p1' || P === 'p2';
  const strip = n ? summaryStrip([
    [tr('عدد الطلاب'), ar(n)],
    P === 'final' ? null : [tr('الأسابيع المرصودة'), T`${ar(recorded)} <small>من ${ar(pw1 - pw0 + 1)}</small>`],
    [tr('متوسط التقويم البنائي'), fmtAvg(avg(sums.map((x) => x.formative)), FORMATIVE_MAX)],
    period ? null : [tr('متوسط المجموع'), fmtAvg(avg(sums.map((x) => x.total)), TOTAL_MAX)],
    period ? [tr('دون النصف في البنائي'), ar(lowN('formative', FORMATIVE_MAX)), 'warn'] : [tr('دون النصف في المجموع'), ar(lowN('total', TOTAL_MAX)), 'warn'],
  ]) : '';
  return `<div class="report report-grades report-${P}" ${dirAttr()}>
${headerBlock({ title: T`كشف درجات الصف ${bdi(classLabel)}`.trim(), subtitle: esc(sub), classLabel, settings })}
${strip}
<table class="r-table"><thead>${head}</thead><tbody>${rows.join('')}</tbody></table>
${note}
${footerBlock(date)}
</div>`;
}

/** كشف الحضور والغياب: ✓ حاضر · غ غائب · فارغ لم يُرصد. نسبة الحضور = الحضور ÷ الأسابيع المرصودة. */
export function attendanceReportHTML({ classLabel = '', names = [], data, settings = {}, date } = {}) {
  const n = n0(names);
  names = cleanNames(names);
  data = data || { weeks: {}, fin: {}, t: 0 };
  const sum = attendanceSummary(data, n);
  const ws = weeksShown(data, n);
  const live = ws.map((w) => weekStarted(data, w, n));
  const head = T`<tr><th class="col-m">م</th><th class="col-name">اسم الطالب</th>${ws.map(w => weekHead(w, data, live[w - 1] ? '' : ' data-future="1"', true)).join('')}<th>عدد أسابيع الغياب</th><th>نسبة الحضور</th></tr>`;
  const perWeek = ws.map(() => 0);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const cells = ws.map((w, k) => {
      const st = attendanceStatus(data, w, i);
      if (st === 'absent') { perWeek[k]++; return `<td class="att abs-t">${ABS}</td>`; }
      return st === 'present' ? `<td class="att ok">${PRESENT}</td>` : `<td class="att${live[k] ? '' : ' future'}"></td>`;
    }).join('');
    const { count, present } = sum[i];
    const rec = count + present;
    const pct = rec ? T`${ar(Math.round((present / rec) * 100))}%` : DASH;
    rows.push(`<tr><td class="num m">${ar(i + 1)}</td>${nameCell(names[i])}${cells}<td class="num tot${count >= 2 ? ' low' : ''}">${ar(count)}</td><td class="num${rec ? '' : ' nil'}">${pct}</td></tr>`);
  }
  if (!rows.length) rows.push(T`<tr><td class="empty" colspan="99">لا يوجد طلاب في هذا الصف</td></tr>`);
  else {
    const total = perWeek.reduce((a, b) => a + b, 0);
    rows.push(T`<tr class="sum-row"><td class="num m"></td><td class="name">عدد الغائبين</td>${perWeek.map(c => `<td class="num">${ar(c)}</td>`).join('')}<td class="num tot">${ar(total)}</td><td></td></tr>`);
  }
  let absTotal = 0; let absStudents = 0; let many = 0;
  for (let i = 0; i < n; i++) { absTotal += sum[i].count; if (sum[i].count) absStudents++; if (sum[i].count >= 2) many++; }
  const strip = n ? summaryStrip([
    [tr('عدد الطلاب'), ar(n)],
    [tr('الأسابيع المرصودة'), T`${ar(live.filter(Boolean).length)} <small>من ${ar(ws.length)}</small>`],
    [tr('مرات الغياب'), ar(absTotal)],
    [tr('طلاب غابوا'), ar(absStudents)],
    [tr('غابوا أسبوعين أو أكثر'), ar(many), 'warn'],
  ]) : '';
  return T`<div class="report report-attendance" ${dirAttr()}>
${headerBlock({ title: esc(tr('كشف الحضور والغياب')), subtitle: classLabel ? T`الصف ${bdi(classLabel)}` : '', classLabel, settings })}
${strip}
<table class="r-table"><thead>${head}</thead><tbody>${rows.join('')}</tbody></table>
<p class="r-legend">«${PRESENT}» = حاضر · «${ABS}» = غائب · خانة فارغة = لم يُرصد الأسبوع بعد · <span class="lg-low">ملوّن</span> = غاب أسبوعين أو أكثر</p>
${footerBlock(date)}
</div>`;
}

/** تقرير طالب واحد: درجات الأسابيع بالبنود، الحضور، الملخص النهائي، والملاحظات المؤرخة. */
export function studentReportHTML({ classLabel = '', names = [], data, settings = {}, idx = 0, date } = {}) {
  names = cleanNames(names);
  data = data || { weeks: {}, fin: {}, t: 0 };
  const s = studentSummary(data, idx);
  const crit = CONFIG.criteria.map(c => `<th>${esc(trCrit(c.label))} ${of(ITEM_MAX)}</th>`).join('');
  const wrows = [];
  let absN = 0;
  for (let w = 1; w <= ALL_WEEKS; w++) {
    const m = getWeekMeta(data, w);
    const absent = isAbsent(data, w, idx);
    // بعد الأسابيع المحسوبة: لا يظهر إلا ما رُصد فيه شيء (لا يحدث عادةً)
    if (w > s.cw && !absent && getItems(data, w, idx).every(v => v === null)) continue;
    if (absent) absN++;
    const items = absent
      ? T`<td class="abs" colspan="${CONFIG.criteria.length}">غائب</td><td class="num tot abs-t">${ABS}</td>`
      : getItems(data, w, idx).map(v => numCell(v, '', ITEM_MAX)).join('') + numCell(weekTotal(data, w, idx), 'tot', WEEK_MAX);
    wrows.push(`<tr><td class="num">${ar(w)}</td><td class="num">${weekDate(m.date) || DASH}</td><td class="lesson">${m.lesson ? esc(m.lesson) : DASH}</td>${items}</tr>`);
  }
  const convRows = REPORT_ORDER.map(k => `<tr><th>${critLabel(k)}</th><td class="num">${fmt(s.conv[k])} ${of(WEIGHTS[k])}</td></tr>`).join('');
  const fins = CONFIG.finals.map((f, i) => `<tr><th>${esc(trCrit(f.label))}</th><td class="num">${fmt(s.fin[i])} ${of(f.max)}</td></tr>`).join('');
  const notes = getNotes(data, idx);
  const notesHtml = notes.length
    ? `<ul class="r-notes">${notes.map(x => `<li><span class="note-d">${dateText(new Date(x.t))}</span> ${esc(x.text)}</li>`).join('')}</ul>`
    : tr('<p class="muted">لا توجد ملاحظات.</p>');
  return T`<div class="report report-student" ${dirAttr()}>
${headerBlock({ title: esc(tr('تقرير متابعة طالب')), subtitle: T`الطالب: ${bdi(names[idx] ?? '')}`, classLabel, settings })}
<div class="st-grid">
<section class="st-weeks"><h2>درجات الأسابيع</h2>
<table class="r-table"><thead><tr><th>الأسبوع</th><th>التاريخ</th><th>الدرس</th>${crit}<th>المجموع ${of(WEEK_MAX)}</th></tr></thead><tbody>${wrows.join('')}</tbody></table>
<p class="r-legend">${T`أسابيع الغياب لا تُحسب على الطالب · الأسابيع المحسوبة: ${ar(s.cw)}`}</p></section>
<section class="st-side"><h2>الملخص</h2>
<table class="r-table r-kv"><tbody>
${convRows}
<tr><th>التقويم البنائي</th><td class="num">${fmt(s.formative)} ${of(FORMATIVE_MAX)}</td></tr>
${fins}
<tr><th>مجموع المشاريع والعملي</th><td class="num">${fmt(s.finSum)} ${of(FINALS_MAX)}</td></tr>
<tr class="strong-row"><th>المجموع</th><td class="num">${fmt(s.total)} ${of(TOTAL_MAX)}</td></tr>
<tr><th>أسابيع الغياب</th><td class="num">${ar(absN)}</td></tr>
</tbody></table>
<h2>ملاحظات المعلم</h2>${notesHtml}</section>
</div>
${footerBlock(date)}
</div>`;
}

/** تقرير القسم (رئيس القسم): كل الشعب — المعلم، الطلاب، الرصد، المتوسطات، دون النصف، الغياب. */
export function deptReportHTML({ sections = [], settings = {}, date } = {}) {
  const rows = sections.map((x, i) => {
    const n = n0(x.names);
    const d = x.data || { weeks: {}, fin: {}, t: 0 };
    const sums = []; for (let k = 0; k < n; k++) sums.push(studentSummary(d, k));
    const att = attendanceSummary(d, n);
    const cw = countedWeeks(d);
    let weeks = 0; for (let w = 1; w <= cw; w++) if (weekStarted(d, w, n)) weeks++;
    const form = avg(sums.map((s) => s.formative)); const tot = avg(sums.map((s) => s.total));
    const low = sums.filter((s) => typeof s.formative === 'number' && s.formative < FORMATIVE_MAX / 2).length;
    const abs = att.reduce((a, s) => a + s.count, 0);
    return `<tr><td class="num m">${ar(i + 1)}</td><td class="name">${esc(x.label)}</td><td class="name">${x.teacher ? esc(x.teacher) : DASH}</td><td class="num">${ar(n)}</td><td class="num">${ar(weeks)}</td><td class="num${x.pr < 30 ? ' low' : ''}">${ar(x.pr)}%</td>${numCell(form, '', FORMATIVE_MAX)}${numCell(tot, 'tot', TOTAL_MAX)}<td class="num${low ? ' low' : ''}">${ar(low)}</td><td class="num">${ar(abs)}</td></tr>`;
  });
  if (!rows.length) rows.push(T`<tr><td class="empty" colspan="99">لا توجد شعب بعد</td></tr>`);
  const all = sections.filter((x) => x.pr > 0);
  const strip = summaryStrip([
    [tr('عدد الشعب'), ar(sections.length)],
    [tr('المعلمون'), ar(new Set(sections.map((x) => x.teacher).filter(Boolean)).size)],
    [tr('متوسط الرصد'), T`${ar(all.length ? Math.round(all.reduce((a, x) => a + x.pr, 0) / all.length) : 0)}%`],
    [tr('شعب رصدها أقل من 30%'), ar(sections.filter((x) => x.pr < 30).length), 'warn'],
  ]);
  return T`<div class="report report-dept" ${dirAttr()}>
${headerBlock({ title: esc(tr('تقرير القسم')), subtitle: esc(tr('متابعة الرصد في كل الشعب')), classLabel: '', settings })}
${strip}
<table class="r-table"><thead><tr><th class="col-m">م</th><th>الشعبة</th><th>المعلم</th><th>الطلاب</th><th>الأسابيع المرصودة</th><th>نسبة الرصد</th><th>متوسط التقويم البنائي ${of(FORMATIVE_MAX)}</th><th>متوسط المجموع ${of(TOTAL_MAX)}</th><th>دون النصف (البنائي)</th><th>مرات الغياب</th></tr></thead><tbody>${rows.join('')}</tbody></table>
<p class="r-legend"><span class="lg-low">ملوّن</span> = يحتاج متابعة (رصد أقل من 30% أو طلاب دون النصف)</p>
${footerBlock(date)}
</div>`;
}

// اسم ملف/عنوان مقترح لمهمة الطباعة (يظهر اسمًا لملف PDF)
/** شهادة تقدير لطالب (صفحة A4 أفقية). reason: سبب التقدير كما كتبه المعلم. */
export function certificateHTML({ classLabel = '', name = '', reason = '', settings = {}, date } = {}) {
  const st = settings || {};
  const org = [tr('دولة الكويت'), tr('وزارة التربية'), st.school ? String(st.school) : ''].filter(Boolean).map((x) => esc(x)).join(' — ');
  const cls = [classLabel ? T`الصف ${bdi(classLabel)}` : '', st.subject ? T`مادة ${esc(st.subject)}` : ''].filter(Boolean).join(' — ');
  return T`<div class="report report-cert" ${dirAttr()}><div class="cert-frame">
  <div class="cert-org">${org}</div>
  <div class="cert-badge" aria-hidden="true">🏆</div>
  <h1 class="cert-title">شهادة تقدير</h1>
  <p class="cert-lead">يسرّنا أن نقدّم هذه الشهادة للطالب</p>
  <div class="cert-name">${esc(name)}</div>
  ${reason ? `<p class="cert-reason">${esc(reason)}</p>` : ''}
  ${cls ? `<p class="cert-class">${cls}</p>` : ''}
  <p class="cert-wish">مع تمنياتنا له بدوام التميّز والنجاح</p>
  <div class="cert-sigs"><div><span>معلم المادة</span><b>${st.teacher ? esc(st.teacher) : '<span class="blank-line"></span>'}</b></div><div><span>التاريخ</span><b>${dateText(date)}</b></div></div>
</div></div>`;
}

export function reportTitle(kind, classLabel = '') {
  const t = { p1: tr('كشف_الفترة_الأولى'), p2: tr('كشف_الفترة_الثانية'), final: tr('كشف_الرصد_النهائي'), r4060: tr('كشف_رصد_40_60'), all: tr('كشف_الدرجات_الشامل'), attendance: tr('كشف_الحضور_والغياب'), student: tr('تقرير_طالب') }[kind] || tr('كشف');
  const label = String(classLabel || '').replace(/[\\/:*?"<>|\u0000-\u001F]+/g, '').trim().replace(/\s+/g, '_');
  return label ? `${t}_${label}` : t;
}

// أسماء الأصناف هنا تبدأ غالبًا بـ r- حتى لا تتصادم مع app.css (مثل .wk و.kv و.notes في الواجهة)
export const REPORT_CSS = `
.report-cert { page: cert; }
@page cert { size: A4 landscape; margin: 10mm; @bottom-center { content: none; } }
.report .cert-frame { height: 186mm; border: 3mm double #b07a04; border-radius: 6mm; padding: 10mm 16mm; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3mm; text-align: center;
  background: radial-gradient(circle at 50% 0, #fff8e1, #fff 60%); }
.report .cert-org { font-weight: 700; font-size: 12pt; color: #444; }
.report .cert-badge { font-size: 40pt; line-height: 1; }
.report .cert-title { font-size: 38pt; margin: 0; color: #8a5a00; letter-spacing: 0; }
.report .cert-lead { font-size: 15pt; margin: 0; }
.report .cert-name { font-size: 30pt; font-weight: 800; padding: 1mm 10mm 2mm; border-bottom: 1pt solid #b07a04; }
.report .cert-reason { font-size: 16pt; margin: 2mm 0 0; max-width: 220mm; }
.report .cert-class { font-size: 13pt; margin: 0; color: #333; }
.report .cert-wish { font-size: 13pt; margin: 2mm 0 0; color: #555; }
.report .cert-sigs { display: flex; gap: 40mm; margin-top: 8mm; font-size: 12pt; }
.report .cert-sigs > div { display: grid; gap: 2mm; min-width: 50mm; }
.report .cert-sigs b { border-top: 1pt solid #000; padding-top: 2mm; font-weight: 700; }
#print-root { display: none; }
@page { size: A4 landscape; margin: 9mm 9mm 11mm; @bottom-center { content: "${tr('صفحة')} " counter(page) " ${tr('من')} " counter(pages); font: 8pt 'Cairo', sans-serif; color: #555; } }
@media print {
  html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; }
  body > *:not(#print-root) { display: none !important; }
  #print-root { display: block !important; }
}
.report { font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif; color: #000; background: #fff; direction: rtl;
  font-size: 10pt; line-height: 1.35; width: 100%; box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.report[dir="ltr"] { direction: ltr; }
.report + .report { break-before: page; page-break-before: always; }
.report *, .report *::before, .report *::after { box-sizing: border-box; }
.report .r-head { display: grid; grid-template-columns: 1fr 1.4fr 1fr; align-items: center; gap: 6mm;
  border-bottom: 1.5pt solid #000; padding-bottom: 2.5mm; margin-bottom: 3mm; }
.report .r-org { font-weight: 700; font-size: 10.5pt; line-height: 1.5; text-align: start; }
.report .r-title { text-align: center; }
.report .r-title h1 { font-size: 15pt; font-weight: 800; margin: 0; }
.report .r-sub { font-size: 11pt; font-weight: 600; margin-top: 1mm; }
.report .r-info { font-size: 9.5pt; line-height: 1.6; text-align: start; justify-self: end; min-width: 55mm; }
.report .r-info .k { font-weight: 700; }
.report .blank-line { display: inline-block; width: 30mm; border-bottom: 0.6pt dotted #000; }
.report .r-table { width: 100%; border-collapse: collapse; table-layout: auto; font-size: 9pt; }
.report .r-table thead { display: table-header-group; }
.report .r-table tr { break-inside: avoid; page-break-inside: avoid; }
.report .r-table th, .report .r-table td { border: 0.6pt solid #555; padding: 0.9mm 1mm; text-align: center; vertical-align: middle; }
.report .r-table th { background: #dfe5ee; color: #0b1f3a; font-weight: 800; font-size: 8.5pt; line-height: 1.25; border-color: #444; }
.report .r-table td.name { text-align: start; font-weight: 700; padding-inline-start: 2mm; line-height: 1.25; font-size: 9.5pt; white-space: normal; }
.report .r-table td.num { font-variant-numeric: tabular-nums; white-space: nowrap; font-size: 9.5pt; font-weight: 600; }
.report .r-table td.nil { color: #9a9a9a; font-weight: 400; }
.report .r-table td.low { background: #fde3e3 !important; color: #a1121b; font-weight: 800; }
.report .r-table td.future, .report .r-table th[data-future] { background: #f6f6f6 !important; color: #999; }
.report .lg-low { background: #fde3e3; color: #a1121b; font-weight: 800; padding: 0 1.5mm; border-radius: 1mm; }
.report .r-sum { display: flex; gap: 2.5mm; margin: 0 0 3mm; }
.report .r-sum-i { flex: 1; border: 0.6pt solid #9aa8bb; border-radius: 2mm; padding: 1.5mm 2mm; text-align: center; background: #f4f7fb; }
.report .r-sum-i.warn { border-color: #e5a3a7; background: #fdf1f1; }
.report .r-sum-v { display: block; font-size: 13pt; font-weight: 800; line-height: 1.2; font-variant-numeric: tabular-nums; }
.report .r-sum-v small { font-size: 8pt; font-weight: 600; color: #555; }
.report .r-sum-k { display: block; font-size: 8pt; color: #333; font-weight: 600; }
.report .r-table td.m { width: 7mm; }
.report .r-table td.tot { background: #f2f2f2; font-weight: 700; }
.report .r-table td.strong { font-weight: 800; background: #e6e6e6; }
.report .r-table td.abs { font-weight: 700; letter-spacing: 0.5pt; background: repeating-linear-gradient(135deg, #fff 0 2px, #ececec 2px 4px); }
.report .r-table td.abs-t { font-weight: 800; }
.report .r-table td.att { min-width: 9mm; font-size: 10pt; }
.report .r-table td.att.ok { font-family: 'Segoe UI Symbol', 'DejaVu Sans', 'Cairo', sans-serif; }
.report .r-table td.empty { padding: 6mm; color: #333; }
.report .r-table tbody tr:nth-child(even) td:not(.tot):not(.strong):not(.abs):not(.low):not(.future) { background: #f5f7fa; }
.report .r-table .sum-row td { font-weight: 800; background: #e6e6e6; border-top: 1.2pt solid #000; }
.report .col-m { width: 7mm; }
.report .col-name { min-width: 46mm; }
.report.report-all .col-name, .report.report-p1 .col-name, .report.report-p2 .col-name { min-width: 36mm; }
/* أعمدة كثيرة (تفصيل الفترة، الحضور بـ١٣–١٥ أسبوعًا): تخطيط ثابت بعرض الصفحة بدل الاعتماد على تصغير المتصفح */
.report.report-p1 .r-table, .report.report-p2 .r-table, .report.report-attendance .r-table { table-layout: fixed; width: 100%; }
.report.report-p1 .col-name, .report.report-p2 .col-name, .report.report-attendance .col-name { width: 34mm; min-width: 0; }
.report.report-p1 .col-m, .report.report-p2 .col-m, .report.report-attendance .col-m { width: 7mm; }
.report.report-p1 .r-table th, .report.report-p2 .r-table th, .report.report-attendance .r-table th { overflow-wrap: anywhere; padding-inline: 0.3mm; font-size: 7.5pt; }
.report.report-p1 .r-table td, .report.report-p2 .r-table td, .report.report-attendance .r-table td { padding-inline: 0.3mm; overflow-wrap: anywhere; }
.report.report-attendance .r-table td.att { min-width: 0; }
.report.report-p1 .r-table th .max, .report.report-p2 .r-table th .max { white-space: normal; }
.report.report-all .r-table th { font-size: 8pt; }
.report th.r-wk .wk-n { display: block; }
.report th.r-wk .wk-d { display: block; font-weight: 400; font-size: 7.5pt; white-space: nowrap; }
.report th.crit { font-size: 7.5pt; font-weight: 600; padding: 0.4mm 0.3mm; }
.report th.crit.tot { background: #d6d6d6; }
.report .max { font-weight: 400; font-size: 0.85em; white-space: nowrap; }
.report.report-p1 .r-table, .report.report-p2 .r-table { font-size: 8.5pt; }
.report.report-p1 .r-table td, .report.report-p2 .r-table td { padding: 0.5mm 0.4mm; }
.report.report-p1 td.name, .report.report-p2 td.name { padding-inline-start: 1.5mm; }
.report .r-legend { font-size: 8pt; margin: 1.5mm 0 0; color: #222; }
.report .r-foot { margin-top: 6mm; break-inside: avoid; page-break-inside: avoid; }
.report .sigs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12mm; }
.report .sig { text-align: center; font-size: 10pt; }
.report .sig-k { font-weight: 700; }
.report .sig-line { border-bottom: 0.8pt solid #000; height: 10mm; margin: 0 6mm; }
.report .sig-n { font-size: 8pt; color: #333; margin-top: 0.5mm; }
.report .r-date { margin-top: 3mm; font-size: 9pt; text-align: end; }
.report h2 { font-size: 11pt; margin: 0 0 1.5mm; }
.report .st-grid { display: grid; grid-template-columns: 2fr 1fr; gap: 6mm; align-items: start; }
.report .st-weeks td.lesson { text-align: start; max-width: 50mm; overflow-wrap: anywhere; }
.report .r-kv th { text-align: start; width: 45%; }
.report .r-kv td { text-align: start; }
.report .r-kv .strong-row th, .report .r-kv .strong-row td { font-weight: 800; background: #e6e6e6; }
.report .st-side h2 + .r-notes, .report .st-side .r-table + h2 { margin-top: 4mm; }
.report .r-notes { margin: 0; padding: 0; list-style: none; font-size: 9pt; }
.report .r-notes li { border-bottom: 0.5pt dotted #777; padding: 1mm 0; break-inside: avoid; overflow-wrap: anywhere; }
.report .note-d { font-weight: 700; margin-inline-end: 1.5mm; white-space: nowrap; }
.report .muted { color: #444; font-size: 9pt; }
/* طباعة طولية (مثل الجوال): ترويسات مختصرة وخط أصغر حتى يبقى الجدول واضحًا في عرض الصفحة */
@media print and (orientation: portrait) {
  .report { font-size: 9pt; }
  .report .r-head { grid-template-columns: 1fr 1.6fr 1fr; gap: 3mm; }
  .report .r-title h1 { font-size: 13pt; }
  .report .r-table th, .report .r-table td { padding: 0.6mm 0.4mm; }
  .report .r-table td.num, .report .r-table td.name { font-size: 8.5pt; }
  .report .r-table th { font-size: 7.5pt; }
  .report .wk-l, .report .wk-d, .report .max { display: none; }
  .report .col-name { min-width: 34mm; }
  .report .r-sum-v { font-size: 11pt; }
}
`;

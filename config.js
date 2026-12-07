// إعدادات التطبيق القابلة للتخصيص.
// هذا الملف هو أول مكان يُعدَّل لتخصيص التطبيق (يدويًا أو عبر Claude Code). راجع CLAUDE.md.
// تنبيه: تغيير عدد الأسابيع أو البنود أو الحدود يغيّر قواعد الحساب والتصدير؛ شغّل الاختبارات بعده (npm test).

export const CONFIG = {
  appName: 'متابعة الدرجات',
  version: '2.33.0',
  releaseDate: '2026-12-07',

  // قواعد الدرجات (قرار صاحب البرنامج 2026-12-07)
  // الأسابيع المحسوبة = من ١ إلى max(weeks، آخر أسبوع رُصد فيه شيء للصف) — weeks هو الحد الأدنى (١٠)
  weeks: 10,
  // أسابيع بعد العاشر (١١–١٥): تدخل في الحساب تلقائيًا إذا رُصد فيها شيء
  extraWeeks: 5,
  // البنود الظاهرة. الرصد كله من itemMax (٥)، ويُحوَّل في التقارير: متوسط البند × (weight ÷ ٥).
  // slot = موضع البند في المصفوفة المخزّنة [b, t, a, p] — لا يتغير (الأجهزة القديمة والحساب والشعب المشتركة تقرؤها بهذا الترتيب).
  criteria: [
    { key: 'b', label: 'السلوك', short: 'سلوك', slot: 0, weight: 5 },
    { key: 'a', label: 'التطبيق', short: 'تطبيق', slot: 2, weight: 25 },
    { key: 'p', label: 'المشاركة', short: 'مشاركة', slot: 3, weight: 10 },
  ],
  // عدد خانات المصفوفة المخزّنة لكل طالب/أسبوع. الخانة 1 كانت «الأدوات» (حُذف البند): تبقى null دائمًا ولا تُقرأ.
  slots: 4,
  // ترتيب البنود في التقارير الرسمية: السلوك ٥، المشاركة ١٠، التطبيق ٢٥
  reportOrder: ['b', 'p', 'a'],
  itemMax: 5,
  finals: [
    { key: 'p1', label: 'المشروع الأول', short: 'مشروع 1', max: 10 },
    { key: 'p2', label: 'المشروع الثاني', short: 'مشروع 2', max: 20 },
    { key: 'pr', label: 'الاختبار العملي', short: 'العملي', max: 30 },
  ],
  maxStudents: 60,

  // أزرار الإدخال السريع (نمط الأزرار)
  chipValues: [5, 4.5, 4, 3, 2, 1, 0],

  // تذكير النسخ الاحتياطي بعد هذا العدد من الأيام
  backupReminderDays: 7,

  // العرض الحي: STUN احتياطي فقط (يعمل على نفس الشبكة بدونه غالبًا)
  stunServers: ['stun:stun.l.google.com:19302'],
  // رابط صفحة العرض على الكمبيوتر. فارغ = نفس رابط التطبيق + view.html
  // (في تطبيق أندرويد ضع هنا رابط الاستضافة، مثل https://example.netlify.app/view.html)
  viewUrl: 'https://mtaba.pages.dev/view.html',
  // رابط التطبيق الحالي. الرابط القديم (فيه اسم صاحب التطبيق) يبقى فترة ويعرض رسالة «انتقلنا» إليه
  siteUrl: 'https://mtaba.pages.dev/',
  // التصميم الجديد للجوال: false = الجوال على الشكل الحالي (الكمبيوتر على الجديد دائمًا). غيّرها true لما نعتمده
  newPhoneDesign: false,
  oldHosts: ['yousf612-alwazzan.github.io'],
  // خادم المزامنة المشفّرة (نسخة الآيفون والموقع فقط — أندرويد لا يستعمله). فارغ = بلا حسابات.
  cloudUrl: 'https://grades-sync.grades-sync.workers.dev',

  toastMs: 2600,
  saveDebounceMs: 200,
  undoDeleteMs: 10000,

  // أوقات حصص المرحلة المتوسطة [بداية، نهاية] — يُبنى عليها تذكير الحصص من جدول المدرسة
  bells: [['07:40', '08:25'], ['08:30', '09:15'], ['09:30', '10:15'], ['10:20', '11:05'], ['11:10', '11:55'], ['12:05', '12:50'], ['12:55', '13:40']],

  // أقسام المدرسة (حساب المزامنة): كل قسم له شعبه — نفس الفصل يأخذه معلم واحد من كل قسم.
  // الرموز ثابتة (نفسها في server/worker.js وserver/admin.mjs) — لإضافة قسم أضفه في الثلاثة.
  departments: [
    { id: 'cs', ar: 'الحاسوب', en: 'Computer' },
    { id: 'ar', ar: 'اللغة العربية', en: 'Arabic' },
    { id: 'en', ar: 'اللغة الإنجليزية', en: 'English' },
    { id: 'math', ar: 'الرياضيات', en: 'Mathematics' },
    { id: 'sci', ar: 'العلوم', en: 'Science' },
    { id: 'isl', ar: 'التربية الإسلامية', en: 'Islamic Education' },
    { id: 'soc', ar: 'الاجتماعيات', en: 'Social Studies' },
    { id: 'pe', ar: 'التربية البدنية', en: 'Physical Education' },
    { id: 'art', ar: 'التربية الفنية', en: 'Art' },
    { id: 'music', ar: 'التربية الموسيقية', en: 'Music' },
  ],

  // المادة الافتراضية للجميع إن كانت فارغة (يقدر المعلم يغيّرها من الإعدادات)
  defaultSubject: { ar: 'الحاسوب', en: 'Computer' },
  defaultSettings: {
    teacher: '', subject: '', year: '',
    theme: 'auto', textScale: 'normal', lang: 'ar',
    // تذكير الحصص: الجدول الأسبوعي، والتنبيه قبل الحصة بكم دقيقة، وتشغيل/إيقاف التذكير
    schedule: [], remindBefore: '10', remindersOn: true,
    // أوقات حصص الصفوف تلقائيًا من «جدول المدرسة» (كل صف يأخذ وقت حصته)
    ttAuto: true,
    inputMode: 'chips', autoAdvance: true, haptics: true,
    turnUrl: '', turnUser: '', turnPass: '',
    viewUrl: '', tourDone: false,
    // ما يظهر على شاشة العرض للطلاب: نجوم التميّز (نعم)، علامات التنبيه ❗ (لا)، وطلاب تُخفى عنهم ❗ لكل صف
    liveShowStars: true, liveShowIssues: false, liveIssueHidden: {}, liveAllowEdit: true,
  },
};

export default CONFIG;

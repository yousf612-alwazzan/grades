// Service Worker: يخزّن كل ملفات التطبيق ليعمل بدون إنترنت (cache-first بنسخة ثابتة).
// CACHE_VERSION وقائمة الملفات يكتبهما سكربت البناء scripts/build-web.mjs.
const CACHE_VERSION = '42e6a654e0cb';
const CACHE = 'grades-' + CACHE_VERSION;
const PRECACHE = ["./","./app.css","./app.js","./changelog.js","./cloud.js","./config.js","./fonts/IBM-PLEX-LICENSE.txt","./fonts/cairo-arabic-400-normal.woff2","./fonts/cairo-arabic-600-normal.woff2","./fonts/cairo-arabic-800-normal.woff2","./fonts/cairo-latin-400-normal.woff2","./fonts/cairo-latin-600-normal.woff2","./fonts/cairo-latin-800-normal.woff2","./fonts/ibm-plex-arabic-400.ttf","./fonts/ibm-plex-arabic-600.ttf","./fonts/ibm-plex-arabic-700.ttf","./grades-core.js","./i18n-en.js","./i18n.js","./icons/apple-touch-icon.png","./icons/favicon.svg","./icons/icon-192.png","./icons/icon-512.png","./icons/maskable-512.png","./importers.js","./index.html","./lesson-plans.js","./live.js","./manifest.webmanifest","./nd-class.css","./nd-home.css","./nd-m.css","./nd.css","./platform.js","./reminders.js","./reports.js","./school.js","./store.js","./timetable.js","./transfer.js","./ui.js","./vendor/fflate.min.js","./vendor/jsQR.js","./vendor/jszip.min.js","./vendor/pdfjs/pdf.min.mjs","./vendor/pdfjs/pdf.worker.min.mjs","./vendor/qrcode.js","./vendor/tesseract/LICENSE.txt","./vendor/tesseract/core/tesseract-core-lstm.wasm.js","./vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js","./vendor/tesseract/lang/ara.traineddata.gz","./vendor/tesseract/tesseract.min.js","./vendor/tesseract/worker.min.js","./view.css","./view.html","./view.js","./view.webmanifest","./xlsx-export.js"];
// بعض الاستضافات (Cloudflare Pages) تحوّل ‎/view.html إلى ‎/view. الاستجابة المحوَّلة يرفضها المتصفح لو قُدّمت
// لتنقّل صفحة (شاشة العرض أو إطار الإدارة لا يفتح)، فنخزّن ونقدّم نسخة نظيفة منها.
const clean = async (res) => (res && res.redirected
  ? new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers })
  : res);
const isView = (path) => /\/view(\.html)?$/.test(path);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // المكتبات والخطوط لا تتغيّر بين الإصدارات (~١٣ ميجا): نأخذها من النسخة السابقة بدل تنزيلها من جديد.
    // (إن حدّثت مكتبة في vendor/ فغيّر اسم ملفها حتى تُنزَّل.) الباقي: cache 'reload' حتى لا نأخذ نسخة قديمة.
    await Promise.all(PRECACHE.map(async (url) => {
      try {
        if (/(^|\/)(vendor|fonts)\//.test(url)) {
          const old = await caches.match(url, { ignoreSearch: true });
          if (old) { await cache.put(url, old); return; }
        }
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res.ok) await cache.put(url, await clean(res));
      } catch { /* يُجلب لاحقًا عند الطلب */ }
    }));
    // نتفعّل مباشرة دائمًا — حتى لا يبقى جهاز (مثل كمبيوتر المدرسة المفتوح طول اليوم) على نسخة قديمة.
    // الصفحة المفتوحة تكمل عملها، وتعيد التحميل بنفسها في لحظة آمنة (controllerchange).
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('grades-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  if (CACHE_VERSION.startsWith('__')) return; // وضع التطوير (web/src بدون بناء): بلا تخزين مؤقت
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/version.txt')) return; // دائمًا من الشبكة

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return req.mode === 'navigate' ? clean(cached) : cached;
    if (req.mode === 'navigate') {
      const shell = await cache.match(isView(url.pathname) ? './view.html' : './index.html');
      try {
        const res = await fetch(req);
        if (res.ok && !res.redirected) cache.put(req, res.clone());
        return res;
      } catch {
        if (shell) return clean(shell);
        throw new Error('offline');
      }
    }
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  })());
});

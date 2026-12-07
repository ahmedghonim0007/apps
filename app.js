/* تطبيقات غنيم — رسم الصفحات، الوضع الليلي والنهاري، وتحميل التطبيق */

const $ = (s, r = document) => r.querySelector(s);

const SUN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.2M12 19.2v2.2M4.2 12H2M22 12h-2.2M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/></svg>`;
const MOON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.2A8.6 8.6 0 1 1 9.8 3.5a6.9 6.9 0 0 0 10.7 10.7Z"/></svg>`;
const DL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/></svg>`;
const OPEN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>`;

/* ---------- الثيم ---------- */
function systemDark() {
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function effectiveTheme() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  return systemDark() ? "dark" : "light";
}

function paintThemeButton() {
  const btn = $("#themeBtn");
  if (!btn) return;
  const dark = effectiveTheme() === "dark";
  btn.innerHTML = dark ? SUN : MOON;
  btn.setAttribute("aria-label", dark ? "الوضع النهاري" : "الوضع الليلي");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0a0e13" : "#f5f6f8");
}

function initTheme() {
  const forced = new URLSearchParams(location.search).get("theme");
  if (forced === "dark" || forced === "light") {
    document.documentElement.setAttribute("data-theme", forced);
  } else {
    let saved = null;
    try { saved = localStorage.getItem("theme"); } catch (e) {}
    if (saved === "dark" || saved === "light") document.documentElement.setAttribute("data-theme", saved);
  }
  paintThemeButton();

  const btn = $("#themeBtn");
  if (btn) {
    btn.addEventListener("click", () => {
      const next = effectiveTheme() === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("theme", next); } catch (e) {}
      paintThemeButton();
    });
  }

  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => { if (!document.documentElement.getAttribute("data-theme")) paintThemeButton(); };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
}

/* ---------- بيانات ---------- */
function bySlug(slug) {
  return APPS.find((a) => a.slug === slug);
}

function appUrl(app) {
  return `app.html?a=${encodeURIComponent(app.slug)}`;
}

function paintBrand() {
  const n = $("#storeName");
  const t = $("#storeTag");
  if (n) n.textContent = STORE.name;
  if (t) t.textContent = STORE.tagline;
}

/* ---------- الصفحة الرئيسية ---------- */
function renderHome() {
  document.title = STORE.name;
  paintBrand();

  $("#count").textContent = `${APPS.length} ${APPS.length === 1 ? "تطبيق" : "تطبيقات"}`;
  $("#grid").innerHTML = APPS.map(
    (a) => `
    <a class="tile" href="${appUrl(a)}">
      <span class="shell"><img src="${a.icon}" alt="${a.name}"></span>
      <span>${a.name}</span>
    </a>`
  ).join("");

  $("#foot").textContent = `© ${new Date().getFullYear()} ${STORE.name}`;
  document.body.classList.add("fade-in");
}

/* ---------- التحميل ---------- */
function mb(n) {
  return (n / (1024 * 1024)).toFixed(n > 10 * 1024 * 1024 ? 0 : 1) + " ميجا";
}

function nativeDownload(app) {
  const a = document.createElement("a");
  a.href = app.apk;
  a.rel = "nofollow noopener";
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function streamDownload(app, onProgress) {
  const res = await fetch(app.apk, { mode: "cors", credentials: "omit" });
  if (!res.ok || !res.body) throw new Error("no-stream");
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(got, total);
  }
  const blob = new Blob(chunks, { type: "application/vnd.android.package-archive" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = app.fileName || `${app.slug}.apk`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  onProgress(got, total || got);
}

/* ---------- صفحة التطبيق ---------- */
function renderApp() {
  const slug = new URLSearchParams(location.search).get("a") || APPS[0].slug;
  const app = bySlug(slug);
  paintBrand();

  if (!app) {
    $("#app").innerHTML = `<div class="empty">التطبيق مش موجود. <a href="index.html" style="color:var(--accent)">ارجع للمتجر</a></div>`;
    return;
  }
  document.title = `${app.name} — ${STORE.name}`;

  let hadDownload = false;
  try { hadDownload = !!localStorage.getItem("dl:" + app.slug); } catch (e) {}
  const label = hadDownload ? "تحديث" : "تثبيت";
  const hint = hadDownload
    ? "نزّلت التطبيق من هنا قبل كده، والزرار بيجيب أحدث نسخة"
    : "التحميل بيبدأ على طول";

  const gallery = app.screenshots && app.screenshots.length
    ? `<div class="gallery" id="gallery">
         <div class="gallery-head"><h3>صور من التطبيق</h3><span class="gallery-hint">اسحب</span></div>
         <div class="shots">${app.screenshots
           .map(
             (s) => `<figure class="shot">
             <figcaption>${s.caption || ""}</figcaption>
             <div class="device"><img src="${s.src}" alt="${s.alt || app.name}" loading="lazy"></div>
           </figure>`
           )
           .join("")}</div>
       </div>`
    : "";

  const whatsNew = app.whatsNew && app.whatsNew.length
    ? `<div class="card block">
         <h3>الجديد في هذا الإصدار</h3>
         <ul class="changelog">${app.whatsNew.map((w) => `<li>${w}</li>`).join("")}</ul>
       </div>`
    : "";

  $("#app").innerHTML = `
    <div class="app-top">
      <img src="${app.icon}" alt="${app.name}">
      <div>
        <h1>${app.name}</h1>
        <p class="sub">${app.tagline}</p>
        <span class="tag">${app.category}</span>
      </div>
    </div>

    <div class="card install">
      <div class="stats">
        <div><b>${app.version}</b><span>الإصدار</span></div>
        <div><b>مجاني</b><span>السعر</span></div>
        <div><b>أندرويد</b><span>النظام</span></div>
      </div>

      <button class="btn" id="installBtn" type="button">${DL}<span id="btnLabel">${label}</span></button>

      <div class="prog" id="prog" hidden>
        <div class="prog-bar"><i id="progFill"></i></div>
        <div class="prog-meta"><span id="progPct">0%</span><span id="progBytes"></span></div>
      </div>

      <p class="hint" id="btnHint">${app.minAndroid} · ${hint}</p>
      <p class="fine">الصفحة مش بتعرف إذا كان التطبيق متثبت على تليفونك ولا لأ.</p>
      <button class="link-btn" id="uninstallBtn" type="button">إلغاء التثبيت</button>
      <p class="fine" id="uninstallNote" hidden></p>
    </div>

    ${gallery}

    ${whatsNew}

    <div class="card block">
      <h3>عن التطبيق</h3>
      <p>${app.description}</p>
    </div>

    <div class="card block">
      <h3>المميزات</h3>
      <ul>${app.features.map((f) => `<li>${f}</li>`).join("")}</ul>
    </div>

    <div class="card block">
      <h3>طريقة التثبيت</h3>
      <ol class="steps">
        <li>اضغط زر <b>${label}</b> فوق، والملف هينزل في مجلد التنزيلات.</li>
        <li>لو التليفون قال إن التثبيت محظور: اضغط <b>إعدادات</b> ← <b>السماح من هذا المصدر</b>، وارجع تاني.</li>
        <li>اضغط <b>تثبيت</b> تاني، وبعد ما يخلص هتلاقي التطبيق على الشاشة الرئيسية.</li>
      </ol>
    </div>

    <div class="card block">
      <h3>معلومات</h3>
      <dl class="meta-list">
        <div><dt>النوع</dt><dd>${app.category}</dd></div>
        <div><dt>آخر تحديث</dt><dd>${app.updated}</dd></div>
        <div><dt>النظام</dt><dd>${app.minAndroid}</dd></div>
        <div><dt>المقاس</dt><dd>أندرويد 64-bit</dd></div>
      </dl>
    </div>`;

  $("#foot").textContent = `© ${new Date().getFullYear()} ${STORE.name}`;
  document.body.classList.add("fade-in");

  wireInstall(app);
}

/* ---------- زر التثبيت ---------- */
function wireInstall(app) {
  const btn = $("#installBtn");
  const labelEl = $("#btnLabel");
  const hintEl = $("#btnHint");
  const prog = $("#prog");
  const fill = $("#progFill");
  const pct = $("#progPct");
  const bytes = $("#progBytes");
  if (!btn) return;

  let state = "idle";

  function setOpen() {
    state = "open";
    btn.innerHTML = `${OPEN}<span id="btnLabel">فتح</span>`;
    btn.classList.add("btn-open");
    if (hintEl) hintEl.textContent = "لو التطبيق لسه مش متثبت، كمّل التثبيت من ملف التحميل الأول";
  }

  function markDownloaded() {
    try { localStorage.setItem("dl:" + app.slug, String(Date.now())); } catch (e) {}
  }

  btn.addEventListener("click", async () => {    if (state === "open") {
      openApp(app);
      return;
    }
    if (state === "downloading") return;
    state = "downloading";
    btn.disabled = true;
    labelEl.textContent = "بيتحمّل…";
    if (prog) prog.hidden = false;

    try {
      await streamDownload(app, (got, total) => {
        if (fill && total) fill.style.width = Math.min(100, (got / total) * 100) + "%";
        if (pct && total) pct.textContent = Math.round((got / total) * 100) + "%";
        if (bytes) bytes.textContent = total ? `${mb(got)} من ${mb(total)}` : mb(got);
      });
      markDownloaded();
      btn.disabled = false;
      setOpen();
    } catch (e) {
      // السيرفر مش بيسمح بقراءة الملف من الصفحة (CORS)، فبنستخدم تحميل المتصفح
      if (prog) prog.hidden = true;
      nativeDownload(app);
      markDownloaded();
      btn.disabled = false;
      setOpen();
      if (hintEl) hintEl.textContent = "التحميل بدأ في مدير التنزيلات. لما يخلص، اضغط فتح.";
    }
  });
  const uninstall = $("#uninstallBtn");
  if (uninstall) {
    uninstall.addEventListener("click", () => openAppSettings(app));
  }
}

/* ---------- إنتنتات أندرويد ---------- */
function fireIntent(url, onFail) {
  const before = document.visibilityState;
  let left = false;
  const onChange = () => { if (document.visibilityState === "hidden") left = true; };
  document.addEventListener("visibilitychange", onChange);

  const frame = document.createElement("iframe");
  frame.style.display = "none";
  frame.src = url;
  document.body.appendChild(frame);

  setTimeout(() => {
    frame.remove();
    document.removeEventListener("visibilitychange", onChange);
    if (!left && document.visibilityState === before) onFail();
  }, 1400);
}

function openApp(app) {
  const pkg = app.packageId;
  if (!pkg) return;
  fireIntent(`intent:#Intent;package=${pkg};end`, () => {
    const hint = $("#btnHint");
    if (hint) hint.textContent = "مفتحش التطبيق. لو لسه مش متثبت، كمّل التثبيت من ملف التحميل الأول وبعدين اضغط فتح.";
  });
}

function openAppSettings(app) {
  const pkg = app.packageId;
  const note = $("#uninstallNote");
  if (!pkg) return;
  if (note) {
    note.hidden = false;
    note.textContent = "هيفتح صفحة إعدادات التطبيق في التليفون، ومن هناك اضغط إلغاء التثبيت.";
  }
  fireIntent(`intent:#Intent;action=android.settings.APPLICATION_DETAILS_SETTINGS;data=package:${pkg};end`, () => {
    if (note) {
      note.textContent = "مقدرناش نفتح الإعدادات من هنا. افتح إعدادات التليفون ← التطبيقات ← غرف التلاوة ← إلغاء التثبيت.";
    }
  });
}

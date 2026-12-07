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
  const v = n / (1024 * 1024);
  return (v >= 10 ? Math.round(v) : v.toFixed(1)) + " ميجا";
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

/* الحجم والإصدار من الإصدار المنشور نفسه، مش أرقام مكتوبة في الصفحة */
const RELEASE_API = "https://api.github.com/repos/ahmedghonim0007/quran-rooms-app/releases/latest";

function loadReleaseInfo(app) {
  return fetch(RELEASE_API, { cache: "no-store", headers: { Accept: "application/vnd.github+json" } })
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => {
      if (!rel) return null;
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const asset =
        assets.find((a) => a.name === (app.assetName || "quran-rooms-arm64.apk")) || assets[0];
      releaseBytes = asset && asset.size ? asset.size : 0;
      return { bytes: releaseBytes };
    })
    .catch(() => null);
}

function paintRelease(app) {
  loadReleaseInfo(app).then((info) => {
    if (!info) return;
    const v = document.getElementById("vVersion");
    const sz = document.getElementById("vSize");
    const metaSize = document.getElementById("metaSize");
    const sizeLine = document.getElementById("sizeLine");
    if (info.bytes) {
      if (sz) sz.textContent = mb(info.bytes);
      if (metaSize) metaSize.textContent = mb(info.bytes);
      if (sizeLine) {
        sizeLine.hidden = false;
        sizeLine.textContent = "حجم الملف " + mb(info.bytes) + " — ده اللي هينزل على تليفونك.";
      }
    }
  });
}

/* ---------- صفحة التطبيق ---------- */
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

const STAR_PATH = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.1l2.65 5.37 5.93.86-4.29 4.18 1.01 5.9L12 16.6l-5.3 2.81 1.01-5.9-4.29-4.18 5.93-.86z"/></svg>`;

function starsMask(value) {
  const pct = Math.max(0, Math.min(100, (Number(value) / 5) * 100));
  return `<div class="stars" role="img" aria-label="متوسط ${value} من 5"><div class="stars-base">${STAR_PATH.repeat(5)}</div><div class="stars-fill" style="width:${pct}%">${STAR_PATH.repeat(5)}</div></div>`;
}

function starsRow(value) {
  const n = Math.round(Number(value) || 0);
  let out = "";
  for (let i = 1; i <= 5; i++) out += `<span class="st${i <= n ? " on" : ""}">${STAR_PATH}</span>`;
  return `<div class="stars stars-sm" role="img" aria-label="${n} من 5">${out}</div>`;
}

function renderApp() {
  const slug = new URLSearchParams(location.search).get("a") || APPS[0].slug;
  const app = bySlug(slug);
  paintBrand();

  if (!app) {
    $("#app").innerHTML = `<div class="empty">التطبيق مش موجود. <a href="index.html" style="color:var(--accent)">ارجع للمتجر</a></div>`;
    return;
  }
  document.title = `${app.name} — ${STORE.name}`;

  // الحالة بتيجي من الجهاز بس: مفيش localStorage ومفيش ذاكرة زيارة قديمة
  const label = "تثبيت";
  const hint = "التحميل بيبدأ على طول";

  const gallery = app.screenshots && app.screenshots.length
    ? `<div class="gallery" id="gallery">
         <div class="gallery-head"><h3>صور من التطبيق</h3><span class="gallery-hint">اسحب</span></div>
         <div class="shots">${app.screenshots
           .map((s) =>
             s.poster
               ? `<figure class="shot poster"><img src="${s.src}" alt="${s.alt || app.name}" loading="lazy"></figure>`
               : `<figure class="shot">
             <figcaption>${s.caption || ""}</figcaption>
             <div class="device"><img src="${s.src}" alt="${s.alt || app.name}" loading="lazy"></div>
           </figure>`
           )
           .join("")}</div>
       </div>`
    : "";

  const updateNotes = app.updateNotes && app.updateNotes.length
    ? `<div class="card block">
         <h3>الجديد في هذا التحديث</h3>
         <ul class="changelog">${app.updateNotes.map((w) => `<li>${w}</li>`).join("")}</ul>
       </div>`
    : "";

  const whatsNew = app.whatsNew && app.whatsNew.length
    ? `<div class="card block">
         <h3>الجديد في هذا الإصدار</h3>
         <ul class="changelog">${app.whatsNew.map((w) => `<li>${w}</li>`).join("")}</ul>
       </div>`
    : "";

  // نسخة الايفون: بتتثبت من الموقع نفسه، من غير متجر
  const iosUrl = String(app.webApp || "").trim();
  const iosAction = iosUrl
    ? `<a class="btn" id="iosBtn" href="${esc(iosUrl)}" target="_blank" rel="noopener">${OPEN}<span>افتح نسخة الايفون</span></a>`
    : `<button class="btn" id="iosBtn" type="button" disabled>${OPEN}<span>نسخة الايفون قريبًا</span></button>`;

  $("#app").innerHTML = `
    <div class="app-top">
      <img src="${app.icon}" alt="${app.name}">
      <div>
        <h1>${app.name}</h1>
        <p class="sub">${app.tagline}</p>
        <span class="tag">${app.category}</span>
      </div>
    </div>

    <div class="plat" role="tablist" aria-label="نظام التليفون">
      <button class="plat-tab" type="button" role="tab" data-plat="android" aria-selected="true">أندرويد</button>
      <button class="plat-tab" type="button" role="tab" data-plat="ios" aria-selected="false">ايفون</button>
    </div>

    <div class="card install plat-panel" data-panel="android">
      <div class="stats stats-4">
        <div><b id="vVersion">${app.version}</b><span>الإصدار</span></div>
        <div><b id="vSize">—</b><span>الحجم</span></div>
        <div><b>مجاني</b><span>السعر</span></div>
        <div><b>أندرويد</b><span>النظام</span></div>
      </div>

      <button class="btn" id="installBtn" type="button">${DL}<span id="btnLabel">${label}</span></button>

      <p class="hint" id="btnHint">${app.minAndroid} · ${hint}</p>
      <p class="hint size-line" id="sizeLine" hidden></p>
      <p class="fine" id="stateNote">الصفحة مش بتعرف إذا كان التطبيق متثبت على تليفونك ولا لأ.</p>
      <p class="open-line"><a class="link-btn" id="openLink" href="open?a=${encodeURIComponent(app.slug)}" target="_blank" rel="noopener">افتح التطبيق</a></p>

      <div class="uninstall">
        <h4>إلغاء التثبيت</h4>
        <ol class="steps small">
          <li>افتح إعدادات التليفون، وبعدين <b>التطبيقات</b> (أو «إدارة التطبيقات»).</li>
          <li>دوّر على <b>${app.name}</b> في القائمة واضغط عليها.</li>
          <li>اضغط <b>إلغاء التثبيت</b> وأكّد.</li>
        </ol>
        <button class="link-btn" id="uninstallBtn" type="button">جرّب فتح إعدادات التطبيق</button>
        <p class="fine" id="uninstallNote" hidden></p>
      </div>
    </div>

    <div class="card install plat-panel" data-panel="ios" hidden>
      <div class="stats stats-3">
        <div><b>${app.version}</b><span>الإصدار</span></div>
        <div><b>مجاني</b><span>السعر</span></div>
        <div><b>ايفون</b><span>النظام</span></div>
      </div>

      ${iosAction}

      <p class="hint" id="iosHint">نسخة ويب بتتثبت على الشاشة الرئيسية، من غير App Store.</p>
      <p class="fine">مفيش لينك في App Store، ومفيش تقييم من المتجر — التقييمات تحت على الموقع نفسه.</p>

      <div class="uninstall">
        <h4>إزاي تثبتها على الايفون</h4>
        <ol class="steps small">
          <li>افتح اللينك فوق في <b>Safari</b> — لازم Safari، المتصفحات التانية مش بتنفع.</li>
          <li>اضغط زرار <b>مشاركة</b> تحت في الشاشة (المربع اللي فوقه سهم).</li>
          <li>اختار <b>إضافة إلى الشاشة الرئيسية</b>، وبعدين <b>إضافة</b>.</li>
          <li>هتلاقي أيقونة التطبيق على الشاشة الرئيسية، وبتفتح زي أي تطبيق.</li>
        </ol>
      </div>
    </div>

    ${updateNotes}

    ${gallery}

    ${whatsNew}

    <div class="card block">
      <h3>عن التطبيق</h3>
      <p>${app.description}</p>
    </div>

    ${ratingsBlock()}

    <div class="card block">
      <h3>المميزات</h3>
      <ul>${app.features.map((f) => `<li>${f}</li>`).join("")}</ul>
    </div>

    <div class="card block">
      <h3>طريقة التثبيت على أندرويد</h3>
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
        <div><dt>أندرويد</dt><dd>${app.minAndroid}</dd></div>
        <div><dt>ايفون</dt><dd>نسخة ويب من الموقع</dd></div>
        <div><dt>المقاس</dt><dd id="metaSize">أندرويد 64-bit</dd></div>
      </dl>
    </div>`;

  $("#foot").textContent = `© ${new Date().getFullYear()} ${STORE.name}`;
  document.body.classList.add("fade-in");

  wirePlatform();
  wireInstall(app);
  paintRelease(app);
  wireRatings(app);
}

/* ---------- اختيار النظام ---------- */
function wirePlatform() {
  const tabs = document.querySelectorAll(".plat-tab");
  if (!tabs.length) return;

  const show = (plat) => {
    tabs.forEach((t) => {
      const on = t.dataset.plat === plat;
      t.classList.toggle("is-on", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll(".plat-panel").forEach((p) => {
      p.hidden = p.dataset.panel !== plat;
    });
  };

  const forcedPlat = new URLSearchParams(location.search).get("plat");
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  show(forcedPlat === "ios" || forcedPlat === "android" ? forcedPlat : isIOS ? "ios" : "android");

  tabs.forEach((t) => t.addEventListener("click", () => show(t.dataset.plat)));
}

/* ---------- التقييمات والمراجعات (Supabase) ---------- */
const SB = {
  url: "https://fmhrhsyducxojdzxgpox.supabase.co",
  key: "sb_publishable_UDbALHfMyWomebjMgFnS-g_9GF-G9ry"
};

function ratingsBlock() {
  return `<div class="card block ratings" id="ratings">
      <h3>تقييمات وتجارب المستخدمين</h3>
      <p class="fine">تقييمات من زوار الموقع لكل الناس — مش تقييم من متجر تطبيقات.</p>
      <div class="rate-sum" id="rateSum"><span class="skel"></span></div>
      <div class="reviews" id="reviewList"></div>
      <form class="rate-form" id="rateForm" novalidate>
        <h4>قيّم التطبيق</h4>
        <div class="stars-input" id="starPick" role="radiogroup" aria-label="عدد النجوم"></div>
        <input class="field" id="rateAuthor" type="text" maxlength="40" placeholder="اسمك (اختياري)" autocomplete="name">
        <textarea class="field" id="rateBody" maxlength="2000" rows="3" placeholder="اكتب تجربتك (اختياري)"></textarea>
        <button class="btn" id="rateBtn" type="submit">أرسل التقييم</button>
        <p class="fine" id="rateMsg" hidden></p>
      </form>
    </div>`;
}

function sbHeaders(extra) {
  return Object.assign({ apikey: SB.key, Accept: "application/json" }, extra || {});
}

function loadRatings(appId) {
  const sumUrl = SB.url + "/rest/v1/app_rating_summary?app_id=eq." + encodeURIComponent(appId);
  const listUrl =
    SB.url + "/rest/v1/app_ratings?app_id=eq." +
    encodeURIComponent(appId) +
    "&select=stars,body,author,created_at&order=created_at.desc&limit=60";

  return Promise.all([
    fetch(sumUrl, { headers: sbHeaders(), cache: "no-store" }).then((r) => {
      if (!r.ok) throw new Error("sum " + r.status);
      return r.json();
    }),
    fetch(listUrl, { headers: sbHeaders(), cache: "no-store" }).then((r) => {
      if (!r.ok) throw new Error("list " + r.status);
      return r.json();
    })
  ]).then(([sum, list]) => {
    const row = Array.isArray(sum) ? sum[0] : sum;
    return {
      avg: row && row.avg_stars != null ? Number(row.avg_stars) : null,
      count: row && row.ratings != null ? Number(row.ratings) : 0,
      list: Array.isArray(list) ? list : []
    };
  });
}

function fmtDate(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  try {
    return d.toLocaleDateString("ar-EG", { day: "numeric", month: "long", year: "numeric" });
  } catch (e) {
    return d.toISOString().slice(0, 10);
  }
}

function paintRatings(data) {
  const sum = document.getElementById("rateSum");
  const list = document.getElementById("reviewList");
  if (!sum || !list) return;

  if (!data) {
    sum.innerHTML = `<p class="rate-un">التقييمات مش متاحة دلوقتي. جرّب تحدّث الصفحة بعد شوية.</p>`;
    list.innerHTML = "";
    return;
  }

  if (!data.count) {
    sum.innerHTML = `<div class="sum-empty">
        <b>—</b>
        <span>لسه مفيش تقييمات</span>
      </div>
      <p class="fine">كن أول واحد يقيّم التطبيق.</p>`;
  } else {
    const avg = data.avg == null ? 0 : data.avg;
    sum.innerHTML = `<div class="sum-row">
        <b class="sum-avg">${avg.toFixed(1)}</b>
        <div class="sum-side">
          ${starsMask(avg)}
          <span class="sum-count">${data.count} تقييم</span>
        </div>
      </div>`;
  }

  list.innerHTML = data.list.length
    ? data.list
        .map(
          (r) => `<article class="review">
            <header>
              <span class="rev-name">${esc(r.author) || "زائر"}</span>
              <span class="rev-date">${esc(fmtDate(r.created_at))}</span>
            </header>
            ${starsRow(r.stars)}
            ${r.body ? `<p>${esc(r.body)}</p>` : ""}
          </article>`
        )
        .join("")
    : "";
}

function wireRatings(app) {
  const appId = app.ratingId || app.slug;
  const form = document.getElementById("rateForm");
  const pick = document.getElementById("starPick");
  const msg = document.getElementById("rateMsg");
  if (!form || !pick) return;

  let picked = 0;
  pick.innerHTML = [1, 2, 3, 4, 5]
    .map(
      (i) =>
        `<button class="st-btn" type="button" data-v="${i}" role="radio" aria-checked="false" aria-label="${i} من 5">${STAR_PATH}</button>`
    )
    .join("");

  const paintPick = () => {
    pick.querySelectorAll(".st-btn").forEach((b) => {
      const on = Number(b.dataset.v) <= picked;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", Number(b.dataset.v) === picked ? "true" : "false");
    });
  };
  pick.addEventListener("click", (e) => {
    const b = e.target.closest(".st-btn");
    if (!b) return;
    picked = Number(b.dataset.v);
    paintPick();
  });

  const refresh = () => {
    loadRatings(appId)
      .then((d) => paintRatings(d))
      .catch(() => paintRatings(null));
  };

  refresh();

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = document.getElementById("rateBtn");
    const authorEl = document.getElementById("rateAuthor");
    const bodyEl = document.getElementById("rateBody");
    if (msg) msg.hidden = true;

    if (!picked) {
      if (msg) {
        msg.hidden = false;
        msg.textContent = "اختار عدد النجوم الأول.";
      }
      return;
    }

    const payload = { app_id: appId, stars: picked };
    const author = (authorEl && authorEl.value.trim()) || "";
    const body = (bodyEl && bodyEl.value.trim()) || "";
    if (author) payload.author = author.slice(0, 40);
    if (body) payload.body = body.slice(0, 2000);

    if (btn) { btn.disabled = true; btn.dataset.t = btn.textContent; btn.textContent = "بيتبعت…"; }

    fetch(SB.url + "/rest/v1/app_ratings", {
      method: "POST",
      headers: sbHeaders({ "Content-Type": "application/json", Prefer: "return=minimal" }),
      body: JSON.stringify(payload)
    })
      .then((r) => {
        if (!r.ok) throw new Error("post " + r.status);
        picked = 0;
        paintPick();
        if (authorEl) authorEl.value = "";
        if (bodyEl) bodyEl.value = "";
        if (msg) {
          msg.hidden = false;
          msg.textContent = "شكرًا! تقييمك ظهر على الصفحة.";
        }
        refresh();
      })
      .catch(() => {
        if (msg) {
          msg.hidden = false;
          msg.textContent = "مقدرناش نرسل التقييم. جرّب تاني بعد شوية.";
        }
      })
      .then(() => {
        if (btn) { btn.disabled = false; btn.textContent = btn.dataset.t || "أرسل التقييم"; }
      });
  });
}

/* ---------- زر التثبيت ---------- */
// في الذاكرة بس: أي إعادة تحميل بتنسّى، فمفيش «تحديث» من زيارة قديمة
let installedThisSession = false;
let openedAt = 0;
let releaseBytes = 0;
function wireInstall(app) {
  const btn = $("#installBtn");
  const hintEl = $("#btnHint");
  if (!btn) return;

  let busy = false;

  btn.addEventListener("click", () => {
    if (busy) return;
    busy = true;
    // تحميل واحد بس: المتصفح هو اللي بينزّل الملف، فالشريط اللي بيتحرك هو شريطه
    nativeDownload(app);
    setTimeout(() => { busy = false; }, 1500);
    if (hintEl) hintEl.textContent = "التحميل بدأ في مدير التنزيلات. لما يخلص، ثبّته وبعدين اضغط «افتح التطبيق».";
  });

  const uninstall = $("#uninstallBtn");
  if (uninstall) uninstall.addEventListener("click", () => openAppSettings(app));

  // لو ضغط «افتح التطبيق» والتطبيق فتح فعلًا، الصفحة بتختفي: ده دليل من الجهاز
  const openLink = $("#openLink");
  if (openLink) openLink.addEventListener("click", () => { openedAt = Date.now(); });

  paintInstallState(app);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (openedAt && Date.now() - openedAt < 15000) installedThisSession = true;
    } else {
      paintInstallState(app);
    }
  });
}

/* حالة التثبيت من الجهاز نفسه، ولو الجهاز مش عارف نفضل على «تثبيت» */
function paintInstallState(app) {
  const label = $("#btnLabel");
  const hintEl = $("#btnHint");
  if (!label || !app.packageId) return;

  const show = (installed) => {
    const el = $("#btnLabel");
    if (!el) return;
    if (installed) {
      el.innerHTML =
        "تحديث" + (releaseBytes ? `<span class="btn-size">${mb(releaseBytes)}</span>` : "");
      if (hintEl) hintEl.textContent = "التطبيق متثبت على الجهاز ده، والزرار بيجيب أحدث نسخة.";
    } else {
      el.textContent = "تثبيت";
    }
  };

  if (installedThisSession) {
    show(true);
    return;
  }

  if (!navigator.getInstalledRelatedApps) {
    show(false);
    return;
  }
  try {
    navigator.getInstalledRelatedApps()
      .then((list) => {
        const pkg = String(app.packageId).toLowerCase();
        const installed = (list || []).some((x) => String(x.id || "").toLowerCase() === pkg);
        show(installed);
      })
      .catch(() => show(false));
  } catch (e) {
    show(false);
  }
}

/* ---------- فتح التطبيق ---------- */
function openApp(app) {
  // الرابط ده هو اللي أندرويد بيسلّمه للتطبيق لو متثبت (App Link)،
  // ولو مش متثبت بيفتح صفحة التطبيق عادي.
  if (document.body.classList.contains("open-page")) {
    location.href = location.href.split("#")[0];
  } else {
    location.href = "open?a=" + encodeURIComponent(app.slug);
  }
}

function watchLeave() {
  let left = false;
  const onChange = () => { if (document.visibilityState === "hidden") left = true; };
  document.addEventListener("visibilitychange", onChange);
  return () => left;
}

/* ---------- إلغاء التثبيت ---------- */
function openAppSettings(app) {
  const pkg = app.packageId;
  const note = $("#uninstallNote");
  if (!pkg) return;
  const fallback = location.href.split("#")[0];
  const url =
    "intent://#Intent;action=android.settings.APPLICATION_DETAILS_SETTINGS;data=package:" + pkg +
    ";S.browser_fallback_url=" + encodeURIComponent(fallback) + ";end";
  const left = watchLeave();
  location.href = url;
  setTimeout(() => {
    if (!left() && note) {
      note.hidden = false;
      note.textContent = "المتصفح مقدرش يفتح إعدادات التطبيق. اتبع الخطوات اللي فوق، وهي نفس الحاجة.";
    }
  }, 1600);
}

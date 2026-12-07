/* رسم صفحات المتجر من apps-data.js */

const $ = (s, r = document) => r.querySelector(s);

function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/></svg>`;
}

function bySlug(slug) {
  return APPS.find((a) => a.slug === slug);
}

function appUrl(app) {
  return `app.html?a=${encodeURIComponent(app.slug)}`;
}

function renderHeader(root) {
  root.innerHTML = `
    <a class="top" href="index.html">
      <img class="mark" src="${APPS[0].icon}" alt="">
      <div>
        <h1>${STORE.name}</h1>
        <p>${STORE.tagline}</p>
      </div>
    </a>`;
}

/* ---------------- الصفحة الرئيسية ---------------- */
function renderHome() {
  renderHeader($("#header"));

  const featured = APPS[0];
  $("#featured").innerHTML = `
    <a class="featured" href="${appUrl(featured)}">
      <div class="featured-head">
        <img src="${featured.icon}" alt="${featured.name}">
        <div>
          <span class="badge-new">جديد</span>
          <h2>${featured.name}</h2>
          <p class="sub">${featured.tagline}</p>
        </div>
      </div>
      <div class="meta-row">
        <span class="chip">${featured.category}</span>
        <span class="chip">الإصدار ${featured.version}</span>
        <span class="chip">${featured.size}</span>
        <span class="chip">مجاني</span>
      </div>
      <div class="btn">${icon()}<span>تثبيت</span></div>
    </a>`;

  $("#count").textContent = `${APPS.length} ${APPS.length === 1 ? "تطبيق" : "تطبيقات"}`;
  $("#grid").innerHTML = APPS.map(
    (a) => `
    <a class="card" href="${appUrl(a)}">
      <img src="${a.icon}" alt="">
      <div class="info">
        <h4>${a.name}</h4>
        <p>${a.tagline}</p>
      </div>
      <span class="go">تثبيت</span>
    </a>`
  ).join("");

  $("#foot").textContent = `© ${new Date().getFullYear()} ${STORE.name}`;
}

/* ---------------- صفحة التطبيق ---------------- */
function renderApp() {
  const slug = new URLSearchParams(location.search).get("a") || APPS[0].slug;
  const app = bySlug(slug);

  if (!app) {
    $("#app").innerHTML = `<div class="empty">التطبيق مش موجود. <a href="index.html" style="color:var(--gold)">ارجع للمتجر</a></div>`;
    return;
  }
  document.title = `${app.name} — ${STORE.name}`;

  const shots = app.screenshots && app.screenshots.length
    ? `<div class="shots">${app.screenshots
        .map((s) => `<img src="${s.src}" alt="${s.alt || app.name}" loading="lazy">`)
        .join("")}</div>`
    : "";

  $("#app").innerHTML = `
    <a class="back" href="index.html">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
      المتجر
    </a>

    <div class="app-hero">
      <img src="${app.icon}" alt="${app.name}">
      <div>
        <h1>${app.name}</h1>
        <p class="sub">${app.tagline}</p>
      </div>
    </div>

    <div class="install-block">
      <div class="stats">
        <div><b>${app.version}</b><span>الإصدار</span></div>
        <div><b>${app.size}</b><span>الحجم</span></div>
        <div><b>مجاني</b><span>السعر</span></div>
      </div>
      <a class="btn" href="${app.apk}" rel="nofollow noopener" download>${icon()}<span>تثبيت</span></a>
      <p class="hint">${app.minAndroid} · ملف APK بينزّل على طول</p>
    </div>

    ${shots}

    <div class="block">
      <h3>عن التطبيق</h3>
      <p>${app.description}</p>
    </div>

    <div class="block">
      <h3>المميزات</h3>
      <ul>${app.features.map((f) => `<li>${f}</li>`).join("")}</ul>
    </div>

    <div class="block">
      <h3>طريقة التثبيت</h3>
      <ol class="steps">
        <li>اضغط زر <b>تثبيت</b> فوق، والملف هينزل في مجلد التنزيلات.</li>
        <li>لو التليفون قال إن التثبيت محظور: اضغط <b>إعدادات</b> ← <b>السماح من هذا المصدر</b>، وارجع تاني.</li>
        <li>اضغط <b>تثبيت</b> تاني، وبعد ما يخلص هتلاقي التطبيق على الشاشة الرئيسية.</li>
      </ol>
    </div>

    <div class="block">
      <h3>معلومات</h3>
      <ul>
        <li>النوع: ${app.category}</li>
        <li>آخر تحديث: ${app.updated}</li>
        <li>التطبيق بيشتغل على أندرويد 64-bit</li>
      </ul>
    </div>`;

  $("#foot").textContent = `© ${new Date().getFullYear()} ${STORE.name}`;
}

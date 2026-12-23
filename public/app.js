const app = document.querySelector("#app");
const currentMonth = new Date().toISOString().slice(0, 7);
let selectedPeriod = currentMonth;
let dashboard = null;

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed.");
  return result;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function brand() {
  return '<div class="brand"><span class="brand-mark">K</span><span>KPIcheck</span></div>';
}

function notice(text = "", error = false) {
  return `<p class="notice${error ? " error" : ""}" role="status">${escapeHtml(text)}</p>`;
}

function renderAuth(setupRequired) {
  app.innerHTML = `
    <section class="auth-card">
      ${brand()}
      <p class="eyebrow">${setupRequired ? "One-time setup" : "Staff performance portal"}</p>
      <h1>${setupRequired ? "Create your admin account" : "Welcome back"}</h1>
      <p class="lead">${setupRequired
        ? "Set up your administrator login to configure KPIs and add staff accounts."
        : "Sign in to enter your results or review your team's progress."}</p>
      <form class="auth-form" id="auth-form">
        <label class="field">Username<input name="username" autocomplete="username" required maxlength="40"></label>
        <label class="field">Password<input name="password" type="password" autocomplete="${setupRequired ? "new-password" : "current-password"}" minlength="${setupRequired ? "12" : "1"}" required></label>
        <button class="primary-button" type="submit">${setupRequired ? "Create admin account" : "Sign in"}</button>
        ${notice()}
      </form>
      ${setupRequired ? '<p class="setup-note">Use a unique password with at least 12 characters. Staff accounts can be added after you sign in.</p>' : ""}
    </section>`;

  document.querySelector("#auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      await api(setupRequired ? "/api/setup" : "/api/login", {
        method: "POST",
        body: JSON.stringify(values),
      });
      await boot();
    } catch (error) {
      form.querySelector(".notice").textContent = error.message;
      form.querySelector(".notice").classList.add("error");
      button.disabled = false;
    }
  });
}

function header() {
  const user = dashboard.user;
  return `
    <header class="topbar">
      ${brand()}
      <div class="topbar-right">
        <div class="user-chip"><span class="avatar">${escapeHtml(user.username.slice(0, 1).toUpperCase())}</span><span>${escapeHtml(user.username)} · ${user.role === "admin" ? "Admin" : "Staff"}</span></div>
        <button class="subtle-button" id="logout-button" type="button">Sign out</button>
      </div>
    </header>`;
}

function summaryCards(records) {
  const resultRows = records.flatMap((record) => record.results);
  const submitted = resultRows.filter((result) => result.actual !== null);
  const hits = submitted.filter((result) => result.hit).length;
  const total = resultRows.length;
  return `
    <section class="summary-grid" aria-label="KPI summary">
      <article class="summary-card"><div class="summary-label">Active KPIs <span class="summary-dot"></span></div><p class="summary-value">${dashboard.kpis.length}</p></article>
      <article class="summary-card"><div class="summary-label">Targets met <span class="summary-dot"></span></div><p class="summary-value">${hits}<span class="summary-fraction"> / ${submitted.length}</span></p></article>
      <article class="summary-card"><div class="summary-label">Results submitted <span class="summary-dot"></span></div><p class="summary-value">${submitted.length}<span class="summary-fraction"> / ${total}</span></p></article>
    </section>`;
}

function statusFor(result) {
  if (result.actual === null) return '<span class="status pending">Pending</span>';
  return result.hit
    ? '<span class="status hit">Target met</span>'
    : '<span class="status miss">Target not met</span>';
}

function staffResults(record) {
  const rows = record.results.map(({ kpi, actual }) => `
    <tr>
      <td><div class="metric-name"><strong>${escapeHtml(kpi.name)}</strong><small>${escapeHtml(kpi.description || "")}</small></div></td>
      <td>${escapeHtml(kpi.comparison === "gte" ? "At least" : "At most")} <strong>${escapeHtml(kpi.target)} ${escapeHtml(kpi.unit)}</strong></td>
      <td>${actual === null ? "—" : `<strong>${escapeHtml(actual)} ${escapeHtml(kpi.unit)}</strong>`}</td>
      <td>${statusFor(record.results.find((item) => item.kpi.id === kpi.id))}</td>
      <td>${actual === null ? "" : `<button class="subtle-button small-button" type="button" data-edit-kpi="${escapeHtml(kpi.id)}" data-actual="${escapeHtml(actual)}">Edit</button>`}</td>
    </tr>`).join("");
  return rows || '<tr><td colspan="5"><div class="empty">No active KPIs yet. Ask your admin to add targets.</div></td></tr>';
}

function staffView(record) {
  const kpis = record?.results || [];
  return `
    <section class="panel">
      <div class="panel-header"><div><h2>Your results</h2><p class="panel-caption">Submit your actual result for each KPI this month.</p></div></div>
      <div class="table-wrap"><table><thead><tr><th>KPI</th><th>Target</th><th>Your result</th><th>Status</th><th></th></tr></thead>
      <tbody>${staffResults(record || { results: [] })}</tbody></table></div>
    </section>
    <section class="panel">
      <div class="panel-header"><div><h2>Enter a result</h2><p class="panel-caption">You can update a result at any time during the reporting month.</p></div></div>
      ${kpis.length ? `<form class="admin-form" id="submission-form">
        <div class="form-grid">
          <label class="field">KPI<select name="kpiId" required>${kpis.map(({ kpi }) => `<option value="${escapeHtml(kpi.id)}">${escapeHtml(kpi.name)} — target ${escapeHtml(kpi.target)} ${escapeHtml(kpi.unit)}</option>`).join("")}</select></label>
          <label class="field">Your actual result<input name="actual" type="number" step="any" required placeholder="e.g. 42"></label>
        </div>
        ${notice()}
        <div><button class="primary-button" type="submit">Save result</button></div>
      </form>` : '<div class="empty">No active KPIs available yet.</div>'}
    </section>`;
}

function adminStaffTable(records) {
  const rows = records.flatMap((record) => record.results.map((result) => `
    <tr>
      <td><strong>${escapeHtml(record.staff.username)}</strong></td>
      <td><strong>${escapeHtml(result.kpi.name)}</strong></td>
      <td>${escapeHtml(result.kpi.target)} ${escapeHtml(result.kpi.unit)}</td>
      <td>${result.actual === null ? "—" : `${escapeHtml(result.actual)} ${escapeHtml(result.kpi.unit)}`}</td>
      <td>${statusFor(result)}</td>
    </tr>`)).join("");
  return rows || '<tr><td colspan="5"><div class="empty">Add staff accounts and KPI targets to start tracking results.</div></td></tr>';
}

function adminView() {
  const activeCount = dashboard.kpis.length;
  const staffCount = dashboard.records.length;
  const rows = dashboard.records.reduce((count, record) => count + record.results.length, 0);
  const submitted = dashboard.records.reduce((count, record) => count + record.results.filter((result) => result.actual !== null).length, 0);
  const hits = dashboard.records.reduce((count, record) => count + record.results.filter((result) => result.hit).length, 0);
  return `
    <section class="summary-grid" aria-label="Team summary">
      <article class="summary-card"><div class="summary-label">Staff members <span class="summary-dot"></span></div><p class="summary-value">${staffCount}</p></article>
      <article class="summary-card"><div class="summary-label">Targets met <span class="summary-dot"></span></div><p class="summary-value">${hits}<span class="summary-fraction"> / ${submitted}</span></p></article>
      <article class="summary-card"><div class="summary-label">Results submitted <span class="summary-dot"></span></div><p class="summary-value">${submitted}<span class="summary-fraction"> / ${rows}</span></p></article>
    </section>
    <section class="panel">
      <div class="panel-header"><div><h2>Team performance</h2><p class="panel-caption">Results and target status for each staff member.</p></div></div>
      <div class="table-wrap"><table><thead><tr><th>Staff</th><th>KPI</th><th>Target</th><th>Actual</th><th>Status</th></tr></thead><tbody>${adminStaffTable(dashboard.records)}</tbody></table></div>
    </section>
    <div class="admin-grid">
      <section class="panel">
        <div class="panel-header"><div><h2>${activeCount ? "Manage KPI targets" : "Set up KPI targets"}</h2><p class="panel-caption">Choose whether higher or lower results meet each target.</p></div></div>
        ${activeCount ? `<div class="table-wrap"><table><thead><tr><th>KPI</th><th>Target</th><th>Rule</th><th></th></tr></thead><tbody>${dashboard.kpis.map((kpi) => `
          <tr><td><strong>${escapeHtml(kpi.name)}</strong></td><td>${escapeHtml(kpi.target)} ${escapeHtml(kpi.unit)}</td><td>${kpi.comparison === "gte" ? "At least" : "At most"}</td><td><button class="subtle-button small-button" data-edit-target="${escapeHtml(kpi.id)}" type="button">Edit</button></td></tr>`).join("")}</tbody></table></div>` : ""}
        <form class="admin-form" id="kpi-form">
          <input type="hidden" name="kpiId">
          <div class="form-grid">
            <label class="field">KPI name<input name="name" required maxlength="80" placeholder="e.g. Customer calls"></label>
            <label class="field">Description<input name="description" maxlength="240" placeholder="Optional context"></label>
            <label class="field">Target value<input name="target" type="number" step="any" required placeholder="e.g. 100"></label>
            <label class="field">Unit<input name="unit" required maxlength="30" placeholder="e.g. calls"></label>
            <label class="field full">How is the target met?<select name="comparison"><option value="gte">Actual is at least the target (higher is better)</option><option value="lte">Actual is at most the target (lower is better)</option></select></label>
          </div>
          ${notice()}
          <div><button class="primary-button" type="submit">Add KPI target</button></div>
        </form>
      </section>
      <section class="panel">
        <div class="panel-header"><div><h2>Add staff account</h2><p class="panel-caption">Create a staff login and share the credentials securely.</p></div></div>
        <form class="admin-form" id="staff-form">
          <label class="field">Username<input name="username" required maxlength="40" autocomplete="off"></label>
          <label class="field">Temporary password<input name="password" type="password" required minlength="12" autocomplete="new-password"></label>
          ${notice()}
          <div><button class="primary-button" type="submit">Add staff member</button></div>
          <p class="setup-note">Use a unique password of at least 12 characters. Staff can sign in using the same address as the admin portal.</p>
        </form>
      </section>
    </div>`;
}

function renderDashboard() {
  const record = dashboard.records[0];
  const isAdmin = dashboard.user.role === "admin";
  app.innerHTML = `
    ${header()}
    <section class="heading-row">
      <div><p class="eyebrow">${isAdmin ? "Team overview" : "Personal overview"}</p><h1>${isAdmin ? "Performance dashboard" : `Hello, ${escapeHtml(dashboard.user.username)}`}</h1><p class="lead">Track your progress against this month's targets.</p></div>
      <label class="period-control">Reporting month<input id="period-picker" type="month" value="${escapeHtml(selectedPeriod)}"></label>
    </section>
    ${isAdmin ? adminView() : `${summaryCards(dashboard.records)}${staffView(record)}`}
    <div id="toast" class="toast" role="status" hidden></div>`;

  document.querySelector("#logout-button").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" });
    await boot();
  });
  document.querySelector("#period-picker").addEventListener("change", async (event) => {
    if (!event.target.value) return;
    selectedPeriod = event.target.value;
    await loadDashboard();
  });
  bindForms();
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.hidden = false;
  setTimeout(() => { toast.hidden = true; }, 2800);
}

function bindForms() {
  document.querySelector("#submission-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    try {
      await api("/api/submissions", {
        method: "POST",
        body: JSON.stringify({ ...values, actual: Number(values.actual), period: selectedPeriod }),
      });
      await loadDashboard();
      showToast("Your result has been saved.");
    } catch (error) {
      form.querySelector(".notice").textContent = error.message;
      form.querySelector(".notice").classList.add("error");
    }
  });

  document.querySelector("#staff-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await api("/api/staff", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      form.reset();
      form.querySelector(".notice").textContent = "Staff account created.";
      await loadDashboard();
    } catch (error) {
      form.querySelector(".notice").textContent = error.message;
      form.querySelector(".notice").classList.add("error");
    }
  });

  document.querySelector("#kpi-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const kpiId = values.kpiId;
    delete values.kpiId;
    try {
      await api(kpiId ? `/api/kpis/${encodeURIComponent(kpiId)}` : "/api/kpis", {
        method: kpiId ? "PATCH" : "POST",
        body: JSON.stringify({ ...values, target: Number(values.target) }),
      });
      form.reset();
      await loadDashboard();
      showToast(kpiId ? "KPI target updated." : "KPI target added.");
    } catch (error) {
      form.querySelector(".notice").textContent = error.message;
      form.querySelector(".notice").classList.add("error");
    }
  });

  document.querySelectorAll("[data-edit-kpi]").forEach((button) => {
    button.addEventListener("click", () => {
      const select = document.querySelector('#submission-form [name="kpiId"]');
      select.value = button.dataset.editKpi;
      document.querySelector('#submission-form [name="actual"]').value = button.dataset.actual;
      document.querySelector("#submission-form").scrollIntoView({ behavior: "smooth", block: "center" });
      document.querySelector('#submission-form [name="actual"]').focus();
    });
  });

  document.querySelectorAll("[data-edit-target]").forEach((button) => {
    button.addEventListener("click", () => {
      const kpi = dashboard.kpis.find((item) => item.id === button.dataset.editTarget);
      const form = document.querySelector("#kpi-form");
      for (const key of ["name", "description", "target", "unit", "comparison"]) form.elements[key].value = kpi[key];
      form.elements.kpiId.value = kpi.id;
      form.querySelector("button[type=submit]").textContent = "Save KPI changes";
      form.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  });
}

async function loadDashboard() {
  dashboard = await api(`/api/dashboard?period=${encodeURIComponent(selectedPeriod)}`);
  renderDashboard();
}

async function boot() {
  try {
    const session = await api("/api/session");
    if (!session.user) {
      renderAuth(session.setupRequired);
      return;
    }
    await loadDashboard();
  } catch (error) {
    app.innerHTML = `<section class="auth-card"><h1>Unable to load KPIcheck</h1><p class="lead">${escapeHtml(error.message)}</p></section>`;
  }
}

boot();

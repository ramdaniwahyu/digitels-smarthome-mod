export function renderTusDatabasePage({ tusWorkbooks, workbook, renderWorkspace, ui }) {
  const { brandLogo, escapeHtml, icon } = ui;
  const totalRows = tusWorkbooks.reduce(
    (sum, item) => sum + item.sheets.reduce((sheetSum, sourceSheet) => sheetSum + sourceSheet.rows.length, 0),
    0,
  );

  return `
    <main class="landing-page tus-page min-h-screen bg-surface text-on-surface font-body">
      <nav class="landing-nav">
        <div class="mx-auto flex h-16 max-w-container-max items-center justify-between px-6 lg:px-10">
          <button class="brand-wordmark" data-view="landing">${brandLogo()}<span>engineeringTus</span></button>
          <div class="landing-nav-links compact-links">
            <button class="nav-link" data-view="landing">Home</button>
            <button class="nav-link" data-view="electricity">Electricity</button>
            <button class="nav-link active" data-view="tus-database">Database TUS</button>
          </div>
          <button class="btn-primary" data-login>${icon("login")}Admin Login</button>
        </div>
      </nav>
      <section class="tus-hero">
        <div>
          <p class="label">Technical Unit Support</p>
          <h1>Database TUS</h1>
          <p>Gabungan database tools, utilitas gedung, dan kelengkapan room dalam tampilan yang mudah discan dari handphone.</p>
        </div>
        <div class="tus-summary">
          <div><strong>${totalRows}</strong><span>Total data</span></div>
          ${tusWorkbooks.map((item) => {
            const count = item.sheets.reduce((sum, sourceSheet) => sum + sourceSheet.rows.length, 0);
            return `<button class="${workbook?.id === item.id ? "active" : ""}" type="button" data-tus-tab="${item.id}">${icon(item.icon)}<span>${count}</span>${escapeHtml(item.title)}</button>`;
          }).join("")}
        </div>
      </section>
      ${renderWorkspace(false)}
    </main>
  `;
}

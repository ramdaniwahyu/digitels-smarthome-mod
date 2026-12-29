import { renderPublicNav } from "./publicNav.js";

export function renderTusDatabasePage({ tusWorkbooks, workbook, materialCount = 0, materialActive = false, renderWorkspace, ui }) {
  const { brandLogo, escapeHtml, icon } = ui;
  const totalRows = tusWorkbooks.reduce(
    (sum, item) => sum + item.sheets.reduce((sheetSum, sourceSheet) => sheetSum + sourceSheet.rows.length, 0),
    0,
  );

  return `
    <main class="landing-page tus-page min-h-screen bg-surface text-on-surface font-body">
      ${renderPublicNav({ active: "tus-database", ui })}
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
          <button class="${materialActive ? "active" : ""}" type="button" data-tus-tab="material">${icon("inventory_2")}<span>${materialCount}</span>Material</button>
        </div>
      </section>
      ${renderWorkspace(false)}
    </main>
  `;
}

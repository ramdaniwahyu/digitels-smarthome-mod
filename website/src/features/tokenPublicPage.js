function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatDateTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatRupiah(value) {
  const amount = Number(value) || 0;
  return `Rp${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Math.round(amount))}`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function monthLabel(key) {
  const [year, month] = String(key).split("-");
  return `${MONTH_NAMES[Number(month) - 1] || month} ${String(year).slice(2)}`;
}

export function renderTokenPublicSummary({ state, ui }) {
  const { escapeHtml, icon } = ui;
  const token = state.tokenPublic || {};
  const summary = token.summary || {};
  const balance = token.balance || {};
  const hasBalance = balance.balance !== null && balance.balance !== undefined;
  const threshold = Number(balance.low_balance_threshold) || 2_000_000;
  const isLow = hasBalance && Number(balance.balance) < threshold;
  const tile = (label, value, iconName) => `
    <div class="token-tile">${icon(iconName)}<div><strong>${escapeHtml(String(value))}</strong><span>${escapeHtml(label)}</span></div></div>`;

  return `
        ${token.error ? `<div class="empty-state">${icon("error")}Gagal memuat data token: ${escapeHtml(token.error)}</div>` : ""}
        <div class="token-tiles">
          <div class="token-balance-hero ${isLow ? "low" : ""}">
            <span>Sisa saldo</span>
            <strong>${hasBalance ? escapeHtml(formatRupiah(balance.balance)) : "Belum diinput"}</strong>
            ${isLow ? `<small>Di bawah ${escapeHtml(formatRupiah(threshold))}</small>` : `<small>Diperbarui ${escapeHtml(formatDateTime(balance.updated_at))}</small>`}
          </div>
          ${tile("Total transaksi", Number(summary.count) || 0, "receipt_long")}
          ${tile("Total pengeluaran", formatRupiah(summary.totalAmount), "payments")}
          ${tile("Bulan ini", `${Number(summary.monthCount) || 0} trx / ${formatRupiah(summary.monthAmount)}`, "today")}
        </div>
  `;
}

export function renderTokenPublicSection({ state, ui, showSummary = true, showSearch = true }) {
  const { escapeHtml, icon } = ui;
  const token = state.tokenPublic || {};
  const summary = token.summary || {};
  const purchases = Array.isArray(token.purchases) ? token.purchases : [];
  const pagination = token.pagination || {};
  const page = Math.max(1, Number(pagination.page) || 1);
  const totalPages = Math.max(1, Number(pagination.totalPages) || 1);
  const totalItems = Number(pagination.totalItems) || 0;
  const months = Object.entries(summary.byMonth || {}).sort(([a], [b]) => a.localeCompare(b)).slice(-6);
  const maxAmount = Math.max(1, ...months.map(([, value]) => Number(value.amount) || 0));

  return `
    <div class="token-section">
        ${showSummary ? renderTokenPublicSummary({ state, ui }) : ""}
        <div class="panel token-usage">
          <div class="panel-head"><div><p class="label">Penggunaan</p><h2>Pengeluaran per Bulan</h2></div></div>
          ${months.length ? `
            <div class="token-bars">
              ${months.map(([key, value]) => `
                <div class="token-bar" title="${escapeHtml(formatRupiah(value.amount))} - ${Number(value.count) || 0} transaksi">
                  <span class="token-bar-value">${escapeHtml(formatRupiah(value.amount))}</span>
                  <span class="token-bar-fill" style="height:${Math.max(4, Math.round(((Number(value.amount) || 0) / maxAmount) * 100))}%"></span>
                  <span class="token-bar-label">${escapeHtml(monthLabel(key))}</span>
                </div>`).join("")}
            </div>` : `<p class="helper-text">Belum ada data penggunaan.</p>`}
        </div>

        <div class="panel">
          <div class="panel-head"><div><p class="label">Riwayat</p><h2>Daftar Token</h2></div><span class="helper-text">${totalItems} transaksi</span></div>
          ${showSearch ? `<form class="ticket-toolbar token-toolbar" data-token-public-search-form>
            <input class="input" type="search" name="query" value="${escapeHtml(token.query || "")}" placeholder="Cari ruangan, keperluan, pengirim" aria-label="Cari token">
            <button class="btn-primary" type="submit">${icon("search")}Cari</button>
            <button class="btn-secondary" type="button" data-token-public-refresh aria-label="Refresh">${icon("refresh")}</button>
          </form>` : `<button class="btn-secondary small" type="button" data-token-public-refresh>${icon("refresh")}Perbarui token</button>`}
          ${purchases.length ? `
            <div class="table-wrap mt-3">
              <table class="data-table compact-table">
                <thead><tr><th>Waktu</th><th>Ruangan</th><th>Nominal</th><th>Keperluan</th><th>Bukti</th><th>Pengirim</th></tr></thead>
                <tbody>${purchases.map((purchase) => `
                  <tr>
                    <td>${escapeHtml(formatDateTime(purchase.created_at))}</td>
                    <td><strong>${escapeHtml(purchase.room_name || "-")}</strong></td>
                    <td>${escapeHtml(formatRupiah(purchase.amount))}</td>
                    <td>${escapeHtml(purchase.purpose || "-")}</td>
                    <td>${purchase.photo_url ? `<a href="${escapeHtml(purchase.photo_url)}" target="_blank" rel="noopener noreferrer"><img class="token-proof" src="${escapeHtml(purchase.photo_url)}" alt="Bukti ${escapeHtml(purchase.room_name || "token")}" loading="lazy" decoding="async"></a>` : "-"}</td>
                    <td>${escapeHtml(purchase.sender || "-")}</td>
                  </tr>`).join("")}</tbody>
              </table>
            </div>` : `<div class="empty-state">${icon("receipt_long")}Belum ada transaksi pembelian token.</div>`}
          <nav class="pagination-bar" aria-label="Pagination token">
            <span>Halaman ${page} dari ${totalPages}</span>
            <div class="flex flex-wrap gap-2">
              <button class="btn-secondary small" type="button" data-token-public-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>${icon("chevron_left")}Sebelumnya</button>
              <button class="btn-secondary small" type="button" data-token-public-page="${page + 1}" ${page >= totalPages ? "disabled" : ""}>Berikutnya${icon("chevron_right")}</button>
            </div>
          </nav>
        </div>
    </div>
  `;
}

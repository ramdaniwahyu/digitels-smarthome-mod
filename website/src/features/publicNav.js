export const PUBLIC_NAV_ITEMS = [
  { id: "landing", label: "Home" },
  { id: "schedule", label: "Jadwal", view: "landing", scroll: "schedule" },
  { id: "electricity", label: "Electricity" },
  { id: "tus-database", label: "Database" },
  { id: "bot-inbox", label: "Ticket" },
];

export function renderPublicNav({ active = "", ui }) {
  const { brandLogo, icon } = ui;
  const link = (item, className) => {
    const view = item.view || item.id;
    const scroll = item.scroll ? ` data-scroll="${item.scroll}"` : "";
    return `<button class="${className} ${active === item.id ? "active" : ""}" data-view="${view}"${scroll}>${item.label}</button>`;
  };
  return `
    <nav class="landing-nav public-nav">
      <div class="mx-auto flex h-16 max-w-container-max items-center justify-between gap-4 px-6 lg:px-10">
        <button class="brand-wordmark" data-view="landing">${brandLogo()}<span>engineeringTus</span></button>
        <div class="landing-nav-links public-nav-links">
          ${PUBLIC_NAV_ITEMS.map((item) => link(item, "nav-link")).join("")}
        </div>
        <div class="public-nav-actions">
          <button class="btn-primary btn-sm" data-login>${icon("login")}Login</button>
          <button class="icon-btn public-nav-toggle" type="button" data-public-nav-toggle aria-label="Menu">${icon("menu")}</button>
        </div>
      </div>
      <div class="public-nav-menu" data-public-nav-menu hidden>
        ${PUBLIC_NAV_ITEMS.map((item) => link(item, "side-link")).join("")}
      </div>
    </nav>
  `;
}

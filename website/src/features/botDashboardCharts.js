import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  DoughnutController,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
} from "chart.js";

Chart.register(
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  DoughnutController,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
);

const CHART_COLORS = ["#735c00", "#d4af37", "#a8822a", "#8a9270", "#a76d5d"];
const CHART_TEXT_COLOR = "#4d4635";
const CHART_GRID_COLOR = "rgba(115, 92, 0, 0.12)";
const STATUS_LABELS = [
  ["BARU", "Baru"],
  ["DIKERJAKAN", "Dikerjakan"],
  ["MENUNGGU", "Menunggu"],
  ["SELESAI", "Selesai"],
  ["DIBATALKAN", "Dibatalkan"],
];
const TYPE_LABELS = [
  ["COMPLAIN", "Komplain"],
  ["MAINTENANCE", "Maintenance"],
  ["REPORT", "Laporan"],
];

const chartInstances = new Set();

function numericValue(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function monthLabel(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  return new Intl.DateTimeFormat("id-ID", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
}

function rupiah(value) {
  return `Rp${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Math.round(value))}`;
}

function registerChart(canvas, config) {
  if (canvas) chartInstances.add(new Chart(canvas, config));
}

export function destroyBotDashboardCharts() {
  for (const chart of chartInstances) chart.destroy();
  chartInstances.clear();
}

export function renderBotDashboardCharts(root, stats = {}, tokenSummary = {}) {
  destroyBotDashboardCharts();
  if (!root) return;

  const statusData = STATUS_LABELS.map(([key]) => numericValue(stats.byStatus?.[key]));
  const typeData = TYPE_LABELS.map(([key]) => numericValue(stats.byType?.[key]));
  const ticketMonths = Object.entries(stats.byMonth || {})
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(-6);
  const tokenMonths = Object.entries(tokenSummary.byMonth || {})
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(-6);
  const picEntries = Object.entries(stats.byPic || {})
    .sort(([, left], [, right]) => numericValue(right) - numericValue(left))
    .slice(0, 5);

  const commonOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 300 },
    layout: { padding: 2 },
    plugins: {
      legend: {
        labels: {
          color: CHART_TEXT_COLOR,
          font: { size: 11 },
          boxWidth: 10,
          padding: 8,
          usePointStyle: true,
        },
      },
    },
  };

  registerChart(root.querySelector('[data-bot-chart="ticket-status"]'), {
    type: "doughnut",
    data: {
      labels: STATUS_LABELS.map(([, label]) => label),
      datasets: [{
        data: statusData,
        backgroundColor: CHART_COLORS,
        borderWidth: 0,
      }],
    },
    options: {
      ...commonOptions,
      cutout: "62%",
      plugins: {
        ...commonOptions.plugins,
        legend: { position: "bottom", labels: commonOptions.plugins.legend.labels },
      },
    },
  });

  registerChart(root.querySelector('[data-bot-chart="ticket-type"]'), {
    type: "bar",
    data: {
      labels: TYPE_LABELS.map(([, label]) => label),
      datasets: [{
        label: "Jumlah ticket",
        data: typeData,
        backgroundColor: CHART_COLORS.slice(0, TYPE_LABELS.length),
        borderRadius: 5,
      }],
    },
    options: {
      ...commonOptions,
      indexAxis: "y",
      plugins: {
        ...commonOptions.plugins,
        legend: { display: false },
      },
      scales: {
        x: {
          beginAtZero: true,
          grid: { color: CHART_GRID_COLOR },
          ticks: { color: CHART_TEXT_COLOR, precision: 0, font: { size: 10 } },
        },
        y: { grid: { display: false }, ticks: { color: CHART_TEXT_COLOR, font: { size: 10 } } },
      },
    },
  });

  registerChart(root.querySelector('[data-bot-chart="ticket-month"]'), {
    type: "line",
    data: {
      labels: ticketMonths.map(([month]) => monthLabel(month)),
      datasets: [{
        label: "Ticket dibuat",
        data: ticketMonths.map(([, total]) => numericValue(total)),
        borderColor: CHART_COLORS[0],
        backgroundColor: "rgba(212, 175, 55, 0.18)",
        pointBackgroundColor: CHART_COLORS[1],
        pointRadius: 2,
        tension: 0.3,
        fill: true,
      }],
    },
    options: {
      ...commonOptions,
      plugins: {
        ...commonOptions.plugins,
        legend: { display: false },
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: CHART_GRID_COLOR },
          ticks: { color: CHART_TEXT_COLOR, precision: 0, font: { size: 10 } },
        },
        x: { grid: { display: false }, ticks: { color: CHART_TEXT_COLOR, font: { size: 10 } } },
      },
    },
  });

  registerChart(root.querySelector('[data-bot-chart="token-month"]'), {
    type: "bar",
    data: {
      labels: tokenMonths.map(([month]) => monthLabel(month)),
      datasets: [{
        label: "Pengeluaran",
        data: tokenMonths.map(([, values]) => numericValue(values?.amount)),
        backgroundColor: CHART_COLORS[1],
        borderRadius: 5,
      }],
    },
    options: {
      ...commonOptions,
      plugins: {
        ...commonOptions.plugins,
        legend: { display: false },
        tooltip: { callbacks: { label: (context) => rupiah(context.parsed.y || 0) } },
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: CHART_GRID_COLOR },
          ticks: {
            color: CHART_TEXT_COLOR,
            font: { size: 10 },
            callback: (value) => new Intl.NumberFormat("id-ID", { notation: "compact" }).format(value),
          },
        },
        x: { grid: { display: false }, ticks: { color: CHART_TEXT_COLOR, font: { size: 10 } } },
      },
    },
  });

  registerChart(root.querySelector('[data-bot-chart="ticket-pic"]'), {
    type: "bar",
    data: {
      labels: picEntries.map(([name]) => name),
      datasets: [{
        label: "Jumlah ticket",
        data: picEntries.map(([, total]) => numericValue(total)),
        backgroundColor: CHART_COLORS[2],
        borderRadius: 5,
      }],
    },
    options: {
      ...commonOptions,
      indexAxis: "y",
      plugins: {
        ...commonOptions.plugins,
        legend: { display: false },
      },
      scales: {
        x: {
          beginAtZero: true,
          grid: { color: CHART_GRID_COLOR },
          ticks: { color: CHART_TEXT_COLOR, precision: 0, font: { size: 10 } },
        },
        y: { grid: { display: false }, ticks: { color: CHART_TEXT_COLOR, font: { size: 10 } } },
      },
    },
  });
}

const SUFFIX_MULTIPLIERS = {
  k: 1_000,
  rb: 1_000,
  ribu: 1_000,
  jt: 1_000_000,
  juta: 1_000_000,
  mil: 1_000_000,
  million: 1_000_000,
};

function parseNumber(value, allowDecimal) {
  const raw = String(value || "");
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(raw)) {
    return Number(raw.replace(/[.,]/g, ""));
  }
  if (/^\d+$/.test(raw)) return Number(raw);
  if (allowDecimal && /^\d+[.,]\d+$/.test(raw)) {
    return Number(raw.replace(",", "."));
  }
  return null;
}

function firstAmountMatch(text, pattern, getAmount) {
  for (const match of text.matchAll(pattern)) {
    const amount = getAmount(match);
    if (!Number.isFinite(amount) || amount < 1_000) continue;
    return {
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0].trim(),
      amount: Math.round(amount),
    };
  }
  return null;
}

export function parseTokenPurchaseMessage(text) {
  const raw = String(text || "").trim();
  if (!raw.startsWith("#")) return null;
  const content = raw.slice(1).trim();
  if (!content) return null;

  const amountMatch =
    firstAmountMatch(
      content,
      /(?:^|\s)(rp\s*)?(\d+(?:[.,]\d+)?)\s*(million|ribu|juta|mil|jt|rb|k)(?=$|[\s,;.!?])/giu,
      (match) => parseNumber(match[2], true) * SUFFIX_MULTIPLIERS[match[3].toLowerCase()],
    ) ||
    firstAmountMatch(
      content,
      /(?:^|\s)(rp\s*)(\d[\d.,]*)(?=$|[\s,;.!?])/giu,
      (match) => parseNumber(match[2], false),
    ) ||
    firstAmountMatch(
      content,
      /(?:^|\s)(\d[\d.,]*)(?=$|[\s,;.!?])/gu,
      (match) => parseNumber(match[1], false),
    );

  if (!amountMatch) return null;

  const roomName = content.slice(0, amountMatch.start).trim();
  const purpose = content
    .slice(amountMatch.end)
    .trim()
    .replace(/^[,;:.\-!?]\s*/, "");
  if (!roomName) return { error: "Nama ruangan belum diisi." };
  if (roomName.length > 100) return { error: "Nama ruangan maksimal 100 karakter." };
  if (!purpose) return { error: "Keperluan pembelian belum diisi." };
  if (purpose.length > 500) return { error: "Keperluan pembelian maksimal 500 karakter." };

  return {
    room_name: roomName,
    amount: amountMatch.amount,
    amount_raw: amountMatch.raw,
    purpose,
  };
}

export function formatTokenAmount(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) throw new Error("Nominal token tidak valid.");
  return `Rp${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Math.round(value))}`;
}

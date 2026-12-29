import { PDFDocument } from "pdf-lib";

export async function createTokenPurchasesPdf(purchases, loadPhoto) {
  const pdf = await PDFDocument.create();
  const width = 1240;
  const height = 1754;
  const margin = 90;
  let canvas;
  let context;
  let y;

  function newPage() {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    context = canvas.getContext("2d");
    if (!context) throw new Error("Browser tidak dapat membuat halaman PDF.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#111";
    y = margin;
  }

  async function finishPage() {
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Halaman PDF gagal dibuat.")), "image/jpeg", 0.9);
    });
    const image = await pdf.embedJpg(await blob.arrayBuffer());
    const page = pdf.addPage([595.28, 841.89]);
    page.drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }

  async function line(text, bold = false) {
    context.font = `${bold ? "bold " : ""}30px sans-serif`;
    let current = "";
    const lines = [];
    for (const char of String(text)) {
      if (char === "\n" || (context.measureText(current + char).width > width - 2 * margin && current)) {
        lines.push(current);
        current = "";
      }
      if (char !== "\n") current += char;
    }
    if (current) lines.push(current);
    for (const part of lines) {
      if (y + 45 > height - margin) {
        await finishPage();
        newPage();
        context.font = `${bold ? "bold " : ""}30px sans-serif`;
      }
      context.fillText(part, margin, y);
      y += 45;
    }
  }

  for (const [index, purchase] of purchases.entries()) {
    newPage();
    const date = new Date(purchase.created_at || "");
    const timestamp = Number.isNaN(date.getTime()) ? String(purchase.created_at || "-")
      : date.toLocaleString("id-ID", { timeZone: "Asia/Makassar" });
    const rupiah = (value) => `Rp${new Intl.NumberFormat("id-ID").format(Number(value) || 0)}`;
    await line(`Bukti transaksi token ${index + 1} dari ${purchases.length}`, true);
    y += 15;
    for (const text of [
      `Tanggal: ${timestamp}`, `Ruangan: ${purchase.room_name || "-"}`,
      `Nominal: ${rupiah(purchase.amount)}`, `Biaya admin: ${rupiah(purchase.admin_fee)}`,
      `Total: ${rupiah((Number(purchase.amount) || 0) + (Number(purchase.admin_fee) || 0))}`,
      `Keperluan: ${purchase.purpose || "-"}`, `Pengirim: ${purchase.sender || "-"}`,
      `No. HP: ${purchase.sender_phone || "-"}`, `Grup: ${purchase.group_name || "-"}`,
    ]) await line(text);
    y += 25;
    await line(purchase.photo_url ? "Foto bukti:" : "Foto bukti: tidak tersedia", true);
    if (purchase.photo_url) {
      const bitmap = await createImageBitmap(await loadPhoto(purchase));
      try {
        if (height - margin - y < 300) {
          await finishPage();
          newPage();
        }
        const scale = Math.min((width - 2 * margin) / bitmap.width, (height - margin - y) / bitmap.height, 1);
        context.drawImage(bitmap, margin, y, bitmap.width * scale, bitmap.height * scale);
      } finally {
        bitmap.close();
      }
    }
    await finishPage();
  }
  if (!purchases.length) {
    newPage();
    await line("Tidak ada transaksi yang sesuai.", true);
    await finishPage();
  }
  return pdf.save();
}

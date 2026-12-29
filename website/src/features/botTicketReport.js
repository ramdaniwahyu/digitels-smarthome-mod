const BOT_TICKET_REPORT_HEADERS = [
  "Ticket ID",
  "Tipe",
  "Status",
  "Prioritas",
  "Isi Ticket",
  "Pelapor",
  "No. HP",
  "Grup / Chat",
  "PIC",
  "Dibuat",
  "Diperbarui",
  "Ditutup",
  "Resolusi",
  "Riwayat Progress",
  "Foto Awal",
  "Foto Update / Penyelesaian",
];

export function botTicketReportRows(tickets) {
  const rows = [BOT_TICKET_REPORT_HEADERS];
  for (const ticket of Array.isArray(tickets) ? tickets : []) {
    const updates = Array.isArray(ticket.progress_updates) ? ticket.progress_updates : [];
    const progressText = updates.map((update) => {
      const label = update.kind === "completion" ? "Penyelesaian" : "Progress";
      return `${label} (${update.created_at || "-"}, ${update.author || "-"}): ${update.note || "-"}`;
    }).join(" | ");
    const progressPhotos = updates.flatMap((update) =>
      Array.isArray(update.photo_urls) ? update.photo_urls : [],
    );

    rows.push([
      ticket.ticket_id || "",
      ticket.type || "",
      ticket.status || "",
      ticket.priority || "",
      ticket.content || "",
      ticket.reporter || "",
      ticket.reporter_phone || "",
      ticket.group_name || ticket.group_id || "",
      ticket.pic || "",
      ticket.created_at || "",
      ticket.updated_at || "",
      ticket.closed_at || "",
      ticket.resolution || "",
      progressText,
      (Array.isArray(ticket.photo_urls) ? ticket.photo_urls : []).join(" | "),
      progressPhotos.join(" | "),
    ]);
  }
  return rows;
}

export function isTicketVideoUrl(url) {
  return /\.mp4(?:$|[?#])/i.test(String(url || ""));
}

export function botTicketReportPhotos(tickets) {
  const photos = [];
  for (const ticket of Array.isArray(tickets) ? tickets : []) {
    const ticketId = ticket.ticket_id || "";
    for (const url of Array.isArray(ticket.photo_urls) ? ticket.photo_urls : []) {
      photos.push({
        ticketId,
        kind: "Dokumentasi awal",
        note: ticket.content || "",
        author: ticket.reporter || "",
        createdAt: ticket.created_at || "",
        url,
      });
    }

    for (const update of Array.isArray(ticket.progress_updates) ? ticket.progress_updates : []) {
      const kind = update.kind === "completion" ? "Penyelesaian" : "Progress";
      for (const url of Array.isArray(update.photo_urls) ? update.photo_urls : []) {
        photos.push({
          ticketId,
          kind,
          note: update.note || "",
          author: update.author || "",
          createdAt: update.created_at || "",
          url,
        });
      }
    }
  }
  return photos;
}

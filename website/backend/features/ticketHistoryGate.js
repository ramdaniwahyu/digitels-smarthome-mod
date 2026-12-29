function gateError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export class TicketHistoryGate {
  constructor(request) {
    this.request = request;
    this.starting = false;
    this.writes = new Set();
  }

  async write(action) {
    if (this.starting) throw gateError("Perubahan ticket dijeda selama pemulihan riwayat.", 423);
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    this.writes.add(pending);
    try {
      const status = await this.request("/bot/ticket-history");
      if (!status.ok || !status.job) {
        throw gateError("Status pemulihan tidak tersedia; perubahan ticket ditunda agar aman.", 503);
      }
      if (status.job.status === "running") {
        throw gateError("Perubahan ticket dijeda selama pemulihan riwayat.", 423);
      }
      return await action();
    } finally {
      this.writes.delete(pending);
      release();
    }
  }

  async start(body) {
    if (this.starting) throw gateError("Pemulihan ticket sedang dimulai.", 409);
    this.starting = true;
    try {
      await Promise.all([...this.writes]);
      return await this.request("/bot/ticket-history", {
        method: "POST",
        body: JSON.stringify(body),
      });
    } finally {
      this.starting = false;
    }
  }
}

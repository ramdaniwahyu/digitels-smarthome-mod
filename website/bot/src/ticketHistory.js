import { BOT_CONFIG, nowLocal, parseMessage, parsePriority, resolveCommand } from "./commands.js";

const CREATION_COMMANDS = new Set(["ticket", "maintenance", "report"]);
const ID_PATTERN = /\btkt\d+\b/gi;

function messageId(message) {
  return String(message?.id?._serialized || "");
}

function uniqueTicketId(text) {
  const ids = new Set((String(text || "").match(ID_PATTERN) || []).map((id) => id.toLowerCase()));
  return ids.size === 1 ? [...ids][0] : "";
}

function commandOf(message, prefix) {
  const parsed = parseMessage(message?.body || "", prefix);
  if (!parsed.ok) return null;
  const resolved = resolveCommand(parsed.rawCommand);
  return resolved.def ? { ...resolved, content: parsed.content } : null;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function ticketHistoryRange(from, to) {
  if (!validDate(from) || !validDate(to)) throw new Error("Tanggal riwayat tidak valid.");
  const start = Date.parse(`${from}T00:00:00+08:00`);
  const end = Date.parse(`${to}T00:00:00+08:00`) + 86400000;
  if (end <= start || end - start > 31 * 86400000) {
    throw new Error("Rentang riwayat harus berurutan dan maksimal 31 hari.");
  }
  return { start, end };
}

/**
 * Produces a plan without modifying tickets. A historical number is trusted only
 * when a bot reply quotes exactly one creation message from the same chat.
 */
export function planTicketHistory({ sources, reportMessages, tickets, from, to, prefix = "#" }) {
  const { start, end } = ticketHistoryRange(from, to);
  const candidates = new Map();
  const replies = new Map();
  const acknowledgedMedia = new Map();
  const issues = [];

  for (const source of sources) {
    for (const item of source.messages) {
      const message = item.message;
      const timestamp = Number(message.timestamp) * 1000;
      const id = messageId(message);
      if (!message.fromMe && (!Number.isFinite(timestamp) || timestamp <= 0)) {
        const command = commandOf(message, prefix);
        if (command && CREATION_COMMANDS.has(command.command)) {
          issues.push({ kind: "invalid_creation_time", group: source.name, message_id: id });
        }
        continue;
      }
      if (!message.fromMe && timestamp >= start && timestamp < end) {
        const command = commandOf(message, prefix);
        if (command && CREATION_COMMANDS.has(command.command)) {
          if (!id || !command.content || !Number.isFinite(timestamp)) {
            issues.push({ kind: "invalid_creation", group: source.name, message_id: id });
            continue;
          }
          const parsed = parsePriority(command.content);
          candidates.set(`${source.id}\n${id}`, { id, message, source, timestamp, command, parsed });
        }
      }
      if (!message.fromMe || !item.quoted || !item.quoted.id) continue;
      const ticketId = uniqueTicketId(message.body);
      if (!ticketId) continue;
      if ((item.quoted.message?.hasMedia || ["image", "video", "document", "album"].includes(item.quoted.message?.type)) &&
          /\b(?:foto|video)\s+berhasil\s+disimpan\s+ke\s+ticket\b/i.test(message.body || "")) {
        if (!acknowledgedMedia.has(ticketId)) acknowledgedMedia.set(ticketId, new Map());
        acknowledgedMedia.get(ticketId).set(item.quoted.id, item.quoted.message);
      }
      const body = String(message.body || "").trim();
      if (!/^tkt\d+$/i.test(body) && !/^(?:@\d+\s*)?✅\s*\*?ticket tercatat\*?/i.test(body)) continue;
      if (!Number.isFinite(timestamp) || timestamp <= 0) continue;
      const quotedId = `${source.id}\n${item.quoted.id}`;
      if (!replies.has(quotedId)) replies.set(quotedId, []);
      replies.get(quotedId).push({ ticketId, timestamp });
    }
  }

  const idsInHistory = new Map();
  for (const candidate of candidates.values()) {
    const ids = new Set((replies.get(`${candidate.source.id}\n${candidate.id}`) || [])
      .filter((reply) => reply.timestamp >= candidate.timestamp)
      .map((reply) => reply.ticketId));
    if (ids.size !== 1) {
      issues.push({
        kind: ids.size ? "ambiguous_reply" : "missing_reply",
        group: candidate.source.name,
        message_id: candidate.id,
        content: candidate.parsed.content,
        created_at: nowLocal(BOT_CONFIG.TIMEZONE, new Date(candidate.timestamp)),
      });
      continue;
    }
    candidate.ticketId = [...ids][0];
    if (!idsInHistory.has(candidate.ticketId)) idsInHistory.set(candidate.ticketId, []);
    idsInHistory.get(candidate.ticketId).push(candidate);
  }

  const doneById = new Map();
  for (const message of reportMessages) {
    if (Number(message.timestamp) * 1000 < start) continue;
    const command = commandOf(message, prefix);
    if (command?.command !== "done") continue;
    const match = command.content.match(/^(tkt\d+)(?:\s+([\s\S]*))?$/i);
    if (!match || !messageId(message) || !Number.isFinite(Number(message.timestamp))) {
      issues.push({ kind: "unmatched_done", message_id: messageId(message), content: command.content });
      continue;
    }
    const ticketId = match[1].toLowerCase();
    if (!doneById.has(ticketId)) doneById.set(ticketId, []);
    doneById.get(ticketId).push({ message, note: match[2] || "", timestamp: Number(message.timestamp) * 1000 });
  }

  const byId = new Map();
  const byMessage = new Map();
  for (const ticket of tickets) {
    const id = String(ticket.ticket_id || "").toLowerCase();
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(ticket);
    if (ticket.message_id) {
      if (!byMessage.has(ticket.message_id)) byMessage.set(ticket.message_id, []);
      byMessage.get(ticket.message_id).push(ticket);
    }
  }

  const entries = [];
  for (const candidate of candidates.values()) {
    if (!candidate.ticketId) continue;
    const matchingId = byId.get(candidate.ticketId) || [];
    const matchingMessage = byMessage.get(candidate.id) || [];
    if (
      idsInHistory.get(candidate.ticketId).length !== 1 ||
      matchingId.length > 1 || matchingMessage.length > 1 ||
      (matchingId.length && matchingId[0].message_id !== candidate.id) ||
      (matchingMessage.length && String(matchingMessage[0].ticket_id).toLowerCase() !== candidate.ticketId)
    ) {
      issues.push({
        kind: "ticket_conflict", ticket_id: candidate.ticketId, message_id: candidate.id,
        group: candidate.source.name, content: candidate.parsed.content,
        created_at: nowLocal(BOT_CONFIG.TIMEZONE, new Date(candidate.timestamp)),
      });
      continue;
    }
    const done = (doneById.get(candidate.ticketId) || []).filter((item) => item.timestamp >= candidate.timestamp);
    if (done.length > 1) {
      issues.push({
        kind: "multiple_done", ticket_id: candidate.ticketId, message_id: candidate.id,
        group: candidate.source.name, content: candidate.parsed.content,
      });
      continue;
    }
    entries.push({
      ticket_id: candidate.ticketId,
      message_id: candidate.id,
      group_id: candidate.source.id,
      group_name: candidate.source.name,
      type: candidate.command.def.type,
      priority: candidate.parsed.priority,
      content: candidate.parsed.content,
      source_message: String(candidate.message.body || ""),
      source_sender_id: String(candidate.message.author || ""),
      created_at: nowLocal(BOT_CONFIG.TIMEZONE, new Date(candidate.timestamp)),
      source_recorded_at: new Date(candidate.timestamp).toISOString(),
      message: candidate.message,
      acknowledged_media: [...(acknowledgedMedia.get(candidate.ticketId)?.values() || [])],
      existing: matchingId[0] || null,
      done: done[0] || null,
    });
  }
  for (const [ticketId, messages] of doneById) {
    if (!idsInHistory.has(ticketId)) {
      for (const item of messages) {
        issues.push({
          kind: "done_without_source", ticket_id: ticketId, message_id: messageId(item.message),
          created_at: nowLocal(BOT_CONFIG.TIMEZONE, new Date(item.timestamp)), content: item.note,
        });
      }
    }
  }
  return { entries, issues };
}

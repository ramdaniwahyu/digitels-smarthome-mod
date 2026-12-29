/**
 * Data material engineering (stok barang) di PocketBase.
 * Dipakai website (CRUD admin) dan bot WhatsApp (#material, #usematerial, #addmaterial).
 */

export const MATERIALS_COLLECTION = "materials";

export const MATERIAL_FIELDS = [
  ["item_id", "text"],
  ["name", "text"],
  ["stock_in", "number"],
  ["used", "number"],
  ["stock", "number"],
  ["updated_at", "text"],
];

function badRequest(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function escapeFilter(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function quantity(value, label) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(String(value).replace(",", "."));
  if (!Number.isFinite(number) || number < 0) throw badRequest(`${label} harus berupa angka 0 atau lebih`);
  return Math.round(number * 1000) / 1000;
}

function materialFromRecord(record) {
  return {
    item_id: record.item_id || "",
    name: record.name || "",
    stock_in: Number(record.stock_in) || 0,
    used: Number(record.used) || 0,
    stock: Number(record.stock) || 0,
    updated_at: record.updated_at || "",
  };
}

function compareItemId(left, right) {
  return String(left.item_id).localeCompare(String(right.item_id), "en", { numeric: true });
}

export function nextMaterialId(materials) {
  const highest = materials.reduce((max, item) => {
    const match = String(item.item_id || "").match(/^M(\d+)$/i);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `M${String(highest + 1).padStart(3, "0")}`;
}

/** Hitung stok dari input admin; sisa stok kosong berarti masuk - digunakan. */
export function materialInput(input = {}, current = null) {
  const name = String(input.name ?? current?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw badRequest("Nama material wajib diisi");
  const stockIn = quantity(input.stock_in, "Barang masuk") ?? current?.stock_in ?? 0;
  const used = quantity(input.used, "Digunakan") ?? current?.used ?? 0;
  const stock = quantity(input.stock, "Sisa stok") ?? Math.max(0, Math.round((stockIn - used) * 1000) / 1000);
  return { name, stock_in: stockIn, used, stock };
}

export class MaterialsBackend {
  constructor(app) {
    this.app = app;
  }

  get pb() {
    return this.app?.pb || null;
  }

  async init() {
    if (!this.pb) return false;
    await this.app.ensurePocketBaseAuth();
    await this.app.ensurePocketBaseCollection(MATERIALS_COLLECTION, MATERIAL_FIELDS, { listRule: "", viewRule: "" });
    return true;
  }

  collection() {
    if (!this.pb) throw badRequest("PocketBase belum dikonfigurasi", 503);
    return this.pb.collection(MATERIALS_COLLECTION);
  }

  async list() {
    const records = await this.collection().getFullList();
    return records.map(materialFromRecord).sort(compareItemId);
  }

  async findRecord(itemId) {
    try {
      return await this.collection().getFirstListItem(`item_id="${escapeFilter(itemId)}"`);
    } catch (error) {
      if (error?.status === 404) throw badRequest("Material tidak ditemukan", 404);
      throw error;
    }
  }

  async create(input) {
    const data = materialInput(input);
    const materials = await this.list();
    if (materials.some((item) => item.name.toLowerCase() === data.name.toLowerCase())) {
      throw badRequest("Nama material sudah ada");
    }
    const record = await this.collection().create({
      ...data,
      item_id: nextMaterialId(materials),
      updated_at: new Date().toISOString(),
    });
    return materialFromRecord(record);
  }

  async update(itemId, input) {
    const record = await this.findRecord(itemId);
    const data = materialInput(input, materialFromRecord(record));
    const materials = await this.list();
    if (materials.some((item) => item.item_id !== record.item_id && item.name.toLowerCase() === data.name.toLowerCase())) {
      throw badRequest("Nama material sudah ada");
    }
    const updated = await this.collection().update(record.id, { ...data, updated_at: new Date().toISOString() });
    return materialFromRecord(updated);
  }

  async remove(itemId) {
    const record = await this.findRecord(itemId);
    await this.collection().delete(record.id);
    return { ok: true };
  }
}

import "./env.js";
import crypto from "node:crypto";
import PocketBase from "pocketbase";
import { configurePocketBaseAuth } from "./pocketbase-auth.js";

const DEFAULT_SECRET = "engineeringTus-dev-secret-change-me";
function normalizePocketBaseUrl(value = "") {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;

  const host = trimmed.replace(/^\/+/, "");
  const isPrivateOrLocal =
    /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(host) ||
    /^[a-z0-9-]+(?::\d+)?$/i.test(host) ||
    /\.wrart\.my\.id(?::\d+)?$/i.test(host);
  return `${isPrivateOrLocal ? "http" : "https"}://${host}`;
}

const POCKETBASE_URL = normalizePocketBaseUrl(process.env.POCKETBASE_URL || process.env.PB_URL || "");
const POCKETBASE_EMAIL = process.env.POCKETBASE_EMAIL || process.env.PB_EMAIL || "";
const POCKETBASE_PASSWORD = process.env.POCKETBASE_PASSWORD || process.env.PB_PASSWORD || "";
const POCKETBASE_AUTH_COLLECTION = process.env.POCKETBASE_AUTH_COLLECTION || "users";
const POCKETBASE_APP_USERS_COLLECTION = process.env.POCKETBASE_APP_USERS_COLLECTION || "app_users";
const VERIFICATION_COLLECTION = "app_user_verifications";
const pb = POCKETBASE_URL ? new PocketBase(POCKETBASE_URL) : null;
const publicPb = POCKETBASE_URL ? new PocketBase(POCKETBASE_URL) : null;
publicPb?.autoCancellation(false);
const authenticatePocketBase = pb ? configurePocketBaseAuth(pb, {
  email: POCKETBASE_EMAIL,
  password: POCKETBASE_PASSWORD,
  collection: POCKETBASE_AUTH_COLLECTION,
}) : null;

export class AuthInputError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

function base64Url(input) {
  return Buffer.from(input).toString("base64url");
}

function sign(data, secret) {
  return crypto.createHmac("sha256", secret).update(data).digest("base64url");
}

export function createToken(payload, options = {}) {
  const secret = process.env.JWT_SECRET || DEFAULT_SECRET;
  const now = Math.floor(Date.now() / 1000);
  const body = {
    ...payload,
    iat: now,
    exp: now + Number(options.ttlSeconds ?? 60 * 60 * 12),
  };
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const encodedBody = base64Url(JSON.stringify(body));
  const signature = sign(`${header}.${encodedBody}`, secret);
  return `${header}.${encodedBody}.${signature}`;
}

export function verifyToken(token) {
  const secret = process.env.JWT_SECRET || DEFAULT_SECRET;
  const [header, body, signature] = String(token || "").split(".");
  if (!header || !body || !signature) return null;

  const expected = sign(`${header}.${body}`, secret);
  if (signature.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;

  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

export function readBearerToken(req) {
  const auth = req.headers.authorization || "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    username: user.username || "",
    email: user.email,
    role: user.role,
    active: user.active !== false,
    verified: user.verified === true,
    approval_status: user.approval_status || "approved",
    created_at: user.created_at,
    updated_at: user.updated_at,
  };
}

function pocketBaseField(name, type) {
  return {
    name,
    type,
    required: false,
    hidden: false,
    presentable: name === "email" || name === "name",
  };
}

async function ensurePocketBaseAuth() {
  if (!pb) throw new Error("PocketBase wajib dikonfigurasi untuk autentikasi.");
  return authenticatePocketBase();
}

let appUsersSchemaPromise = null;
async function ensureAppUsersCollection() {
  if (!appUsersSchemaPromise) {
    appUsersSchemaPromise = ensureAppUsersCollectionOnce().finally(() => { appUsersSchemaPromise = null; });
  }
  return appUsersSchemaPromise;
}

async function ensureAppUsersCollectionOnce() {
  if (!pb) return false;
  await ensurePocketBaseAuth();
  let collection;
  try {
    collection = await pb.collections.getOne(POCKETBASE_APP_USERS_COLLECTION);
  } catch (error) {
    if (error?.status !== 404) throw error;
    await pb.collections.create({
      name: POCKETBASE_APP_USERS_COLLECTION,
      type: "base",
      system: false,
      fields: [
        pocketBaseField("local_id", "text"),
        pocketBaseField("name", "text"),
        pocketBaseField("username", "text"),
        pocketBaseField("email", "text"),
        pocketBaseField("role", "text"),
        pocketBaseField("active", "bool"),
        pocketBaseField("verified", "bool"),
        pocketBaseField("pb_auth_id", "text"),
        pocketBaseField("verification_sent_at", "text"),
        pocketBaseField("approval_status", "text"),
        pocketBaseField("password_hash", "text"),
        pocketBaseField("created_at", "text"),
        pocketBaseField("updated_at", "text"),
      ],
      indexes: [`CREATE UNIQUE INDEX idx_app_users_username ON ${POCKETBASE_APP_USERS_COLLECTION} (username) WHERE username != ''`],
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    return true;
  }
  const fields = collection.fields || collection.schema || [];
  const existingNames = new Set(fields.map((field) => field.name));
  const missingFields = [
    pocketBaseField("username", "text"),
    pocketBaseField("verified", "bool"),
    pocketBaseField("pb_auth_id", "text"),
    pocketBaseField("verification_sent_at", "text"),
    pocketBaseField("approval_status", "text"),
  ].filter((field) => !existingNames.has(field.name));
  const usernameIndex = `CREATE UNIQUE INDEX idx_app_users_username ON ${POCKETBASE_APP_USERS_COLLECTION} (username) WHERE username != ''`;
  const indexes = collection.indexes || [];
  if (missingFields.length || !indexes.some((index) => index.includes("idx_app_users_username"))) {
    await pb.collections.update(collection.id, {
      fields: [...fields, ...missingFields],
      indexes: indexes.some((index) => index.includes("idx_app_users_username")) ? indexes : [...indexes, usernameIndex],
    });
  }
  return true;
}

function recordToUser(record) {
  return {
    id: record.local_id || record.id,
    name: record.name,
    username: record.username || "",
    email: record.email,
    role: record.role,
    active: record.active !== false,
    verified: record.verified === true,
    pb_auth_id: record.pb_auth_id,
    verification_sent_at: record.verification_sent_at,
    approval_status: record.approval_status,
    password_hash: record.password_hash,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

async function readUsersFromPocketBase() {
  if (!pb) throw new Error("PocketBase belum dikonfigurasi.");
  await ensureAppUsersCollection();
  const records = await pb.collection(POCKETBASE_APP_USERS_COLLECTION).getFullList({ sort: "email" });
  return records.map(recordToUser);
}

async function saveUserToPocketBase(user) {
  if (!pb) throw new Error("PocketBase belum dikonfigurasi.");
  await ensureAppUsersCollection();
  const records = await pb.collection(POCKETBASE_APP_USERS_COLLECTION).getFullList();
  const existing = records.find((record) => (record.local_id || record.id) === user.id);
  const body = {
    local_id: user.id,
    name: user.name,
    username: user.username || "",
    email: user.email,
    role: user.role,
    active: user.active !== false,
    verified: user.verified === true,
    pb_auth_id: user.pb_auth_id || "",
    verification_sent_at: user.verification_sent_at || "",
    approval_status: user.approval_status || "",
    password_hash: user.password_hash,
    created_at: user.created_at,
    updated_at: user.updated_at,
  };
  if (existing) await pb.collection(POCKETBASE_APP_USERS_COLLECTION).update(existing.id, body);
  else await pb.collection(POCKETBASE_APP_USERS_COLLECTION).create(body);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 120000, 32, "sha256").toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const candidate = hashPassword(password, salt).split(":")[1];
  if (candidate.length !== hash.length) return false;
  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(hash));
}

async function readUsers() {
  return readUsersFromPocketBase();
}

function verificationWebsiteUrl() {
  const configured = process.env.APP_PUBLIC_URL || process.env.POCKETBASE_PUBLIC_URL || "";
  let url;
  try {
    url = new URL(configured);
  } catch {
    throw new Error("APP_PUBLIC_URL atau POCKETBASE_PUBLIC_URL harus berisi URL publik website.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("URL publik website tidak valid.");
  }
  if (process.env.NODE_ENV === "production" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("APP_PUBLIC_URL harus dapat diakses dari perangkat pengguna.");
  }
  if (!process.env.APP_PUBLIC_URL) url.pathname = url.pathname.replace(/\/pb\/?$/, "/");
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/?$/, "/");
}

let verificationSchemaPromise = null;
async function ensureVerificationCollection() {
  if (!verificationSchemaPromise) {
    verificationSchemaPromise = ensureVerificationCollectionOnce().finally(() => { verificationSchemaPromise = null; });
  }
  return verificationSchemaPromise;
}

async function ensureVerificationCollectionOnce() {
  await ensurePocketBaseAuth();
  const link = `${verificationWebsiteUrl()}#verify-email={TOKEN}`;
  const template = {
    subject: "Verifikasi email engineeringTus",
    body: `<p>Terima kasih telah mendaftar.</p><p><a href="${link}">Verifikasi email</a></p><p>Jika Anda tidak mendaftar, abaikan email ini.</p>`,
  };
  let collection;
  try {
    collection = await pb.collections.getOne(VERIFICATION_COLLECTION);
  } catch (error) {
    if (error?.status !== 404) throw error;
    return pb.collections.create({
      name: VERIFICATION_COLLECTION,
      type: "auth",
      listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null,
      verificationTemplate: template,
    });
  }
  if (collection.type !== "auth") throw new Error("Koleksi verifikasi PocketBase bukan koleksi auth.");
  if (collection.verificationTemplate?.body !== template.body || collection.verificationTemplate?.subject !== template.subject) {
    return pb.collections.update(collection.id, { verificationTemplate: template });
  }
  return collection;
}

async function createVerificationRecord(email) {
  await ensureVerificationCollection();
  const password = crypto.randomBytes(32).toString("base64url");
  return pb.collection(VERIFICATION_COLLECTION).create({ email, password, passwordConfirm: password });
}

async function sendVerification(email) {
  await ensureVerificationCollection();
  await publicPb.collection(VERIFICATION_COLLECTION).requestVerification(email);
}

async function linkVerification(user) {
  const record = await createVerificationRecord(user.email);
  try {
    await saveUserToPocketBase({
      ...user,
      pb_auth_id: record.id,
      active: true,
      verified: false,
      approval_status: "pending_verification",
      updated_at: new Date().toISOString(),
    });
  } catch (error) {
    if (error?.status === 400) {
      try {
        await pb.collection(VERIFICATION_COLLECTION).delete(record.id);
      } catch (cleanupError) {
        console.error("[auth] gagal membersihkan akun verifikasi:", cleanupError.message);
      }
    } else {
      console.error("[auth] status penyimpanan akun tidak dapat dipastikan; akun verifikasi dipertahankan.");
    }
    throw error;
  }
}

export async function confirmEmailVerification(token) {
  if (typeof token !== "string" || !token || token.length > 4096) throw new AuthInputError("Tautan verifikasi tidak valid.");
  if (!publicPb) throw new Error("PocketBase belum dikonfigurasi.");
  try {
    await publicPb.collection(VERIFICATION_COLLECTION).confirmVerification(token);
  } catch (error) {
    if (error?.status === 400) throw new AuthInputError("Tautan verifikasi tidak valid atau sudah kedaluwarsa.");
    throw error;
  }
}

export async function authenticateUser(identity, password) {
  const users = await readUsers();
  const normalized = String(identity || "").trim().toLowerCase();
  const user = users.find((item) => item.email.toLowerCase() === normalized || (item.username && item.username === normalized));
  if (!user || !verifyPassword(password, user.password_hash)) return null;
  if (!user.pb_auth_id && user.approval_status === "pending") {
    await linkVerification(user);
    await sendVerification(user.email);
    throw new Error("email_verification_sent");
  }
  if (user.active === false) return null;
  if (user.pb_auth_id) {
    const verification = await pb.collection(VERIFICATION_COLLECTION).getOne(user.pb_auth_id);
    if (verification.email?.toLowerCase() !== user.email.toLowerCase() || verification.verified !== true) {
      throw new Error("email_unverified");
    }
    if (!user.verified || user.approval_status !== "approved") {
      const records = await pb.collection(POCKETBASE_APP_USERS_COLLECTION).getFullList();
      const record = records.find((item) => (item.local_id || item.id) === user.id);
      if (!record) throw new Error("Akun tidak ditemukan.");
      await pb.collection(POCKETBASE_APP_USERS_COLLECTION).update(record.id, {
        verified: true,
        approval_status: "approved",
      });
    }
    return publicUser({ ...user, verified: true, approval_status: "approved" });
  }
  return publicUser(user);
}

export async function resendEmailVerification(identity, password) {
  const users = await readUsers();
  const normalized = String(identity || "").trim().toLowerCase();
  const user = users.find((item) => item.email.toLowerCase() === normalized || (item.username && item.username === normalized));
  if (!user || !verifyPassword(password, user.password_hash)) throw new Error("invalid_credentials");
  if (user.active === false && user.approval_status !== "pending") throw new Error("Akun tidak aktif.");
  if (!user.pb_auth_id) {
    if (user.approval_status !== "pending") throw new Error("Akun tidak memerlukan verifikasi email.");
    await linkVerification(user);
  } else {
    const record = await pb.collection(VERIFICATION_COLLECTION).getOne(user.pb_auth_id);
    if (record.email?.toLowerCase() !== user.email.toLowerCase()) throw new Error("Alamat email verifikasi tidak sesuai.");
    if (record.verified) throw new Error("Email sudah diverifikasi.");
  }
  await sendVerification(user.email);
}

export async function authStatus() {
  const users = await readUsers();
  return {
    has_users: users.length > 0,
    setup_required: users.length === 0,
  };
}

export async function setupInitialAdmin(input) {
  const users = await readUsers();
  if (users.length > 0) throw new Error("setup sudah selesai");

  const email = String(input.email || "").trim().toLowerCase();
  const password = String(input.password || "");
  if (!email || !email.includes("@")) throw new Error("email admin tidak valid");
  if (password.length < 6) throw new Error("password admin minimal 6 karakter");

  const now = new Date().toISOString();
  const user = {
    id: crypto.randomUUID(),
    name: String(input.name || "Administrator").trim(),
    email,
    role: "admin",
    active: true,
    verified: true,
    password_hash: hashPassword(password),
    created_at: now,
    updated_at: now,
  };
  await saveUserToPocketBase(user);
  return publicUser(user);
}

export async function listUsers() {
  return (await readUsers()).map(publicUser);
}

export function validateRegistrationInput(input) {
  const username = String(input.username || "").trim().toLowerCase();
  const email = String(input.email || "").trim().toLowerCase();
  const name = String(input.name || "").trim();
  const password = String(input.password || "");
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username)) throw new AuthInputError("Username harus 3–30 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new AuthInputError("Email tidak valid.");
  if (name.length < 2 || name.length > 100) throw new AuthInputError("Nama harus 2–100 karakter.");
  if (password.length < 8 || password.length > 256) throw new AuthInputError("Password harus 8–256 karakter.");
  return { username, email, name, password };
}

export async function registerUser(input) {
  const { username, email, name, password } = validateRegistrationInput(input);
  const users = await readUsers();
  if (users.some((user) => user.email.toLowerCase() === email)) throw new AuthInputError("Email sudah digunakan.");
  if (users.some((user) => user.username === username)) throw new AuthInputError("Username sudah digunakan.");
  const now = new Date().toISOString();
  const user = {
    id: crypto.randomUUID(), name, username, email, role: "user", active: true,
    verified: false, approval_status: "pending_verification", password_hash: hashPassword(password),
    created_at: now, updated_at: now,
  };
  await linkVerification(user);
  try {
    await sendVerification(email);
    return { user: publicUser(user), verificationRequested: true };
  } catch (error) {
    console.error("[auth] permintaan email verifikasi gagal:", error.message);
    return { user: publicUser(user), verificationRequested: false };
  }
}

export async function createUser(input) {
  const users = await readUsers();
  const email = String(input.email || "").trim().toLowerCase();
  const password = String(input.password || "");
  if (!email || !email.includes("@")) throw new Error("email tidak valid");
  if (password.length < 4) throw new Error("password minimal 4 karakter");
  if (users.some((user) => user.email.toLowerCase() === email)) throw new Error("email sudah digunakan");

  const now = new Date().toISOString();
  const pending = input.pending === true && input.role !== "admin";
  const user = {
    id: crypto.randomUUID(),
    name: String(input.name || email.split("@")[0]).trim(),
    email,
    role: input.role === "admin" ? "admin" : "user",
    active: pending ? false : input.active !== false,
    approval_status: pending ? "pending" : "approved",
    verified: true,
    password_hash: hashPassword(password),
    created_at: now,
    updated_at: now,
  };
  users.push(user);
  await saveUserToPocketBase(user);
  return publicUser(user);
}

export async function updateUser(id, input) {
  const users = await readUsers();
  const index = users.findIndex((user) => user.id === id);
  if (index < 0) throw new Error("user tidak ditemukan");

  const next = { ...users[index] };
  if (input.name != null) next.name = String(input.name).trim();
  if (input.email != null) {
    const email = String(input.email).trim().toLowerCase();
    if (next.pb_auth_id && email !== next.email.toLowerCase()) throw new Error("Email akun terverifikasi tidak dapat diubah dari dashboard.");
    if (!email || !email.includes("@")) throw new Error("email tidak valid");
    if (users.some((user) => user.id !== id && user.email.toLowerCase() === email)) throw new Error("email sudah digunakan");
    next.email = email;
  }
  if (input.role != null) next.role = input.role === "admin" ? "admin" : "user";
  if (input.active != null) {
    if (next.approval_status === "pending" && !next.pb_auth_id && input.active) {
      throw new Error("Akun harus memverifikasi email sebelum diaktifkan.");
    }
    next.active = Boolean(input.active);
    if (next.active && (!next.pb_auth_id || next.verified)) next.approval_status = "approved";
  }
  if (input.password) {
    if (String(input.password).length < 4) throw new Error("password minimal 4 karakter");
    next.password_hash = hashPassword(input.password);
  }
  next.updated_at = new Date().toISOString();
  users[index] = next;
  await saveUserToPocketBase(next);
  return publicUser(next);
}

export async function deleteUser(id) {
  const users = await readUsers();
  const user = users.find((item) => item.id === id);
  if (!user) throw new Error("user tidak ditemukan");
  if (users.filter((item) => item.role === "admin" && item.active !== false).length <= 1 && user.role === "admin") {
    throw new Error("minimal harus ada satu admin aktif");
  }
  const records = await pb.collection(POCKETBASE_APP_USERS_COLLECTION).getFullList();
  const record = records.find((item) => (item.local_id || item.id) === id);
  if (!record) throw new Error("user tidak ditemukan");
  if (user.pb_auth_id) {
    try {
      await pb.collection(VERIFICATION_COLLECTION).delete(user.pb_auth_id);
    } catch (error) {
      if (error?.status !== 404) throw error;
    }
  }
  await pb.collection(POCKETBASE_APP_USERS_COLLECTION).delete(record.id);
  return { ok: true };
}

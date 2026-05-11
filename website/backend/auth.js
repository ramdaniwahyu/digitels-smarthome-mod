import "./env.js";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import PocketBase from "pocketbase";

const DEFAULT_SECRET = "engineeringTus-dev-secret-change-me";
const DATA_DIR = new URL("./data/", import.meta.url);
const USERS_FILE = new URL("./data/users.json", import.meta.url);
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
const pb = POCKETBASE_URL ? new PocketBase(POCKETBASE_URL) : null;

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
    email: user.email,
    role: user.role,
    active: user.active !== false,
    verified: user.verified === true,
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
  if (!pb) return false;
  pb.autoCancellation(false);
  if (pb.authStore.isValid || !POCKETBASE_EMAIL || !POCKETBASE_PASSWORD) return true;
  const authCollections = [POCKETBASE_AUTH_COLLECTION, "_superusers"].filter((value, index, items) => value && items.indexOf(value) === index);
  let lastError = null;
  for (const collectionName of authCollections) {
    try {
      await pb.collection(collectionName).authWithPassword(POCKETBASE_EMAIL, POCKETBASE_PASSWORD);
      return true;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("PocketBase auth gagal");
}

async function ensureAppUsersCollection() {
  if (!pb) return false;
  await ensurePocketBaseAuth();
  try {
    const collection = await pb.collections.getOne(POCKETBASE_APP_USERS_COLLECTION);
    const fields = collection.fields || collection.schema || [];
    const existingNames = new Set(fields.map((field) => field.name));
    const missingFields = [
      pocketBaseField("verified", "bool"),
      pocketBaseField("pb_auth_id", "text"),
      pocketBaseField("verification_sent_at", "text"),
    ].filter((field) => !existingNames.has(field.name));
    if (missingFields.length) {
      await pb.collections.update(collection.id, { fields: [...fields, ...missingFields] });
    }
  } catch {
    await pb.collections.create({
      name: POCKETBASE_APP_USERS_COLLECTION,
      type: "base",
      system: false,
      fields: [
        pocketBaseField("local_id", "text"),
        pocketBaseField("name", "text"),
        pocketBaseField("email", "text"),
        pocketBaseField("role", "text"),
        pocketBaseField("active", "bool"),
        pocketBaseField("verified", "bool"),
        pocketBaseField("pb_auth_id", "text"),
        pocketBaseField("verification_sent_at", "text"),
        pocketBaseField("password_hash", "text"),
        pocketBaseField("created_at", "text"),
        pocketBaseField("updated_at", "text"),
      ],
      indexes: [],
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
  }
  return true;
}

function pbString(value = "") {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function findPocketBaseAuthUser(email) {
  if (!pb) return null;
  await ensurePocketBaseAuth();
  try {
    return await pb.collection(POCKETBASE_AUTH_COLLECTION).getFirstListItem(`email="${pbString(email)}"`);
  } catch {
    return null;
  }
}

async function ensurePocketBaseAuthUser(user, password) {
  if (!pb) return null;
  await ensurePocketBaseAuth();
  const existing = await findPocketBaseAuthUser(user.email);
  if (existing) return existing;
  return pb.collection(POCKETBASE_AUTH_COLLECTION).create({
    email: user.email,
    emailVisibility: true,
    password,
    passwordConfirm: password,
    name: user.name,
  });
}

async function requestPocketBaseEmailVerification(email) {
  if (!pb) return false;
  await ensurePocketBaseAuth();
  await pb.collection(POCKETBASE_AUTH_COLLECTION).requestVerification(email);
  return true;
}

async function pocketBaseEmailVerified(email) {
  const record = await findPocketBaseAuthUser(email);
  return record ? record.verified === true : false;
}

function recordToUser(record) {
  return {
    id: record.local_id || record.id,
    name: record.name,
    email: record.email,
    role: record.role,
    active: record.active !== false,
    verified: record.verified === true,
    pb_auth_id: record.pb_auth_id,
    verification_sent_at: record.verification_sent_at,
    password_hash: record.password_hash,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

async function readUsersFromPocketBase() {
  if (!pb) return null;
  await ensureAppUsersCollection();
  const records = await pb.collection(POCKETBASE_APP_USERS_COLLECTION).getFullList({ sort: "email" });
  return records.map(recordToUser);
}

async function syncUsersToPocketBase(users) {
  if (!pb) return;
  await ensureAppUsersCollection();
  const records = await pb.collection(POCKETBASE_APP_USERS_COLLECTION).getFullList();
  const existingByLocalId = new Map(records.map((record) => [record.local_id || record.id, record]));
  const nextIds = new Set(users.map((user) => user.id));

  for (const user of users) {
    const body = {
      local_id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      active: user.active !== false,
      verified: user.verified === true,
      pb_auth_id: user.pb_auth_id || "",
      verification_sent_at: user.verification_sent_at || "",
      password_hash: user.password_hash,
      created_at: user.created_at,
      updated_at: user.updated_at,
    };
    const existing = existingByLocalId.get(user.id);
    if (existing) await pb.collection(POCKETBASE_APP_USERS_COLLECTION).update(existing.id, body);
    else await pb.collection(POCKETBASE_APP_USERS_COLLECTION).create(body);
  }

  for (const record of records) {
    const localId = record.local_id || record.id;
    if (!nextIds.has(localId)) await pb.collection(POCKETBASE_APP_USERS_COLLECTION).delete(record.id);
  }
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
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const users = await readUsersFromPocketBase();
    if (users?.length) {
      await fs.writeFile(USERS_FILE, JSON.stringify(users, null, 2));
      return users;
    }
  } catch (error) {
    console.warn(`[auth] PocketBase users unavailable, using local cache: ${error.message}`);
  }
  try {
    const users = JSON.parse(await fs.readFile(USERS_FILE, "utf8"));
    if (Array.isArray(users)) {
      const legacyDefault =
        users.length === 1 &&
        users[0]?.email === "admin@engineeringtus.local" &&
        users[0]?.role === "admin" &&
        verifyPassword("admin", users[0]?.password_hash);
      if (legacyDefault) {
        await writeUsers([]);
        return [];
      }
      if (pb && users.length) {
        await syncUsersToPocketBase(users).catch((error) => {
          console.warn(`[auth] PocketBase users migration failed: ${error.message}`);
        });
      }
      return users;
    }
  } catch {
    return [];
  }
  return [];
}

async function writeUsers(users) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(USERS_FILE, JSON.stringify(users, null, 2));
  try {
    await syncUsersToPocketBase(users);
  } catch (error) {
    console.warn(`[auth] PocketBase users sync failed, local cache kept: ${error.message}`);
  }
}

export async function authenticateUser(email, password) {
  const users = await readUsers();
  const user = users.find((item) => item.email.toLowerCase() === String(email || "").toLowerCase());
  if (!user || user.active === false || !verifyPassword(password, user.password_hash)) return null;
  if (user.role !== "admin" && pb) {
    let authUser = await findPocketBaseAuthUser(user.email);
    if (!authUser) {
      authUser = await ensurePocketBaseAuthUser(user, password);
      await requestPocketBaseEmailVerification(user.email);
      user.pb_auth_id = authUser?.id || "";
      user.verification_sent_at = new Date().toISOString();
      await writeUsers(users);
      throw new Error("email_verification_sent");
    }
    const verified = authUser.verified === true;
    if (!verified) {
      await requestPocketBaseEmailVerification(user.email).catch(() => false);
      user.pb_auth_id = authUser.id;
      user.verification_sent_at = new Date().toISOString();
      await writeUsers(users);
      throw new Error("email_not_verified");
    }
    if (user.verified !== true) {
      user.verified = true;
      user.updated_at = new Date().toISOString();
      await writeUsers(users);
    }
  }
  return publicUser(user);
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
  await writeUsers([user]);
  return publicUser(user);
}

export async function listUsers() {
  return (await readUsers()).map(publicUser);
}

export async function createUser(input) {
  const users = await readUsers();
  const email = String(input.email || "").trim().toLowerCase();
  const password = String(input.password || "");
  if (!email || !email.includes("@")) throw new Error("email tidak valid");
  if (password.length < 4) throw new Error("password minimal 4 karakter");
  if (users.some((user) => user.email.toLowerCase() === email)) throw new Error("email sudah digunakan");

  const now = new Date().toISOString();
  const user = {
    id: crypto.randomUUID(),
    name: String(input.name || email.split("@")[0]).trim(),
    email,
    role: input.role === "admin" ? "admin" : "user",
    active: input.active !== false,
    verified: input.role === "admin",
    password_hash: hashPassword(password),
    created_at: now,
    updated_at: now,
  };
  if (user.role !== "admin" && pb) {
    const authUser = await ensurePocketBaseAuthUser(user, password);
    user.pb_auth_id = authUser?.id || "";
    user.verified = authUser?.verified === true;
    if (!user.verified) {
      await requestPocketBaseEmailVerification(user.email);
      user.verification_sent_at = now;
    }
  }
  users.push(user);
  await writeUsers(users);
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
    if (!email || !email.includes("@")) throw new Error("email tidak valid");
    if (users.some((user) => user.id !== id && user.email.toLowerCase() === email)) throw new Error("email sudah digunakan");
    next.email = email;
  }
  if (input.role != null) next.role = input.role === "admin" ? "admin" : "user";
  if (input.active != null) next.active = Boolean(input.active);
  if (input.password) {
    if (String(input.password).length < 4) throw new Error("password minimal 4 karakter");
    next.password_hash = hashPassword(input.password);
  }
  next.updated_at = new Date().toISOString();
  users[index] = next;
  await writeUsers(users);
  return publicUser(next);
}

export async function deleteUser(id) {
  const users = await readUsers();
  const user = users.find((item) => item.id === id);
  if (!user) throw new Error("user tidak ditemukan");
  if (users.filter((item) => item.role === "admin" && item.active !== false).length <= 1 && user.role === "admin") {
    throw new Error("minimal harus ada satu admin aktif");
  }
  await writeUsers(users.filter((item) => item.id !== id));
  return { ok: true };
}

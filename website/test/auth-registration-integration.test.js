import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import PocketBase from "pocketbase";

// Opt in only with a disposable local PocketBase and the SMTP capture fixture.
const enabled = process.env.AUTH_TEST_INTEGRATION === "1";

test("registrasi, email, dan migrasi akun pending pada PocketBase terisolasi", { skip: !enabled }, async () => {
  const url = new URL(process.env.AUTH_TEST_POCKETBASE_URL || "");
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "Gunakan PocketBase lokal terisolasi.");
  assert.ok(process.env.AUTH_TEST_SMTP_CONTAINER, "SMTP penangkap email uji diperlukan.");
  assert.ok(process.env.AUTH_TEST_POCKETBASE_EMAIL && process.env.AUTH_TEST_POCKETBASE_PASSWORD, "Kredensial PocketBase uji diperlukan.");
  process.env.POCKETBASE_URL = url.toString();
  process.env.POCKETBASE_EMAIL = process.env.AUTH_TEST_POCKETBASE_EMAIL;
  process.env.POCKETBASE_PASSWORD = process.env.AUTH_TEST_POCKETBASE_PASSWORD;
  process.env.APP_PUBLIC_URL = "http://localhost:5173";
  const auth = await import("../backend/auth.js");
  const pb = new PocketBase(url.toString());
  await pb.collection("_superusers").authWithPassword(process.env.POCKETBASE_EMAIL, process.env.POCKETBASE_PASSWORD);
  const suffix = randomBytes(5).toString("hex");
  const username = `uji${suffix}`;
  const email = `${username}@example.com`;
  const password = "password-ujicoba";
  const ids = [];

  async function tokenFor(recipient) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const logs = execFileSync("docker", ["logs", process.env.AUTH_TEST_SMTP_CONTAINER], { encoding: "utf8" });
      const messages = logs.split("\n").filter((line) => line.startsWith("MESSAGE "))
        .map((line) => Buffer.from(line.slice(8), "base64").toString("utf8"))
        .map((message) => message.replace(/=\r?\n/g, "").replace(/=3D/g, "="));
      const message = messages.reverse().find((item) => item.includes(recipient));
      const token = message?.match(/#verify-email=([A-Za-z0-9._-]+)/)?.[1];
      if (token) return token;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Email verifikasi harus berisi tautan.");
  }

  try {
    const result = await auth.registerUser({ name: "User Uji", username, email, password });
    ids.push(result.user.id);
    assert.equal(result.verificationRequested, true);
    await assert.rejects(auth.authenticateUser(username, password), /email_unverified/);
    await auth.updateUser(result.user.id, { active: true });
    await assert.rejects(auth.authenticateUser(username, password), /email_unverified/);
    await assert.rejects(auth.updateUser(result.user.id, { email: "other@example.com" }), /tidak dapat diubah/);
    await assert.rejects(auth.resendEmailVerification(username, "password-salah"), /invalid_credentials/);
    await auth.resendEmailVerification(username, password);
    await assert.rejects(auth.registerUser({ name: "User Lain", username, email: `other${email}`, password }), /Username sudah digunakan/);
    const token = await tokenFor(email);
    await assert.rejects(auth.confirmEmailVerification(`${token}invalid`), /tidak valid/);
    await auth.confirmEmailVerification(token);
    assert.equal((await auth.authenticateUser(username, password)).verified, true);
    assert.equal((await auth.authenticateUser(email, password)).username, username);

    const oldEmail = `lama${email}`;
    const pending = await auth.createUser({ name: "User Lama", email: oldEmail, password, pending: true });
    ids.push(pending.id);
    await assert.rejects(auth.updateUser(pending.id, { active: true }), /harus memverifikasi/);
    await assert.rejects(auth.authenticateUser(oldEmail, password), /email_verification_sent/);
    await assert.rejects(auth.authenticateUser(oldEmail, password), /email_unverified/);
    await auth.confirmEmailVerification(await tokenFor(oldEmail));
    assert.equal((await auth.authenticateUser(oldEmail, password)).verified, true);
    await auth.updateUser(pending.id, { active: false });
    assert.equal(await auth.authenticateUser(oldEmail, password), null);

    const activeEmail = `aktif${email}`;
    const active = await auth.createUser({ name: "User Aktif", email: activeEmail, password });
    ids.push(active.id);
    assert.equal((await auth.authenticateUser(activeEmail, password)).id, active.id);

    const raceUsername = `race${suffix}`;
    const raceEmails = [`${raceUsername}1@example.com`, `${raceUsername}2@example.com`];
    const race = await Promise.allSettled(raceEmails.map((raceEmail) =>
      auth.registerUser({ name: "User Uji", username: raceUsername, email: raceEmail, password }),
    ));
    const created = race.filter((result) => result.status === "fulfilled");
    for (const result of created) ids.push(result.value.user.id);
    assert.equal(created.length, 1);
    const verificationRecords = await pb.collection("app_user_verifications").getFullList();
    assert.equal(verificationRecords.filter((record) => raceEmails.includes(record.email)).length, 1);
  } finally {
    for (const id of ids) await auth.deleteUser(id);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { validateRegistrationInput } from "../backend/auth.js";

test("registrasi menormalkan username dan email tanpa mengubah password", () => {
  const result = validateRegistrationInput({
    name: "  Budi Santoso  ",
    username: " Budi.01 ",
    email: " BUDI@Example.com ",
    password: "pass word",
  });
  assert.deepEqual(result, {
    name: "Budi Santoso",
    username: "budi.01",
    email: "budi@example.com",
    password: "pass word",
  });
});

test("registrasi menolak username, email, nama, dan password yang tidak valid", () => {
  const valid = { name: "Budi", username: "budi", email: "budi@example.com", password: "password" };
  for (const username of ["ab", "bad name", ".nama", "x".repeat(31)]) {
    assert.throws(() => validateRegistrationInput({ ...valid, username }), /Username/);
  }
  assert.throws(() => validateRegistrationInput({ ...valid, email: "not-an-email" }), /Email/);
  assert.throws(() => validateRegistrationInput({ ...valid, name: " " }), /Nama/);
  assert.throws(() => validateRegistrationInput({ ...valid, password: "short" }), /Password/);
});

export function configurePocketBaseAuth(pb, { email, password, collection, logger = console }) {
  const collections = [...new Set([collection, "_superusers"].filter(Boolean))];
  const configured = Boolean(email && password);
  const originalSend = pb.send.bind(pb);
  const forbiddenUntil = new Map();
  let loginPromise = null;
  let generation = 0;

  pb.autoCancellation(false);

  async function ensureAuth() {
    if (loginPromise) return loginPromise;
    if (pb.authStore.isValid || !configured) return true;

    loginPromise = (async () => {
      let lastError;
      for (const name of collections) {
        try {
          await pb.collection(name).authWithPassword(email, password);
          generation += 1;
          logger.info?.("[pocketbase] Autentikasi berhasil diperbarui.");
          return true;
        } catch (error) {
          lastError = error;
        }
      }
      logger.error?.("[pocketbase] Autentikasi gagal; permintaan berikutnya akan mencoba lagi:", lastError?.message);
      throw lastError || new Error("PocketBase auth gagal");
    })();
    try {
      return await loginPromise;
    } finally {
      loginPromise = null;
    }
  }

  pb.send = async (path, options = {}) => {
    if (String(path).includes("/auth-with-password")) return originalSend(path, options);
    const headers = options.headers || {};
    const explicitAuthorization = Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
    if (explicitAuthorization) return originalSend(path, options);

    await ensureAuth();
    const requestGeneration = generation;
    const hadToken = Boolean(pb.authStore.token);
    const requestKey = `${options.method || "GET"}:${path}`;
    try {
      const result = await originalSend(path, options);
      forbiddenUntil.delete(requestKey);
      return result;
    } catch (error) {
      if (!configured || !hadToken || ![401, 403].includes(error?.status) ||
          (error.status === 403 && (forbiddenUntil.get(requestKey) || 0) > Date.now())) {
        throw error;
      }
      if (loginPromise) await loginPromise;
      if (generation === requestGeneration) {
        pb.authStore.clear();
        await ensureAuth();
      }
      try {
        const result = await originalSend(path, options);
        forbiddenUntil.delete(requestKey);
        return result;
      } catch (retryError) {
        if (retryError?.status === 403) {
          const now = Date.now();
          for (const [key, expiresAt] of forbiddenUntil) {
            if (expiresAt <= now) forbiddenUntil.delete(key);
          }
          forbiddenUntil.set(requestKey, now + 30_000);
        }
        throw retryError;
      }
    }
  };

  return ensureAuth;
}

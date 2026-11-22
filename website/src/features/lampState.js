// Terapkan katalog lampu aktual dari PocketBase.
export function mergeBackendLamps(backendLamps = []) {
  if (!Array.isArray(backendLamps)) return [];
  if (!backendLamps.length) return [];

  const lampsById = new Map(backendLamps
    .map((lamp) => [Number(lamp.id), lamp])
    .filter(([id]) => Number.isInteger(id) && id >= 0));
  return [...lampsById.entries()]
    .map(([id, backend]) => {
      return {
        id,
        name: backend.name || "",
        alias: backend.alias || "",
        group: Number(backend.group ?? 0),
        order: Number(backend.order ?? id),
        assigned: Boolean(backend.assigned ?? false),
        // backend bisa mengirim "state" (katalog) atau "value" (update per lampu)
        value: Number(backend.value ?? backend.state ?? 0),
        role: backend.role || "",
        node: Number(backend.node ?? 0),
        pin: Number(backend.pin ?? 0),
      };
    })
    .sort((a, b) => (a.group - b.group) || (Number(a.order ?? a.id) - Number(b.order ?? b.id)) || (a.id - b.id));
}

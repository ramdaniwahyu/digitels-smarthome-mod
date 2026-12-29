// Export/import satu collection PocketBase (data record) sebagai JSON.
//   Export: node backend/pb-collection.mjs export <collection> > data.json
//   Import: node backend/pb-collection.mjs import <collection> < data.json
// Import memakai id asli record, jadi menjalankannya ulang memperbarui record yang sama (tidak duplikat).
// Collection tujuan harus sudah ada (buat/import skemanya dulu lewat Admin UI > Settings > Import collections).
import PocketBase from "pocketbase";

const [mode, collection] = process.argv.slice(2);
if (!["export", "import"].includes(mode) || !collection) {
  console.error("Usage: node backend/pb-collection.mjs <export|import> <collection>");
  process.exit(1);
}

const pb = new PocketBase(process.env.POCKETBASE_URL);
await pb.collection("_superusers").authWithPassword(process.env.POCKETBASE_EMAIL, process.env.POCKETBASE_PASSWORD);

if (mode === "export") {
  const records = await pb.collection(collection).getFullList({ batch: 500 });
  process.stdout.write(JSON.stringify(records, null, 2));
} else {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const records = JSON.parse(input.replace(/^\uFEFF/, ""));
  let created = 0;
  let updated = 0;
  for (const { collectionId, collectionName, expand, created: _c, updated: _u, ...data } of records) {
    const exists = await pb.collection(collection).getOne(data.id).catch(() => null);
    if (exists) {
      await pb.collection(collection).update(data.id, data);
      updated += 1;
    } else {
      await pb.collection(collection).create(data);
      created += 1;
    }
  }
  console.error(JSON.stringify({ total: records.length, created, updated }));
}

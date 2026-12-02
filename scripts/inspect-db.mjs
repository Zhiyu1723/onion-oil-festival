import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync("apps/api/data/lost-and-found.sqlite", {
  readOnly: true
});

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all()
  .map((row) => row.name);

console.log("tables:", tables.join(", "));
console.log("users:", db.prepare("SELECT COUNT(*) c FROM users").get().c);
console.log("sessions:", db.prepare("SELECT COUNT(*) c FROM sessions").get().c);
console.log("items:", db.prepare("SELECT COUNT(*) c FROM items").get().c);
console.log("claims:", db.prepare("SELECT COUNT(*) c FROM claims").get().c);
console.log(
  "session sample:",
  JSON.stringify(
    db.prepare("SELECT expires_at, last_seen_at FROM sessions LIMIT 1").get()
  )
);
console.log(
  "public/open items:",
  db
    .prepare("SELECT status, COUNT(*) c FROM items GROUP BY status")
    .all()
    .map((row) => `${row.status}=${row.c}`)
    .join(" ")
);

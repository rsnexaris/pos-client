"use strict";

const { writeFileSync } = require("node:fs");
const Database = require("better-sqlite3");

// Strapi runs user migrations BEFORE it synchronizes its tables. Stage only
// verified records so that bootstrap can import them in a single transaction.
module.exports = {
  async up(trx, db) {
    if (!(await trx.schema.hasTable("dishes"))) return;
    const filename = db.config.connection.connection.filename;
    const source = new Database(filename, { readonly: true });
    try {
      writeFileSync(
        filename + ".pre-normalization-" + Date.now() + ".bak",
        source.serialize(),
        { mode: 0o600, flag: "wx" },
      );
    } finally {
      source.close();
    }
    const dishes = await trx("dishes");
    const codes = new Set(["aisirveg", "coastal24"]);
    if (await trx.schema.hasTable("outlets")) {
      for (const row of await trx("outlets")) codes.add(row.code);
    }
    const names = new Set();
    const requests = new Set();
    const byId = new Map(dishes.map((d) => [d.id, d]));
    for (const d of dishes) {
      const key = JSON.stringify([d.outlet, d.title]);
      if (
        names.has(key) ||
        !codes.has(d.outlet) ||
        !d.category?.trim() ||
        !d.station?.trim() ||
        !d.title?.trim() ||
        !Number.isSafeInteger(d.price) ||
        d.price < 1 ||
        d.price > 1000000 ||
        ![0, 1].includes(d.available)
      )
        throw Error("Invalid legacy dish " + d.id);
      names.add(key);
    }
    for (const t of await trx("tickets")) {
      const lines = JSON.parse(t.lines);
      const [code, role, key, ...extra] = t.request_key.split(":");
      if (
        requests.has(t.request_key) ||
        !t.fingerprint ||
        !codes.has(code) ||
        code !== t.outlet ||
        !["staff", "kiosk"].includes(role) ||
        !key ||
        extra.length ||
        !/^(Takeaway|Table [1-9][0-9]{0,2})$/.test(t.seat) ||
        !["Queued", "Preparing", "Ready", "Served", "Paid"].includes(t.stage) ||
        (t.stage === "Paid") !== (t.paid_at != null) ||
        !Array.isArray(lines) ||
        lines.length < 1 ||
        lines.length > 50 ||
        new Set(lines.map((l) => l.id)).size !== lines.length ||
        lines.some(
          (l) =>
            byId.get(l.id)?.outlet !== t.outlet ||
            !l.station?.trim() ||
            !l.title ||
            !Number.isSafeInteger(l.qty) ||
            l.qty < 1 ||
            l.qty > 99 ||
            !Number.isSafeInteger(l.price) ||
            l.price < 1 ||
            l.price > 1000000,
        ) ||
        lines.reduce((n, l) => n + l.price * l.qty, 0) !== t.total
      )
        throw Error("Cannot reconcile legacy ticket " + t.id);
      requests.add(t.request_key);
    }
    await trx.raw("CREATE TABLE pos_import_dishes AS SELECT * FROM dishes");
    await trx.raw("CREATE TABLE pos_import_tickets AS SELECT * FROM tickets");
  },
};

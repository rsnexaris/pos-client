const test = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const fs = require("node:fs");
const Database = require("better-sqlite3");
const { board, menuQuery } = require("../pos/orders");

test("legacy tickets, payments and menus survive normalization", async (t) => {
  const dir = fs.mkdtempSync(join(require("node:os").tmpdir(), "pos-upgrade-"));
  const filename = join(dir, "test.db");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (process.env.TEST_INSTALLED === "true") {
    const source = new Database(".tmp/pos.db", { readonly: true });
    try {
      fs.writeFileSync(filename, source.serialize(), { mode: 0o600 });
    } finally {
      source.close();
    }
  }
  const db = new Database(filename);
  const hasTable = (name) =>
    !!db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(name);
  const normalized = hasTable("sales_tickets");
  if (!normalized && !hasTable("dishes")) {
    db.exec(`CREATE TABLE dishes(id INTEGER PRIMARY KEY, document_id TEXT, title TEXT, outlet TEXT, category TEXT, station TEXT, price INTEGER, available INTEGER);
      CREATE TABLE tickets(id INTEGER PRIMARY KEY, document_id TEXT, outlet TEXT, request_key TEXT, fingerprint TEXT, seat TEXT, note TEXT, stage TEXT, total INTEGER, paid_at INTEGER, lines TEXT, created_at INTEGER);
      INSERT INTO dishes VALUES(91,'dish91','New name','coastal24','Breakfast','Steam',8500,1);
      INSERT INTO tickets VALUES(73,'ticket73','coastal24','coastal24:staff:key1','sample','Table 7','test','Ready',13000,NULL,
      '[{"id":91,"title":"Idli","price":6500,"qty":2,"station":"Steam"}]',1000000);
      INSERT INTO tickets VALUES(74,'ticket74','coastal24','coastal24:kiosk:key2','sample','Takeaway','','Paid',6500,1600000,
      '[{"id":91,"title":"Idli","price":6500,"qty":1,"station":"Steam"}]',1000000);`);
  }
  const dishes = normalized
    ? []
    : db.prepare("SELECT * FROM dishes ORDER BY id").all();
  const tickets = normalized
    ? []
    : db.prepare("SELECT * FROM tickets ORDER BY id").all();
  const oldDevices =
    normalized && !hasTable("pos_users") && !hasTable("station_devices");
  if (oldDevices) {
    db.exec(
      "CREATE TABLE station_devices(outlet_id INTEGER,station_id INTEGER,label TEXT,digest TEXT)",
    );
    db.prepare(
      "INSERT INTO station_devices SELECT outlet_id,station_id,?,? FROM menu_items LIMIT 1",
    ).run(
      "Migration tablet",
      require("../pos/users").digest("migration-test-token"),
    );
  }
  const oldUser =
    hasTable("pos_users") &&
    !db
      .pragma("table_info(pos_users)")
      .some((c) => c.name === "default_counter");
  if (oldUser) {
    db.exec(
      "INSERT INTO pos_users(document_id,name,persona,active,outlet_id,station_id) SELECT 'oldcountertest','Upgrade counter','Kitchen',1,outlet_id,station_id FROM menu_items LIMIT 1",
    );
    db.exec(
      "INSERT INTO pos_credentials(digest,user_id) VALUES ('oldcountertest',last_insert_rowid())",
    );
  }
  db.close();
  Object.assign(process.env, {
    DATABASE_FILENAME: filename,
    SEED_MENUS: "false",
    STRAPI_TELEMETRY_DISABLED: "true",
    STAFF_KEY: "a",
    KIOSK_KEY: "b",
    AISIR_STAFF_KEY: "c",
    AISIR_KIOSK_KEY: "d",
  });
  const app = require("@strapi/strapi").createStrapi({
    serveAdminPanel: false,
  });
  try {
    await app.load();
    const sql = app.db.connection;
    const types = app.plugin("content-manager").service("content-types");
    const cfg = await types.findConfiguration(
      types.findContentType("api::outlet.outlet"),
    );
    assert.equal(cfg.metadatas.name.edit.editable, true);
    if (oldDevices || oldUser) {
      const user = await sql("pos_credentials as c")
        .join("pos_users as u", "u.id", "c.user_id")
        .where(
          "c.digest",
          oldUser
            ? "oldcountertest"
            : require("../pos/users").digest("migration-test-token"),
        )
        .first();
      assert.equal(user.persona, "Kitchen");
      const migrated = await app.db
        .query("api::pos-user.pos-user")
        .findOne({ where: { id: user.user_id }, populate: ["stations"] });
      assert.equal(migrated.stations.length, 1);
      assert.equal(migrated.defaultCounter, false);
      const config = await types.findConfiguration(
        types.findContentType("api::pos-user.pos-user"),
      );
      for (const field of ["stations", "defaultCounter"])
        assert.ok(config.layouts.edit.flat().some((x) => x.name === field));
    }
    assert.deepEqual(await sql.raw("PRAGMA foreign_key_check"), []);
    assert.equal(
      (await sql.raw("PRAGMA integrity_check"))[0].integrity_check,
      "ok",
    );
    const menus = await sql("menu_items as m")
      .join("outlets as o", "o.id", "m.outlet_id")
      .join("menu_categories as c", "c.id", "m.category_id")
      .join("kitchen_stations as s", "s.id", "m.station_id")
      .select(
        "m.id",
        "m.document_id",
        "m.title",
        "m.price",
        "m.available",
        "o.code as outlet",
        "c.name as category",
        "s.name as station",
      )
      .orderBy("m.id");
    const sales = await sql("sales_tickets");
    if (!normalized) {
      assert.deepEqual(
        menus,
        dishes.map(
          ({
            id,
            document_id,
            title,
            price,
            available,
            outlet,
            category,
            station,
          }) => ({
            id,
            document_id,
            title,
            price,
            available,
            outlet,
            category,
            station,
          }),
        ),
      );
      assert.equal(sales.length, tickets.length);
      assert.equal(await sql.schema.hasTable("pos_import_tickets"), false);
      assert.equal(await sql.schema.hasTable("pos_import_dishes"), false);
      const backupName = fs.readdirSync(dir).find((f) => f.endsWith(".bak"));
      const backup = new Database(join(dir, backupName), { readonly: true });
      assert.equal(backup.pragma("integrity_check", { simple: true }), "ok");
      assert.deepEqual(
        backup.prepare("SELECT * FROM tickets ORDER BY id").all(),
        tickets,
      );
      backup.close();
    }
    for (const outlet of await sql("outlets")) {
      const summary = await board(sql, outlet.id);
      const menu = await menuQuery(sql, outlet.id);
      assert.equal(
        menu.length,
        menus.filter((d) => d.outlet === outlet.code && d.available).length,
      );
      for (const t of tickets.filter(
        (ticket) => ticket.outlet === outlet.code,
      )) {
        const header = sales.find((s) => s.id === t.id);
        assert.equal(header.outlet_id, outlet.id);
        assert.equal(header.document_id, t.document_id);
        assert.equal(header.created_at, t.created_at);
        assert.equal(header.fingerprint, t.fingerprint);
        assert.equal(
          [outlet.code, header.source, header.request_key].join(":"),
          t.request_key,
        );
        const items = await sql("ticket_lines as l")
          .join("kitchen_stations as s", "s.id", "l.station_id")
          .where("l.ticket_id", t.id)
          .orderBy("l.position")
          .select(
            "l.dish_id as id",
            "l.sold_title as title",
            "l.quantity as qty",
            "l.unit_price as price",
            "s.name as station",
          );
        assert.deepEqual(items, JSON.parse(t.lines));
        const order = summary.orders.find((o) => o.id === t.id);
        const payment = await sql("payments")
          .where({ ticket_id: t.id })
          .first();
        if (t.stage === "Paid") {
          assert.equal(order, undefined);
          assert.equal(payment.paid_at, t.paid_at);
          assert.equal(payment.amount, t.total);
        } else {
          assert.equal(payment, undefined);
          assert.equal(order.stage, t.stage);
          assert.equal(order.total, t.total);
          assert.equal(order.seat, t.seat);
          const complete = ["Ready", "Served"].includes(t.stage);
          assert.deepEqual(
            order.lines,
            complete
              ? items.map((line) => ({
                  ...line,
                  prepared: line.qty,
                  stationReady: true,
                }))
              : items,
          );
        }
      }
    }
    console.log(
      "Verified",
      menus.length,
      "menu items and",
      sales.length,
      "tickets on disposable SQLite",
    );
  } finally {
    await app.destroy();
  }
});

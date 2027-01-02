const gross = (n) => n + 2 * Math.round(n / 40);
const test = require("node:test");
const assert = require("node:assert/strict");
const { Duplex } = require("node:stream");
const { createServer } = require("node:http");
const { randomBytes } = require("node:crypto");
const { join } = require("node:path");
const fs = require("node:fs");
const dir = fs.mkdtempSync(join(require("node:os").tmpdir(), "pos-"));
Object.assign(process.env, {
  DATABASE_FILENAME: join(dir, "test.db"),
  SEED_MENUS: "true",
  AISIR_STAFF_KEY: "veg",
  AISIR_KIOSK_KEY: "veg-guest",
  STAFF_KEY: "staff",
  KIOSK_KEY: "guest",
  STRAPI_TELEMETRY_DISABLED: "true",
});
test("staff and kiosk flows through HTTP, Strapi and isolated SQLite", async (t) => {
  const app = require("@strapi/strapi").createStrapi({
    serveAdminPanel: false,
  });
  await app.load();
  app.server.mount();
  t.after(async () => {
    await app.destroy();
    fs.rmSync(dir, { recursive: true });
  });
  const server = createServer(app.server.app.callback());
  // Feed HTTP into Node's parser without binding a TCP port.
  async function request(status, body, path, key = "") {
    const raw = await new Promise((resolve, reject) => {
      let out = "";
      const socket = new Duplex({
        read() {},
        write(chunk, _, done) {
          out += chunk;
          done();
        },
        final(done) {
          resolve(out);
          done();
        },
      });
      socket.on("error", reject);
      server.emit("connection", socket);
      const data = body ? JSON.stringify(body) : "";
      socket.push(
        [
          (body ? "POST" : "GET") + " " + path + " HTTP/1.1",
          "Host: localhost",
          "Authorization: Bearer " + key,
          "Connection: close",
          "Content-Type: application/json",
          "Content-Length: " + Buffer.byteLength(data),
          "",
          data,
        ].join("\r\n"),
      );
    });
    assert.equal(
      Number(raw.split(" ")[1]),
      status,
      path + " returned " + raw.split(" ")[1],
    );
    if (status === 405 || path.startsWith("/office/")) return raw;
    return JSON.parse(raw.split("\r\n\r\n")[1]);
  }
  await t.test("Strapi serves the office bundle", async () => {
    assert.match(
      await request(200, null, "/office/index.html"),
      /Restaurant Office/,
    );
    assert.match(await request(200, null, "/office/app.js"), /office-api/);
    assert.match(await request(200, null, "/office/office.css"), /workspace/);
  });
  const call = (status, body, path = "", key = "staff") =>
    request(status, body, "/api/pos" + path, key);
  await call(401, null, "", "bad");
  const guest = await call(200, null, "", "guest");
  assert.equal(guest.orders, undefined);
  assert.equal(guest.outletName, "Coastal 24");
  assert.equal(guest.menu.length, 115);
  const veg = await call(200, null, "", "veg-guest");
  assert.equal(veg.outletName, "Aisir Veg");
  assert.equal(veg.menu.length, 154);
  assert.equal(veg.orders, undefined);
  const line = (menu, title, qty) => {
    const { id, price } = menu.find((d) => d.title === title);
    return { id, price, qty };
  };
  const dosa = line(guest.menu, "Neer Dosa (2 pcs)", 2);
  const { id, price } = dosa;
  const payload = {
    key: randomBytes(16).toString("hex"),
    seat: "Table 4",
    items: [
      dosa,
      line(guest.menu, "Kundapura Chicken Ghee Roast", 1),
      line(guest.menu, "Fresh Lime Soda", 1),
    ],
  };
  await call(400, payload, "", "guest");
  await call(400, { ...payload, items: [{ id, price, qty: -1 }] });
  await call(409, { ...payload, items: [{ id, price: 1, qty: 2 }] });
  await t.test(
    "a failed second line rolls back the header and first line",
    async () => {
      const db = app.db.connection;
      await db.raw(
        "CREATE TRIGGER simulate_failure BEFORE INSERT ON ticket_lines WHEN NEW.position=2 BEGIN SELECT RAISE(ABORT,'test rollback'); END",
      );
      try {
        await call(500, payload);
        assert.equal((await db("sales_tickets")).length, 0);
        assert.equal((await db("ticket_lines")).length, 0);
      } finally {
        await db.raw("DROP TRIGGER simulate_failure");
      }
    },
  );
  const saved = await call(200, payload);
  assert.equal(saved.total, 51240);
  await t.test(
    "Content Manager shows outlets and protected ticket details",
    async () => {
      const cm = app.plugin("content-manager");
      const types = cm.service("content-types");
      const docs = cm.service("document-manager");
      const uid = "api::ticket.ticket";
      const outletUid = "api::outlet.outlet";
      const visible = types.findDisplayedContentTypes().map((type) => type.uid);
      for (const name of [uid, outletUid, "api::dish.dish"])
        assert.ok(visible.includes(name));
      for (const name of ["category", "station", "ticket-line", "payment"]) {
        assert.ok(visible.includes("api::" + name + "." + name));
      }
      const userConfig = await types.findConfiguration(
        types.findContentType("api::pos-user.pos-user"),
      );
      for (const field of [
        "name",
        "passkey",
        "persona",
        "outlet",
        "stations",
        "defaultCounter",
        "active",
      ])
        assert.ok(
          userConfig.layouts.edit.flat().some((x) => x.name === field),
          "Missing user field " + field,
        );
      const outlets = await docs.findMany({}, outletUid);
      assert.deepEqual(outlets.map((o) => o.name).sort(), [
        "Aisir Veg",
        "Coastal 24",
      ]);
      const model = types.findContentType(uid);
      assert.equal(model.attributes.requestKey, undefined);
      assert.equal(model.attributes.fingerprint, undefined);
      const config = await types.findConfiguration(model);
      assert.ok(config.layouts.list.includes("stage"));
      assert.equal(config.metadatas.total, undefined);
      const page = await docs.findPage({}, uid);
      const { documentId } = page.results.find((row) => row.id === saved.id);
      const order = await docs.findOne(documentId, uid, {
        populate: ["lines", "outlet"],
      });
      assert.equal(order.stage, "Queued");
      assert.equal(order.lines.length, 3);
      assert.equal(order.outlet.code, "coastal24");
      assert.equal(
        order.lines.reduce((n, l) => n + l.quantity * l.unitPrice, 0),
        48800,
      );
      await assert.rejects(
        app.documents(uid).update({
          documentId,
          data: { stage: "Paid" },
        }),
        /Read only/,
      );
      await assert.rejects(
        app.documents(uid).delete({ documentId }),
        /Read only/,
      );
      await assert.rejects(
        app.documents(outletUid).delete({
          documentId: outlets[0].documentId,
        }),
        /Read only/,
      );
    },
  );
  const takeaway = {
    key: payload.key,
    seat: "Takeaway",
    items: [line(veg.menu, "Idli Vada", 2), line(veg.menu, "Filter Coffee", 2)],
  };
  await call(409, { ...payload, seat: "Takeaway" }, "", "veg-guest");
  const second = await call(200, takeaway, "", "veg-guest");
  assert.equal(second.total, 20000);
  assert.deepEqual(await call(200, takeaway, "", "veg-guest"), second);
  assert.deepEqual(
    (await call(200)).orders.map((o) => o.id),
    [saved.id],
  );
  assert.deepEqual(
    (await call(200, null, "", "veg")).orders.map((o) => o.id),
    [second.id],
  );
  await call(409, { stage: "Queued" }, "/" + saved.id, "veg");
  await call(409, { stage: "Queued" }, "/" + second.id);
  for (const stage of ["Queued", "Preparing", "Ready", "Served"]) {
    const result = await call(
      200,
      { stage, cash: second.total },
      "/" + second.id,
      "veg",
    );
    if (stage === "Served") assert.equal(result.stage, "Paid");
  }
  assert.equal((await call(200)).cash, 0);
  const vegReport = await call(200, null, "", "veg");
  assert.equal(vegReport.cash, 20000);
  assert.equal(vegReport.count, 1);
  assert.deepEqual(vegReport.orders, []);
  assert.deepEqual(await call(200, payload), saved);
  await call(409, { ...payload, seat: "Table 3" });
  await t.test(
    "menu edits preserve sale details and changing a line is forbidden",
    async () => {
      const db = app.db.connection;
      const original = await db("menu_items").where({ id }).first();
      const docs = app.documents("api::dish.dish");
      await docs.update({
        documentId: original.document_id,
        data: { title: "New price test", price: price + 100 },
      });
      const order = (await call(200)).orders[0];
      assert.equal(order.total, saved.total);
      assert.equal(order.lines[0].title, original.title);
      assert.equal(order.lines[0].price, price);
      await assert.rejects(
        db("ticket_lines")
          .where({ ticket_id: saved.id })
          .update({ quantity: 1 }),
        /Immutable/,
      );
      await assert.rejects(
        db("ticket_lines").insert({
          ticket_id: saved.id,
          position: 4,
          dish_id: veg.menu[0].id,
          station_id: original.station_id,
          sold_title: "Foreign",
          quantity: 1,
          unit_price: 100,
        }),
        /Invalid ticket_lines/,
      );
      await docs.update({
        documentId: original.document_id,
        data: { title: original.title, price },
      });
    },
  );
  const path = "/" + saved.id;
  await call(403, { stage: "Queued" }, path, "guest");
  await call(409, { stage: "Ready" }, path);
  for (const stage of ["Queued", "Preparing", "Ready"])
    await call(200, { stage }, path);
  await call(409, { stage: "Served", cash: 1 }, path);
  const cash = { stage: "Served", cash: saved.total };
  await call(200, cash, path);
  await call(409, cash, path);
  const payment = await app.db
    .connection("payments")
    .where({ ticket_id: saved.id })
    .first();
  assert.equal(payment.amount, saved.total);
  await assert.rejects(
    app.db.connection("payments").insert({
      ticket_id: saved.id,
      paid_at: Date.now(),
      method: "Cash",
      amount: saved.total,
    }),
    /UNIQUE/,
  );
  assert.deepEqual(await app.db.connection.raw("PRAGMA foreign_key_check"), []);
  const report = await call(200);
  assert.equal(report.cash, saved.total);
  assert.equal(report.count, 1);
  assert.deepEqual(report.orders, []);
  console.log("Paid and reconciled", saved, second);
  await call(200, { ...payload, seat: "Takeaway" }, "", "guest");
  assert.equal((await call(200)).orders.length, 1);
  const dishes = app.db.query("api::dish.dish");
  await t.test(
    "Content Manager creates dishes with document links",
    async () => {
      const docs = app.documents("api::dish.dish");
      const populate = ["outlet", "category", "station"];
      const original = await docs.findFirst({ populate });
      const data = { title: "Admin link test", price: 12300, available: false };
      for (const key of populate)
        data[key] = { connect: [{ documentId: original[key].documentId }] };
      const created = await docs.create({ data, populate });
      for (const key of populate)
        assert.equal(created[key].id, original[key].id);
      const other = await app
        .documents("api::category.category")
        .findFirst({ filters: { id: { $ne: original.category.id } } });
      const changed = await docs.update({
        documentId: created.documentId,
        populate,
        data: {
          category: {
            disconnect: [{ documentId: original.category.documentId }],
            connect: [{ documentId: other.documentId }],
          },
          outlet: { connect: [], disconnect: [] },
        },
      });
      assert.equal(changed.category.id, other.id);
      assert.equal(changed.outlet.id, created.outlet.id);
    },
  );
  const foreign = veg.menu[0];
  assert.equal(
    (await call(200)).menu.some((d) => d.id === foreign.id),
    false,
  );
  await call(409, {
    ...payload,
    key: "f".repeat(32),
    items: [{ id: foreign.id, price: foreign.price, qty: 1 }],
  });
  await dishes.update({ where: { id }, data: { available: false } });
  assert.equal(
    (await call(200)).menu.some((d) => d.id === id),
    false,
  );
  await call(409, { ...payload, key: "a".repeat(32) });
  assert.deepEqual(await call(200, payload), saved);

  await t.test(
    "owner billing, cost history, expense corrections and permissions",
    async (t) => {
      const base = "/office-api";
      await request(401, null, base + "/outlets", "staff");
      async function login(code) {
        const role = await app.db
          .query("admin::role")
          .findOne({ where: { code } });
        const credentials = {
          email: code + "@example.test",
          password: randomBytes(20).toString("hex") + "Aa!",
        };
        await app.admin.services.user.create({
          ...credentials,
          firstname: "Test",
          lastname: "Operator",
          roles: [role.id],
          isActive: true,
        });
        return (await request(200, credentials, "/admin/login")).data.token;
      }
      const limited = await login("strapi-editor");
      await request(403, null, base + "/outlets", limited);
      const token = await login("strapi-super-admin");
      const { outlets, today } = await request(
        200,
        null,
        base + "/outlets",
        token,
      );
      assert.equal(outlets.length, 2);
      const owner = (path, body = null, status = 200, outlet = "coastal24") =>
        request(status, body, base + "/" + outlet + path, token);
      const product = {
        title: "Owner test dosa",
        price: 14500,
        cost: 4200,
        category: "Test breakfast",
        station: "Dosa",
        available: true,
      };
      const { id } = await owner("/products", product);
      const report = await owner("/report");
      const dish = report.products.find((d) => d.id === id);
      assert.equal(dish.cost, 4200);
      assert.equal(
        (await call(200)).menu.find((d) => d.id === id).price,
        14500,
      );
      const edit = { ...dish, cost: 5000, price: 15000, available: false };
      await owner("/products", edit, 404, "aisirveg");
      for (const path of [
        "/tickets",
        "/tickets/1",
        "/tickets/1/table",
        "/tickets/1/edit",
      ])
        await owner(path, {}, 405);
      const ticket = await call(200, {
        key: randomBytes(16).toString("hex"),
        seat: "Table 12",
        items: [{ id, price: 14500, qty: 2 }],
      });
      await owner("/products", edit);
      await owner("/products", edit, 409);
      for (const stage of ["Queued", "Preparing", "Ready", "Served"])
        await call(200, { stage, cash: 30450 }, "/" + ticket.id);
      const input = {
        key: randomBytes(16).toString("hex"),
        date: today,
        category: "Utilities",
        description: "Power",
        amount: 12500,
      };
      const exp = await owner("/expenses", input);
      assert.deepEqual(await owner("/expenses", input), exp);
      const after = await owner("/report");
      assert.equal(after.expenses.length, 1);
      assert.deepEqual(
        after.comparison.map((c) => [c.code, c.bills, c.sales, c.spend]),
        [
          ["coastal24", 2, 81690, 12500],
          ["aisirveg", 1, 20000, 0],
        ],
      );
      assert.equal(
        after.bills.find((b) => b.id === ticket.id).lines[0].cost,
        4200,
      );
      assert.equal(after.products.find((d) => d.id === id).cost, 5000);
      await owner(
        "/expenses/" + exp.id + "/void",
        { reason: "Duplicate" },
        409,
        "aisirveg",
      );
      await owner("/expenses/" + exp.id + "/void", { reason: "Duplicate" });
      assert.equal(
        (await owner("/report")).expenses[0].voidReason,
        "Duplicate",
      );
      await owner("/report?from=2026-02-31", null, 400);
      await t.test(
        "layout validation, assignment and moving an unpaid bill across stages",
        async () => {
          const make = (number, column, area = "Hall") => ({
            number,
            column,
            row: 1,
            seats: 4,
            area,
          });
          const tables = [make(41, 1), make(42, 2), make(43, 1, "Terrace")];
          const original = await owner("/report");
          for (const item of original.orders) {
            if (
              item.seat !== "Takeaway" &&
              !tables.some((t) => "Table " + t.number === item.seat)
            )
              tables.push(
                make(Number(item.seat.slice(6)), tables.length, "Existing"),
              );
          }
          await owner(
            "/tables",
            { version: 0, tables: [make(1, 1), make(2, 1)] },
            400,
          );
          await owner(
            "/tables",
            { version: 0, tables: [make(1, 1), make(1, 2)] },
            400,
          );
          await owner("/tables", { version: 0, tables });
          await owner("/tables", { version: 0, tables }, 409);
          assert.deepEqual((await call(200)).tables, tables);
          assert.deepEqual((await call(200, null, "", "veg")).tables, []);
          assert.equal((await call(200, null, "", "guest")).tables, undefined);
          const item = (await call(200)).menu[0];
          const body = {
            key: randomBytes(16).toString("hex"),
            seat: "Table 41",
            items: [{ id: item.id, price: item.price, qty: 1 }],
          };
          await call(409, { ...body, seat: "Table 999" });
          const sale = await call(200, body);
          const path = "/" + sale.id;
          const current = async () =>
            (await call(200)).orders.find((o) => o.id === sale.id);
          const { documentId } = await current();
          const move = { documentId, version: 0, seat: "Table 42" };
          await owner("/tables", { version: 1, tables: tables.slice(1) }, 409);
          await call(409, { ...move, seat: "Table 999" }, path + "/table");
          await call(403, move, path + "/table", "guest");
          await call(409, move, path + "/table", "veg");
          await call(200, move, path + "/table");
          await call(409, move, path + "/table");
          assert.equal((await current()).seat, "Table 42");
          for (const stage of ["Queued", "Preparing"])
            await call(200, { stage, version: 1 }, path);
          await call(
            200,
            {
              documentId,
              version: 1,
              seat: "Table 43",
            },
            path + "/table",
          );
          assert.equal((await current()).stage, "Ready");
          await call(200, { stage: "Ready", version: 2 }, path);
          await call(200, { ...move, version: 2 }, path + "/table");
          assert.equal((await current()).stage, "Served");
          assert.equal((await current()).total, sale.total);
          await call(
            200,
            { stage: "Served", version: 3, amount: sale.total, method: "Card" },
            path,
          );
          await call(
            409,
            { ...move, version: 3, seat: "Table 41" },
            path + "/table",
          );
          assert.equal((await call(200)).receipts[0].seat, "Table 42");
          const kiosk = await call(
            200,
            { ...body, key: randomBytes(16).toString("hex"), seat: "Takeaway" },
            "",
            "guest",
          );
          const guestTicket = (await call(200)).orders.find(
            (o) => o.id === kiosk.id,
          );
          await call(
            200,
            { ...move, documentId: guestTicket.documentId },
            "/" + kiosk.id + "/table",
          );
          for (const stage of ["Queued", "Preparing", "Ready", "Served"])
            await call(
              200,
              { stage, version: 1, cash: kiosk.total },
              "/" + kiosk.id,
            );
          await owner("/tables", { version: 1, tables: [] });
        },
      );
      await t.test(
        "mixed station order, scoped completion and revocation",
        async () => {
          const configure = (body) => owner("/devices", body, 200, "aisirveg");
          await configure({
            action: "route",
            category: "Coffee, Tea & Milk",
            station: "Tea / Coffee",
          });
          const assign = async (station) =>
            (
              await configure({
                action: "assign",
                label: station + " tablet",
                station,
              })
            ).key;
          const tea = await assign("Tea / Coffee"),
            griddle = await assign("Dosa");
          const display = (key, body = null, status = 200) =>
            call(status, body, "/station", key);
          await display("veg", null, 401);
          await call(401, null, "", tea);
          const mixed = {
            key: randomBytes(16).toString("hex"),
            seat: "Table 7",
            note: "Less sugar",
            items: [
              line(veg.menu, "Filter Coffee", 2),
              line(veg.menu, "Benne Dosa", 1),
            ],
          };
          const ticket = await call(200, mixed, "", "veg");
          const path = "/" + ticket.id + "/edit";
          const original = (await call(200, null, "", "veg")).orders.find(
            (o) => o.id === ticket.id,
          );
          const edit = {
            ...mixed,
            stage: "Queued",
            documentId: original.documentId,
            version: 0,
          };
          await call(200, edit, path, "veg");
          await display(tea, { id: ticket.id }, 409);
          const done = { id: ticket.id, version: 1 };
          await configure({
            action: "route",
            category: "Coffee, Tea & Milk",
            station: "Bar",
          });
          const drink = await display(tea);
          assert.deepEqual(
            drink.orders[0].lines.map(({ title, qty }) => ({ title, qty })),
            [{ title: "Filter Coffee", qty: 2 }],
          );
          assert.equal(drink.orders[0].seat, "Table 7");
          assert.equal(drink.orders[0].note, mixed.note);
          assert.equal(drink.cash, undefined);
          await display(tea, { id: saved.id }, 404);
          await display(tea, done);
          assert.deepEqual((await display(tea, done)).orders, []);
          assert.deepEqual(
            (await display(griddle)).orders[0].lines.map(({ title, qty }) => ({
              title,
              qty,
            })),
            [{ title: "Benne Dosa", qty: 1 }],
          );
          const getStage = async () =>
            (await call(200, null, "", "veg")).orders.find(
              (o) => o.id === ticket.id,
            ).stage;
          assert.equal(await getStage(), "Preparing");
          await call(
            409,
            {
              ...edit,
              items: [mixed.items[1]],
              version: 1,
              stage: "Preparing",
            },
            path,
            "veg",
          );
          await display(griddle, done);
          assert.equal(await getStage(), "Ready");
          const report = await owner("/report", null, 200, "aisirveg");
          assert.equal(report.devices.length, 2);
          const revoke = {
            action: "revoke",
            id: report.devices.find((d) => d.station === "Dosa").id,
          };
          await owner("/devices", revoke, 404);
          await configure(revoke);
          await display(griddle, null, 401);
        },
      );
      await t.test(
        "default counter, partial routing, live handover and scoped readiness",
        async () => {
          const configure = (body, status = 200) =>
            owner("/devices", body, status, "aisirveg");
          const report = async () =>
            (await owner("/report", null, 200, "aisirveg")).devices;
          const display = (key, body = null, status = 200) =>
            call(status, body, "/station", key);
          const { key: main } = await configure({
            action: "assign",
            label: "Main",
            defaultCounter: true,
          });
          const mainId = (await report()).find((d) => d.defaultCounter).id;
          await configure(
            { action: "assign", label: "Duplicate", defaultCounter: true },
            409,
          );
          const { id } = await call(
            200,
            {
              key: randomBytes(16).toString("hex"),
              seat: "Table 85",
              items: [
                line(veg.menu, "Benne Dosa", 1),
                line(veg.menu, "Filter Coffee", 2),
                line(veg.menu, "Idli Vada", 3),
              ],
            },
            "",
            "veg",
          );
          const queue = async (key) =>
            (await display(key)).orders.filter((t) => t.id === id);
          const names = async (key) =>
            (await queue(key)).map((o) => o.station).sort();
          assert.deepEqual(await names(main), ["Bar", "Breakfast", "Dosa"]);
          await display(main, { id }, 409);
          await display(main, { id: saved.id }, 404);
          const { key: side } = await configure({
            action: "assign",
            label: "Side",
            stations: ["Dosa", "Bar"],
          });
          const sideId = (await report()).find((d) =>
            d.label.endsWith("/ Side"),
          ).id;
          assert.deepEqual(await names(side), ["Bar", "Dosa"]);
          assert.deepEqual(await names(main), ["Breakfast"]);
          const [dosa, coffee] = await queue(side);
          assert.equal(dosa.station, "Dosa");
          await display(main, { id, stationId: dosa.stationId }, 404);
          await display(side, { id, stationId: dosa.stationId });
          await display(side, { id, stationId: dosa.stationId });
          assert.deepEqual(await names(side), ["Bar"]);
          await configure({ action: "edit", id: sideId, stations: ["Dosa"] });
          await display(side, { id, stationId: coffee.stationId }, 404);
          assert.deepEqual(await names(main), ["Bar", "Breakfast"]);
          await display(main, { id, stationId: coffee.stationId });
          assert.deepEqual(await names(main), ["Breakfast"]);
          await configure({
            action: "edit",
            id: sideId,
            defaultCounter: true,
            replaceDefault: mainId,
          });
          assert.deepEqual(await names(main), []);
          assert.deepEqual(await names(side), ["Breakfast"]);
          await configure({
            action: "edit",
            id: mainId,
            stations: ["Breakfast"],
          });
          assert.deepEqual(await names(main), ["Breakfast"]);
          await configure({ action: "revoke", id: mainId });
          assert.deepEqual(await names(side), ["Breakfast"]);
          await display(side, {
            id,
            stationId: (await queue(side))[0].stationId,
          });
          assert.equal(
            (await call(200, null, "", "veg")).orders.find((t) => t.id === id)
              .stage,
            "Ready",
          );
          await configure({ action: "revoke", id: sideId });
        },
      );
      await t.test(
        "create outlet and named POS login through Content Manager",
        async () => {
          const root = "/content-manager/collection-types/api::";
          const outlet = await request(
            201,
            {
              name: "North",
              code: "north",
              currency: "INR",
              timezone: "Asia/Kolkata",
            },
            root + "outlet.outlet",
            token,
          );
          const passkey = "Admin-created.test";
          const account = await request(
            201,
            {
              name: "North captain",
              passkey,
              persona: "Captain",
              active: true,
              outlet: { connect: [{ documentId: outlet.data.documentId }] },
            },
            root + "pos-user.pos-user",
            token,
          );
          assert.equal(account.data.passkey, undefined);
          const logged = await call(
            200,
            { name: "North captain", passkey },
            "/login",
            "",
          );
          assert.equal(
            (await call(200, null, "", logged.token)).outlet,
            "north",
          );
        },
      );
      await request(200, {}, "/admin/logout", token);
      await request(401, null, base + "/outlets", token);
    },
  );
  await t.test(
    "mobile sync is transactional, time-preserving and retry-safe",
    async () => {
      const at = Date.now() - 86400000;
      const uid = () => randomBytes(16).toString("hex");
      const key = uid();
      const dish = (await call(200)).menu[0];
      const body = {
        key,
        seat: "Table 8",
        note: "Offline",
        items: [{ id: dish.id, price: dish.price, qty: 2 }],
      };
      const batch = {
        outlet: "coastal24",
        ticketId: null,
        events: [
          { key, at, body },
          ...["Queued", "Preparing", "Ready", "Served"].map((stage, i) => ({
            key: uid(),
            at: at + 1000 * (i + 1),
            body: {
              stage,
              ...(i === 3 ? { cash: gross(dish.price * 2) } : {}),
            },
          })),
        ],
      };
      await call(403, batch, "/sync", "guest");
      await call(403, batch, "/sync", "veg");
      const invalid = structuredClone(batch);
      invalid.events[4].body.cash = 1;
      await call(409, invalid, "/sync");
      const db = app.db.connection;
      assert.equal(
        await db("sales_tickets").where({ request_key: key }).first(),
        undefined,
      );
      assert.equal(
        await db("mobile_events").where({ event_key: key }).first(),
        undefined,
      );
      const ack = await call(200, batch, "/sync");
      assert.equal(ack.stage, "Paid");
      assert.deepEqual(
        ack.ack,
        batch.events.map((e) => e.key),
      );
      assert.deepEqual(await call(200, batch, "/sync"), ack);
      assert.equal(
        (await db("sales_tickets").where({ id: ack.id }).first()).created_at,
        at,
      );
      const payments = await db("payments").where({ ticket_id: ack.id });
      assert.equal(payments.length, 1);
      assert.equal(payments[0].paid_at, at + 4000);
      assert.equal(
        (await call(200)).orders.some((o) => o.id === ack.id),
        false,
      );
      await call(409, invalid, "/sync");
      const altered = structuredClone(batch);
      altered.events[0].body.note = "different";
      await call(409, altered, "/sync");
      // A server ticket can advance on a phone. A different device cannot
      // settle it again, even if the original acknowledgement was lost.
      const serverTicket = await call(200, { ...body, key: uid() });
      const updates = {
        ...batch,
        ticketId: serverTicket.id,
        events: batch.events
          .slice(1)
          .map((e) => ({ ...e, key: uid(), at: Date.now() })),
      };
      await call(409, { ...updates, outlet: "aisirveg" }, "/sync", "veg");
      const result = await call(200, updates, "/sync");
      assert.equal(result.stage, "Paid");
      assert.deepEqual(await call(200, updates, "/sync"), result);
      await call(
        409,
        { ...updates, events: [{ ...updates.events[3], key: uid() }] },
        "/sync",
      );
      const stale = uid();
      await call(
        409,
        {
          ...batch,
          events: [
            {
              key: stale,
              at,
              body: {
                ...body,
                key: stale,
                items: [{ id: dish.id, price: 1, qty: 1 }],
              },
            },
          ],
        },
        "/sync",
      );
    },
  );
  await t.test(
    "named accounts, outlet creation, permissions, station alerts and revocation",
    async (t) => {
      const outlets = app.documents("api::outlet.outlet");
      const accounts = app.documents("api::pos-user.pos-user");
      const shop = await outlets.create({
        data: { code: "central", name: "Central" },
      });
      assert.equal(shop.currency, "INR");
      await assert.rejects(
        outlets.update({ documentId: shop.documentId, data: { code: "west" } }),
        /cannot change/,
      );
      const vegOutlet = await outlets.findFirst({
        filters: { code: "aisirveg" },
      });
      const kitchen = await app
        .documents("api::station.station")
        .findFirst({ filters: { name: "Dosa" } });
      const passkey = "Test-only.123";
      const create = (name, persona, outlet = vegOutlet, extra = {}) =>
        accounts.create({
          data: {
            name,
            persona,
            passkey,
            outlet: { connect: [{ documentId: outlet.documentId }] },
            ...extra,
          },
        });
      const login = async (name, status = 200, password = passkey) =>
        (await call(status, { name, passkey: password }, "/login", "")).token;
      await assert.rejects(
        create("Short", "Captain", shop, { passkey: "bad" }),
        /passkey/,
      );
      await assert.rejects(create("No station", "Kitchen"), /station/);
      const bar = await app
        .documents("api::station.station")
        .findFirst({ filters: { name: "Bar" } });
      const main = await create("North Main", "Kitchen", shop, {
        defaultCounter: true,
      });
      await assert.rejects(
        create("North Duplicate", "Kitchen", shop, { defaultCounter: true }),
        /default counter/,
      );
      const dual = await create("Dosa + Bar", "Kitchen", vegOutlet, {
        stations: {
          connect: [kitchen, bar].map(({ documentId }) => ({ documentId })),
        },
      });
      const dualKey = await login("Dosa + Bar");
      const screen = () => call(200, null, "/station", dualKey);
      assert.deepEqual((await screen()).stations.sort(), ["Bar", "Dosa"]);
      await accounts.update({
        documentId: dual.documentId,
        data: { stations: { disconnect: [{ documentId: bar.documentId }] } },
      });
      assert.deepEqual((await screen()).stations, ["Dosa"]);
      await accounts.update({
        documentId: dual.documentId,
        data: { active: false },
      });
      await call(401, null, "/station", dualKey);
      const northKey = await login(main.name);
      assert.deepEqual(
        (await call(200, null, "/station", northKey)).orders,
        [],
      );
      const captain = await create("Ravi", "Captain");
      await create("Second Captain", "Captain");
      await create("Elsewhere", "Captain", shop);
      await create("Chef", "Kitchen", vegOutlet, {
        station: { connect: [{ documentId: kitchen.documentId }] },
      });
      await create("Counter", "Cashier");
      await create("Store", "StoreAdmin");
      await create("Owner", "BusinessOwner");
      await create("Self", "Kiosk");
      await login("Ravi", 401, "wrong");
      const token = await login("Ravi"),
        second = await login("Second Captain"),
        other = await login("Elsewhere"),
        cook = await login("Chef");
      const read = (key) => call(200, null, "", key);
      assert.equal((await read(other)).outlet, "central");
      assert.equal((await read(await login("Self"))).orders, undefined);
      assert.equal((await read(await login("Store"))).daily.length, 1);
      assert.equal((await read(await login("Owner"))).daily.length, 4);
      const cashier = await login("Counter");
      assert.equal((await read(cashier)).daily, undefined);
      assert.equal((await read(cashier)).alerts, undefined);
      const view = await read(token);
      assert.equal(view.cash, undefined);
      assert.equal(view.persona, "Captain");
      assert.equal(view.count, undefined);
      assert.ok(view.receipts.some((b) => b.id === vegReport.receipts[0].id));
      const receiptPath = "/receipts/" + vegReport.receipts[0].id;
      for (const key of [token, cashier]) {
        const paid = await call(200, null, receiptPath, key);
        assert.equal(paid.stage, "Paid");
        assert.equal(paid.total, vegReport.receipts[0].total);
        assert.equal(paid.lines.length, 2);
        await call(404, null, "/receipts/" + saved.id, key);
      }
      await call(403, null, receiptPath, "veg-guest");
      await call(403, null, receiptPath, await login("Store"));
      assert.ok(!JSON.stringify(view).includes(passkey));
      await call(403, { events: [] }, "/sync", token);
      const order = await call(
        200,
        {
          key: randomBytes(16).toString("hex"),
          seat: "Table 19",
          items: [
            line(veg.menu, "Filter Coffee", 1),
            line(veg.menu, "Benne Dosa", 2),
          ],
        },
        "",
        token,
      );
      const path = "/" + order.id;
      const original = (await read(token)).orders.find(
        (o) => o.id === order.id,
      );
      const editRequest = {
        documentId: original.documentId,
        version: 0,
        stage: "Queued",
        seat: original.seat,
        items: original.lines,
        note: "No sugar",
      };
      for (const name of ["Owner", "Store"]) {
        const admin = await login(name);
        const summary = await read(admin);
        assert.deepEqual(summary.orders, []);
        assert.equal(summary.receipts, undefined);
        assert.ok(summary.daily.length);
        for (const route of [
          "",
          path,
          path + "/edit",
          path + "/table",
          "/sync",
          "/pickup",
        ])
          await call(403, editRequest, route, admin);
      }
      await call(200, editRequest, path + "/edit", token);
      assert.equal(
        (await read(cashier)).orders.find((o) => o.id === order.id).note,
        "No sugar",
      );
      await call(403, { stage: "Queued" }, path, token);
      await call(403, { stage: "Served", cash: order.total }, path, token);
      const feed = (key, cursor = "") =>
        call(200, null, "/notifications?cursor=" + cursor, key);
      await call(403, null, "/notifications", cashier);
      const baseQueue = await feed(token);
      const push = feed(token, baseQueue.cursor);
      await new Promise((resolve) => setTimeout(resolve, 40));
      await call(200, { id: order.id, version: 1 }, "/station", cook);
      const pushed = await push;
      assert.notEqual(pushed.cursor, baseQueue.cursor);
      assert.equal(
        pushed.alerts.filter((a) => a.ticket === order.id).length,
        1,
      );
      assert.deepEqual((await feed(other)).alerts, []);
      await call(200, { id: order.id, version: 1 }, "/station", cook);
      const pending = async (key) =>
        (await read(key)).alerts.filter((a) => a.ticket === order.id);
      assert.equal((await pending(token)).length, 1);
      const [notice] = await pending(token);
      assert.equal(notice.station, "Dosa");
      assert.equal(notice.seat, "Table 19");
      assert.deepEqual(notice.items, [{ qty: 2, title: "Benne Dosa" }]);
      assert.deepEqual(await pending(other), []);
      await call(409, notice, "/pickup", other);
      await call(403, notice, "/pickup", cashier);
      const running = (await read(token)).orders.find((o) => o.id === order.id);
      await call(
        200,
        {
          seat: "Table 21",
          version: running.version,
          documentId: running.documentId,
        },
        path + "/table",
        token,
      );
      const movedFeed = await feed(second);
      const moved = movedFeed.alerts.find((a) => a.ticket === order.id);
      assert.equal(moved.seat, "Table 21");
      assert.notEqual(moved.key, notice.key);
      assert.equal(
        (await read(token)).orders.find((o) => o.id === order.id).stage,
        "Preparing",
      );
      const removal = feed(second, movedFeed.cursor);
      await new Promise((resolve) => setTimeout(resolve, 40));
      await call(200, notice, "/pickup", token);
      assert.equal(
        (await removal).alerts.some((a) => a.ticket === order.id),
        false,
      );
      await call(409, notice, "/pickup", second);
      assert.deepEqual(await pending(second), []);
      await call(200, { stage: "Preparing", version: 2 }, path, cashier);
      assert.equal((await pending(token))[0].station, "Bar");
      await call(200, { stage: "Ready", version: 2 }, path, token);
      assert.deepEqual(await pending(token), []);
      await t.test(
        "assigned kiosk prepares one portion FIFO across tables, edits and transfers",
        async () => {
          const account = await create("Hot plate", "Kiosk", vegOutlet, {
            stations: { connect: [{ documentId: kitchen.documentId }] },
          });
          const auth = await call(
            200,
            { name: account.name, passkey },
            "/login",
            "",
          );
          assert.equal(auth.kitchenDisplay, true);
          const device = auth.token;
          await call(401, null, "/station", await login("Self"));
          await call(401, null, "/station", "veg-guest");
          await call(401, null, "", device);
          const show = async (body = null, status = 200, key = device) =>
            call(status, body, "/station", key);
          const dish = line(veg.menu, "Benne Dosa", 1);
          const place = async (seat, qty) =>
            (
              await call(
                200,
                {
                  key: randomBytes(16).toString("hex"),
                  seat,
                  items: [{ ...dish, qty }],
                },
                "",
                cashier,
              )
            ).id;
          const a = await place("Table 4", 2),
            b = await place("Table 7", 1);
          const get = async (id) =>
            (await read(cashier)).orders.find((o) => o.id === id);
          const entry = async (id) =>
            (await show()).orders.find((o) => o.id === id);
          const tap = async (id) => {
            const { version, stationId, lines } = await entry(id);
            const { batchId, done } = lines[0];
            return { id, version, stationId, batchId, done };
          };
          const original = await get(a);
          await call(
            200,
            {
              seat: original.seat,
              items: [{ ...dish, qty: 3 }],
              version: 0,
              stage: "Queued",
              documentId: original.documentId,
            },
            "/" + a + "/edit",
            cashier,
          );
          assert.equal((await entry(a)).lines.length, 2);
          assert.equal((await entry(b)).lines[0].next, false);
          await show(await tap(b), 409);
          await show({ id: b }, 409);
          const first = await tap(a);
          await show(first);
          await show(first, 409, cook);
          assert.equal((await entry(a)).lines[0].qty, 1);
          assert.equal((await get(a)).total, dish.price * 3);
          assert.equal((await get(a)).stage, "Preparing");
          assert.equal((await get(a)).lines[0].prepared, 1);
          assert.equal((await get(a)).editable, true);
          assert.equal(
            (await read(token)).alerts.some((n) => n.ticket === a),
            false,
          );
          const stale = await tap(a);
          await call(
            200,
            { seat: "Table 9", version: 1, documentId: original.documentId },
            "/" + a + "/table",
            token,
          );
          await show(stale, 409);
          assert.equal((await entry(a)).seat, "Table 9");
          await show(await tap(a));
          assert.equal((await entry(a)).lines[0].next, false);
          assert.equal((await entry(b)).lines[0].next, true);
          await show(await tap(a), 409);
          await call(409, { stage: "Preparing", version: 2 }, "/" + a, cashier);
          await show(await tap(b));
          assert.equal((await get(b)).stage, "Ready");
          assert.equal((await get(a)).stage, "Preparing");
          await show(await tap(a));
          assert.equal((await get(a)).stage, "Ready");
          assert.equal(await entry(a), undefined);
          const alerts = (await read(token)).alerts.filter(
            (n) => n.ticket === a || n.ticket === b,
          );
          assert.deepEqual(
            alerts.map((n) => [n.seat, n.items[0].qty]),
            [
              ["Table 7", 1],
              ["Table 9", 3],
            ],
          );

          const amend = async (
            id,
            items,
            status = 200,
            cancelUnavailable = false,
          ) => {
            const { stage, seat, documentId, version } = await get(id);
            return call(
              status,
              { stage, seat, documentId, version, items, cancelUnavailable },
              "/" + id + "/edit",
              token,
            );
          };
          const c = await place("Table 4", 3);
          const coffee = line(veg.menu, "Filter Coffee", 1);
          await show(await tap(c));
          await amend(c, [coffee], 409);
          await amend(c, [], 409, true);
          const revised = await amend(c, [dish, coffee]);
          assert.equal(revised.total, dish.price + coffee.price);
          assert.equal(await entry(c), undefined);
          assert.equal((await get(c)).stage, "Preparing");
          assert.equal((await get(c)).lines[0].stationReady, true);

          await amend(c, [dish]);
          assert.equal((await get(c)).stage, "Ready");
          assert.equal((await get(c)).total, dish.price);
          assert.equal(
            (await read(token)).alerts.filter((n) => n.ticket === c).length,
            1,
          );
          const rounds = async () =>
            (await read(token)).alerts.filter((n) => n.ticket === c);
          const [firstPickup] = await rounds();
          await amend(c, [{ ...dish, qty: 3 }]);
          assert.equal((await entry(c)).lines[0].qty, 2);
          assert.equal((await get(c)).lines[0].prepared, 1);
          await show({ id: c, version: (await get(c)).version });
          assert.deepEqual(
            (await rounds()).map((n) => n.items[0].qty),
            [1, 2],
          );
          await call(200, firstPickup, "/pickup", token);
          await call(409, firstPickup, "/pickup", token);
          assert.equal((await rounds())[0].items[0].qty, 2);
          await call(
            200,
            { stage: "Ready", version: (await get(c)).version },
            "/" + c,
            token,
          );
          await amend(c, [coffee], 409);
          await amend(c, [{ ...dish, qty: 3 }, coffee]);
          assert.equal((await get(c)).stage, "Preparing");
          assert.equal((await get(c)).total, dish.price * 3 + coffee.price);
          assert.equal(await entry(c), undefined);
          assert.deepEqual(await rounds(), []);
          await call(
            200,
            { stage: "Preparing", version: (await get(c)).version },
            "/" + c,
            cashier,
          );
          assert.deepEqual(
            (await rounds()).map((n) => n.station),
            ["Bar"],
          );
          await call(
            200,
            { stage: "Ready", version: (await get(c)).version },
            "/" + c,
            token,
          );
          await amend(c, [{ ...dish, qty: 4 }, coffee]);
          assert.equal((await entry(c)).lines[0].qty, 1);
          await show(await tap(c));
          assert.deepEqual(
            (await rounds()).map((n) => n.items),
            [[{ qty: 1, title: "Benne Dosa" }]],
          );
          const bill = await get(c);
          assert.equal(bill.total, 4 * dish.price + coffee.price);
          await call(
            200,
            { stage: "Ready", version: bill.version },
            "/" + c,
            token,
          );
          await call(
            200,
            {
              stage: "Served",
              method: "UPI",
              amount: bill.total,
              version: bill.version,
            },
            "/" + c,
            cashier,
          );
          assert.equal(await get(c), undefined);
          await call(
            409,
            {
              stage: "Served",
              seat: bill.seat,
              documentId: bill.documentId,
              version: bill.version,
              items: [{ ...dish, qty: 5 }, coffee],
            },
            "/" + c + "/edit",
            token,
          );
          const d = await place("Table 7", 1);
          await amend(d, [], 400);
          assert.equal((await amend(d, [], 200, true)).cancelled, true);
          assert.equal(await get(d), undefined);
          assert.equal(await entry(d), undefined);
          await call(409, { stage: "Queued", version: 1 }, "/" + d, cashier);
        },
      );
      await accounts.update({
        documentId: captain.documentId,
        data: { persona: "Cashier" },
      });
      await call(401, null, "", token);
      const expired = await login("Ravi");
      await app.db
        .connection("pos_credentials")
        .where({ digest: require("../pos/users").digest(expired) })
        .update({ expires: Date.now() - 1 });
      await call(401, null, "", expired);
      const fresh = await login("Ravi");
      assert.equal((await read(fresh)).persona, "Cashier");
      await call(200, {}, "/logout", fresh);
      await call(401, null, "", fresh);
      const reset = await login("Ravi");
      await accounts.update({
        documentId: captain.documentId,
        data: { passkey: "replacement.123" },
      });
      await call(401, null, "", reset);
      await login("Ravi", 401);
      await login("Ravi", 200, "replacement.123");
      await accounts.update({
        documentId: captain.documentId,
        data: { active: false },
      });
      await login("Ravi", 401, "replacement.123");
      await login("Ravi", 401);
    },
  );
  await t.test(
    "edits are versioned, scoped and locked on readiness, digital sales stay out of cash",
    async () => {
      const before = await call(200);
      for (const method of ["UPI", "Card"]) {
        const dish = before.menu[0];
        const item = { id: dish.id, price: dish.price, qty: 1 };
        const { id } = await call(200, {
          key: randomBytes(16).toString("hex"),
          seat: "Table 3",
          items: [item],
        });
        const find = async () =>
          (await call(200)).orders.find((o) => o.id === id);
        const ticket = await find();
        const edit = {
          documentId: ticket.documentId,
          version: 0,
          stage: "Queued",
          items: [{ ...item, qty: 2 }],
          seat: "Table 5",
          note: "Less salt",
        };
        const url = "/" + id;
        await call(403, edit, url + "/edit", "guest");
        await call(409, edit, url + "/edit", "veg");
        await call(200, edit, url + "/edit");
        await call(409, edit, url + "/edit");
        await call(409, { stage: "Queued" }, url);
        const updated = await find();
        assert.equal(updated.total, gross(dish.price * 2));
        assert.equal(updated.seat, "Table 5");
        assert.equal(updated.note, "Less salt");
        assert.equal(updated.version, 1);
        for (const stage of ["Queued", "Preparing", "Ready"])
          await call(200, { stage, version: 1 }, url);
        await call(
          409,
          { ...edit, stage: "Served", version: 1 },
          url + "/edit",
        );
        const payment = {
          stage: "Served",
          amount: updated.total,
          method,
          version: 1,
        };
        await call(400, { ...payment, method: "Other" }, url);
        await call(409, { ...payment, amount: 1 }, url);
        await call(200, payment, url);
        await call(409, payment, url);
        await call(409, edit, url + "/edit");
        const report = await call(200);
        assert.equal(report.cash, before.cash);
        assert.equal(report.receipts[0].method, method);
        assert.equal(report.receipts[0].id, id);
        assert.equal(report.receipts[0].total, updated.total);
      }
      assert.equal((await call(200)).count, before.count + 2);
    },
  );
});

// Test-only loopback for the Dart client. Use a new database and the Node
// HTTP parser so the test needs no network interface or production keys.
const { Duplex } = require("node:stream");
const { createServer } = require("node:http");
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
const dir = fs.mkdtempSync(
  path.join(require("node:os").tmpdir(), "offline-pos-"),
);
Object.assign(process.env, {
  DATABASE_FILENAME: path.join(dir, "server.db"),
  SEED_MENUS: "true",
  STAFF_KEY: "staff",
  KIOSK_KEY: "kiosk",
  AISIR_STAFF_KEY: "veg",
  AISIR_KIOSK_KEY: "veg-kiosk",
  STRAPI_TELEMETRY_DISABLED: "true",
});
function request(server, { method, url, key, body }) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const socket = new Duplex({
      read() {},
      write(buffer, _, done) {
        chunks.push(Buffer.from(buffer));
        done();
      },
      final(done) {
        const raw = Buffer.concat(chunks).toString();
        resolve({
          status: Number(raw.split(" ")[1]),
          body: raw.split("\r\n\r\n")[1],
        });
        done();
      },
    });
    socket.on("error", reject);
    server.emit("connection", socket);
    socket.push(
      [
        method + " " + url + " HTTP/1.1",
        "Host: localhost",
        "Connection: close",
        "Authorization: " + key,
        "Content-Type: application/json",
        "Content-Length: " + Buffer.byteLength(body),
        "",
        body,
      ].join("\r\n"),
    );
  });
}
(async () => {
  const app = require("@strapi/strapi").createStrapi({
    serveAdminPanel: false,
  });
  try {
    await app.load();
    const outlet = await app.db
      .connection("outlets")
      .where({ code: "coastal24" })
      .first();
    for (const name of ["Cashier A", "Cashier B"])
      await app
        .documents("api::pos-user.pos-user")
        .create({
          data: {
            name,
            outlet: outlet.id,
            persona: "Cashier",
            passkey: "cashier-test",
          },
        });
    app.server.mount();
    const server = createServer(app.server.app.callback());
    for await (const line of createInterface({ input: process.stdin })) {
      const input = JSON.parse(line);
      let result;
      if (input.check) {
        const db = app.db.connection;
        result = {
          tickets: (await db("sales_tickets")).length,
          payments: (await db("payments")).length,
        };
      } else if (input.change) {
        await app.db
          .connection("menu_items")
          .where({ id: input.change })
          .update({ price: input.price });
        result = { changed: true };
      } else result = await request(server, input);
      process.stdout.write("REPLY " + JSON.stringify(result) + "\n");
    }
  } finally {
    await app.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

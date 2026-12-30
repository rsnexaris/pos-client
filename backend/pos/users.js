"use strict";
const { randomBytes, createHash } = require("node:crypto");
const bcrypt = require("bcryptjs");
const { errors } = require("@strapi/utils");
const { query, resolveDishLinks } = require("./catalog");
const digest = (key) => createHash("sha256").update(key).digest("hex");
const userTable = (app) => query(app, "pos-user");
async function validate(app, { action, params }) {
  if (action === "delete") return;
  if (!["create", "update"].includes(action))
    throw new errors.ForbiddenError("Edit each POS user individually.");
  const data = params.data;
  const old =
    action === "update"
      ? await userTable(app).findOne({
          where: { documentId: params.documentId },
          populate: ["station"],
        })
      : null;
  if (data.name !== undefined) data.name = data.name.trim();
  if ((!old && !data.name) || data.name === "")
    throw new errors.ValidationError("Enter a login name.");
  if (old && (data.passkey === "" || data.passkey === null))
    delete data.passkey;
  if (!old || data.passkey !== undefined) {
    if (
      typeof data.passkey !== "string" ||
      data.passkey.trim().length < 8 ||
      Buffer.byteLength(data.passkey) > 72
    )
      throw new errors.ValidationError(
        "Enter a passkey of at least 8 characters and up to 72 bytes.",
      );
  }
  const kitchen = (data.persona ?? old?.persona) === "Kitchen";
  if (!kitchen) delete data.station;
  await resolveDishLinks(app, data);
  if (kitchen && !data.station && !old?.station)
    throw new errors.ValidationError("Select a kitchen station.");
  if (!kitchen && old?.station) data.station = null;
}
async function credential(db, id, keyHash, expires = null) {
  await db("pos_credentials").insert({ user_id: id, digest: keyHash, expires });
}
async function device(app, db, name, persona, outlet, hash, station = null) {
  const account = await userTable(app).create({
    data: { name, persona, outlet, station, active: true },
  });
  await credential(db, account.id, hash);
  return account;
}
async function install(app, db) {
  await db.raw(`CREATE TABLE IF NOT EXISTS pos_credentials(
 digest TEXT PRIMARY KEY NOT NULL,user_id INTEGER NOT NULL REFERENCES pos_users(id) ON DELETE CASCADE, expires INTEGER)`);
  await db.raw(`CREATE TRIGGER IF NOT EXISTS pos_invalidate_login AFTER UPDATE ON pos_users
 WHEN NEW.active IS NOT OLD.active OR NEW.persona IS NOT OLD.persona OR NEW.name IS NOT OLD.name
 OR NEW.passkey IS NOT OLD.passkey OR NEW.outlet_id IS NOT OLD.outlet_id OR NEW.station_id IS NOT OLD.station_id
 BEGIN DELETE FROM pos_credentials WHERE user_id=OLD.id; END`);
  await db.raw(`CREATE TABLE IF NOT EXISTS pos_pickups(
 ticket_id INTEGER NOT NULL,station_id INTEGER NOT NULL,captain INTEGER NOT NULL,picked_at INTEGER NOT NULL,
 PRIMARY KEY(ticket_id,station_id),FOREIGN KEY(ticket_id,station_id) REFERENCES station_completions(ticket_id,station_id))`);
  const store = app.store({ type: "app", name: "pos" }),
    key = "users-import-v1";
  if (await store.get({ key })) return;
  for (const { id: code, prefix } of require("../outlets").outlets) {
    const outlet = await db("outlets").where({ code }).first();
    for (const [suffix, persona] of [
      ["STAFF_KEY", "Cashier"],
      ["KIOSK_KEY", "Kiosk"],
    ]) {
      const value = process.env[prefix + suffix];
      if (value)
        await device(
          app,
          db,
          code + " " + persona,
          persona,
          outlet.id,
          digest(value),
        );
    }
  }
  if (await db.schema.hasTable("station_devices")) {
    for (const row of await db("station_devices as d")
      .join("outlets as o", "o.id", "d.outlet_id")
      .select("d.*", "o.code"))
      await device(
        app,
        db,
        row.code + " / " + row.label,
        "Kitchen",
        row.outlet_id,
        row.digest,
        row.station_id,
      );
    await db.schema.dropTable("station_devices");
  }
  await store.set({ key, value: true });
}
const attempts = new Map();
const dummy = bcrypt.hashSync(randomBytes(24).toString("hex"), 10);
async function login(ctx) {
  ctx.set("Cache-Control", "no-store");
  const { name, passkey } = ctx.request.body || {};
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 100 ||
    typeof passkey !== "string" ||
    Buffer.byteLength(passkey) > 72
  )
    ctx.throw(400, "Check login fields");
  const now = Date.now();
  for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
  const bucket = ctx.ip + "|" + name.trim();
  const entry = attempts.get(bucket) ?? { count: 0, until: now + 60000 };
  if (++entry.count > 6 || attempts.size >= 5000)
    ctx.throw(429, "Try again in a minute");
  attempts.set(bucket, entry);
  const db = strapi.db.connection;
  const row = await db("pos_users")
    .where({ name: name.trim(), active: true })
    .first();
  const match = await bcrypt.compare(passkey, row?.passkey || dummy);
  if (!row?.passkey || !match) ctx.throw(401, "Invalid login");
  const token = "pos_" + randomBytes(32).toString("hex");
  await strapi.db.transaction(async ({ trx }) => {
    if (
      !(await trx("pos_users")
        .where({
          id: row.id,
          active: true,
          passkey: row.passkey,
          updated_at: row.updated_at,
        })
        .first())
    )
      ctx.throw(401, "Account changed");
    await trx("pos_credentials").where("expires", "<=", now).delete();
    await credential(trx, row.id, digest(token), now + 12 * 3600000);
  });
  attempts.delete(bucket);
  ctx.body = { token, persona: row.persona };
}
async function identity(ctx) {
  ctx.set("Cache-Control", "no-store");
  const auth = ctx.get("authorization");
  if (!auth.startsWith("Bearer ") || auth.length < 8)
    ctx.throw(401, "Sign in required");
  const hash = digest(auth.slice(7));
  const account = await strapi.db
    .connection("pos_credentials as c")
    .join("pos_users as u", "u.id", "c.user_id")
    .join("outlets as o", "o.id", "u.outlet_id")
    .where({ "c.digest": hash, "u.active": true })
    .where((q) =>
      q.whereNull("c.expires").orWhere("c.expires", ">", Date.now()),
    )
    .first(
      "u.id",
      "u.persona",
      "u.station_id",
      "u.outlet_id",
      "u.name",
      "o.code",
      "o.name as outletName",
      "c.expires",
    );
  if (!account) ctx.throw(401, "Sign in required");
  ctx.state.pos = account;
  return account;
}
async function logout(ctx) {
  await identity(ctx);
  await strapi.db
    .connection("pos_credentials")
    .where({ digest: digest(ctx.get("authorization").slice(7)) })
    .whereNotNull("expires")
    .delete();
  ctx.body = { ok: true };
}
module.exports = { install, validate, device, digest, login, identity, logout };

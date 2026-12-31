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
          populate: ["stations", "outlet"],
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
  const persona = data.persona ?? old?.persona;
  const kitchen = persona === "Kitchen" || persona === "Kiosk";
  // Accept the original single-station payload from older admin clients.
  const links = data.stations ?? data.station;
  delete data.station;
  await resolveDishLinks(app, data);
  if (!kitchen) {
    data.defaultCounter = false;
    data.stations = { set: [] };
    return;
  }
  const outletId = data.outlet ?? old?.outlet?.id;
  if (!outletId) throw new errors.ValidationError("Select an outlet.");
  const isDefault = data.defaultCounter ?? old?.defaultCounter ?? false;
  if (isDefault && (data.active ?? old?.active ?? true)) {
    const other = await app.db
      .connection("pos_users")
      .where({
        outlet_id: outletId,
        active: true,
        default_counter: true,
      })
      .whereIn("persona", ["Kitchen", "Kiosk"])
      .whereNot("id", old?.id ?? -1)
      .first();
    if (other)
      throw new errors.ValidationError(
        "This outlet already has a default counter. Transfer it in Restaurant Office.",
      );
  }
  const selected = new Map(
    (old?.stations ?? []).map((s) => [s.id, s.documentId]),
  );
  if (links !== undefined) {
    const partial =
      links && (links.connect !== undefined || links.disconnect !== undefined);
    if (!partial || links.set !== undefined) selected.clear();
    const array = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
    async function resolve(ref) {
      const key = ref?.documentId ?? ref?.id ?? ref;
      if (typeof key !== "string" && !Number.isSafeInteger(key))
        throw new errors.ValidationError("Invalid station");
      const station = await query(app, "station").findOne({
        where: typeof key === "string" ? { documentId: key } : { id: key },
      });
      if (!station) throw new errors.ValidationError("Unknown station");
      return station;
    }
    for (const ref of array(links?.disconnect))
      selected.delete((await resolve(ref)).id);
    for (const ref of array(links?.set ?? (partial ? links.connect : links))) {
      const station = await resolve(ref);
      selected.set(station.id, station.documentId);
    }
    data.stations = {
      set: [...selected.values()].map((documentId) => ({ documentId })),
    };
  }
  if (
    persona === "Kitchen" &&
    !isDefault &&
    !selected.size &&
    (data.active ?? old?.active ?? true)
  )
    throw new errors.ValidationError(
      "Select a kitchen station or make this the default counter.",
    );
}
async function credential(db, id, keyHash, expires = null) {
  await db("pos_credentials").insert({ user_id: id, digest: keyHash, expires });
}
async function device(
  app,
  db,
  name,
  persona,
  outlet,
  hash,
  stations = [],
  defaultCounter = false,
) {
  const account = await userTable(app).create({
    data: { name, persona, outlet, stations, defaultCounter, active: true },
  });
  await credential(db, account.id, hash);
  return account;
}
async function install(app, db) {
  await db.raw(`CREATE TABLE IF NOT EXISTS pos_credentials(
 digest TEXT PRIMARY KEY NOT NULL,user_id INTEGER NOT NULL REFERENCES pos_users(id) ON DELETE CASCADE, expires INTEGER)`);
  if (!(await db.schema.hasColumn("pos_credentials", "kitchen_session")))
    await db.raw(
      "ALTER TABLE pos_credentials ADD COLUMN kitchen_session INTEGER NOT NULL DEFAULT 0",
    );
  await db.raw("DROP TRIGGER IF EXISTS pos_invalidate_login");
  await db("pos_users")
    .whereNull("default_counter")
    .update({ default_counter: false });
  await db.raw("DROP INDEX IF EXISTS pos_one_default_counter");
  await db.raw(`CREATE UNIQUE INDEX IF NOT EXISTS pos_one_default_counter ON pos_users(outlet_id)
    WHERE active=1 AND persona IN ('Kitchen','Kiosk') AND default_counter=1`);
  // Preserve device credentials while moving the old FK into Strapi's link table.
  for (const row of await db("pos_users")
    .whereNotNull("station_id")
    .select("id", "station_id")) {
    await userTable(app).update({
      where: { id: row.id },
      data: { stations: { connect: [row.station_id] } },
    });
    await db("pos_users").where({ id: row.id }).update({ station_id: null });
  }
  await db.raw(`CREATE TRIGGER IF NOT EXISTS pos_invalidate_login AFTER UPDATE ON pos_users
 WHEN NEW.active IS NOT OLD.active OR NEW.persona IS NOT OLD.persona OR NEW.name IS NOT OLD.name
 OR NEW.passkey IS NOT OLD.passkey OR NEW.outlet_id IS NOT OLD.outlet_id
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
        [row.station_id],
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
  // Grant kitchen access only to a fresh named login. Customer sessions
  // and shared takeaway keys never inherit new station permissions.
  const assigned =
    row.persona === "Kiosk" &&
    (row.default_counter ||
      (
        await userTable(strapi).findOne({
          where: { id: row.id },
          populate: ["stations"],
        })
      ).stations.length > 0);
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
    if (assigned)
      await trx("pos_credentials")
        .where({ digest: digest(token) })
        .update({ kitchen_session: 1 });
  });
  attempts.delete(bucket);
  ctx.body = {
    token,
    persona: row.persona,
    ...(assigned ? { kitchenDisplay: true } : {}),
  };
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
      "u.default_counter",
      "u.outlet_id",
      "u.name",
      "o.code",
      "o.name as outletName",
      "c.expires",
      "c.kitchen_session",
    );
  if (!account) ctx.throw(401, "Sign in required");
  if (account.persona === "Kiosk" && account.kitchen_session)
    account.persona = "Kitchen";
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

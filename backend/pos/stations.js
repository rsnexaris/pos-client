"use strict";
const { randomBytes } = require("node:crypto");
const { catalog } = require("./catalog");
const users = require("./users");
async function install(db) {
  await db.raw(`CREATE TABLE IF NOT EXISTS station_completions (
 ticket_id INTEGER NOT NULL REFERENCES sales_tickets(id) ON DELETE RESTRICT,
 station_id INTEGER NOT NULL REFERENCES kitchen_stations(id) ON DELETE RESTRICT,
 ready_at INTEGER NOT NULL, PRIMARY KEY(ticket_id,station_id))`);
}
function list(db, outlet) {
  return db("pos_users as d")
    .join("kitchen_stations as s", "s.id", "d.station_id")
    .where({
      "d.outlet_id": outlet.id,
      "d.persona": "Kitchen",
      "d.active": true,
    })
    .select("d.id", "d.name as label", "s.name as station")
    .orderBy("d.name");
}
async function configure(ctx, outlet, db, app) {
  const { action, id, label, station, category } = ctx.request.body || {};
  const scope = { outlet_id: outlet.id };
  if (action === "revoke") {
    if (
      !Number.isSafeInteger(id) ||
      !(await db("pos_users")
        .where({ ...scope, id, persona: "Kitchen", active: true })
        .update({ active: false, updated_at: Date.now() }))
    )
      ctx.throw(404, "Unknown device");
    return { revoked: true };
  }
  if (typeof station !== "string" || !station.trim() || station.length > 60)
    ctx.throw(400, "Enter a station name");
  if (action === "route") {
    if (typeof category !== "string") ctx.throw(400, "Choose a category");
    const match = await db("menu_categories").where({ name: category }).first();
    if (!match) ctx.throw(404, "Unknown category");
    const station_id = await (
      await catalog(app)
    ).resolve("station", station.trim());
    const changed = await db("menu_items")
      .where({ ...scope, category_id: match.id })
      .update({
        station_id,
        updated_at: Date.now(),
        updated_by_id: ctx.state.user.id,
      });
    if (!changed) ctx.throw(404, "No products in this category");
    return { changed };
  }
  if (
    action !== "assign" ||
    typeof label !== "string" ||
    !label.trim() ||
    label.length > 50
  )
    ctx.throw(400, "Enter a device name");
  const target = await db("kitchen_stations").where({ name: station }).first();
  if (
    !target ||
    !(await db("menu_items")
      .where({ ...scope, station_id: target.id })
      .first())
  )
    ctx.throw(400, "Assign products to this station first");
  const name = outlet.code + " / " + label.trim();
  if (await db("pos_users").where({ name, active: true }).first())
    ctx.throw(409, "Device name already in use");
  const key = "kds_" + randomBytes(12).toString("hex");
  const prior = await db("pos_users").where({ name }).first();
  if (prior)
    ctx.throw(409, "Choose a new device name or rename the disabled POS user");
  await users.device(
    app,
    db,
    name,
    "Kitchen",
    outlet.id,
    users.digest(key),
    target.id,
  );
  return { key };
}
async function display(ctx) {
  ctx.set("Cache-Control", "no-store");
  const user = await users.identity(ctx);
  if (user.persona !== "Kitchen" || !user.station_id)
    ctx.throw(401, "Station key required");
  ctx.body = await strapi.db.transaction(async ({ trx: db, onCommit }) => {
    const station = await db("kitchen_stations")
      .where({ id: user.station_id })
      .first();
    if (!station) ctx.throw(403, "Station unavailable");
    const d = {
      ...user,
      label: user.name,
      outlet: user.outletName,
      station: station.name,
    };
    const tickets = () =>
      db("sales_tickets as t")
        .join("ticket_lines as l", "l.ticket_id", "t.id")
        .where({ "t.outlet_id": d.outlet_id, "l.station_id": d.station_id });
    if (ctx.method === "POST") {
      const id = ctx.request.body?.id;
      if (!Number.isSafeInteger(id)) ctx.throw(400, "Choose a ticket");
      const ticket = await tickets().where("t.id", id).first("t.stage");
      if (!ticket) ctx.throw(404, "Unknown ticket");
      if (["Queued", "Preparing"].includes(ticket.stage)) {
        onCommit(() => require("./notifications").changed(d.outlet_id));
        await db("station_completions")
          .insert({
            ticket_id: id,
            station_id: d.station_id,
            ready_at: Date.now(),
          })
          .onConflict(["ticket_id", "station_id"])
          .ignore();
        const order = () => db("sales_tickets").where({ id });
        if (ticket.stage === "Queued")
          await order().update({ stage: "Preparing", updated_at: Date.now() });
        const pending = await db("ticket_lines as l")
          .where("l.ticket_id", id)
          .whereNotExists(
            db("station_completions as c")
              .where("c.ticket_id", id)
              .whereColumn("c.station_id", "l.station_id"),
          )
          .first();
        if (!pending)
          await order().update({ stage: "Ready", updated_at: Date.now() });
      }
    }
    const rows = await tickets()
      .whereIn("t.stage", ["Queued", "Preparing"])
      .whereNotExists(
        db("station_completions as c")
          .where("c.station_id", d.station_id)
          .whereColumn("c.ticket_id", "t.id"),
      )
      .select(
        "t.id",
        "t.table_number",
        "t.note",
        "t.created_at",
        "l.sold_title",
        "l.quantity",
      )
      .orderBy(["t.created_at", "t.id", "l.position"]);
    const orders = new Map();
    for (const r of rows) {
      if (!orders.has(r.id))
        orders.set(r.id, {
          id: r.id,
          seat: r.table_number ? "Table " + r.table_number : "Takeaway",
          note: r.note,
          createdAt: new Date(r.created_at).toISOString(),
          lines: [],
        });
      orders.get(r.id).lines.push({ title: r.sold_title, qty: r.quantity });
    }
    return {
      station: d.station,
      outlet: d.outlet,
      device: d.label,
      orders: [...orders.values()],
    };
  });
}
module.exports = { install, list, configure, display };

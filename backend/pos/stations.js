"use strict";
const { randomBytes } = require("node:crypto");
const { catalog, query } = require("./catalog");
const users = require("./users");
async function install(db) {
  await db.raw(`CREATE TABLE IF NOT EXISTS station_completions (
 ticket_id INTEGER NOT NULL REFERENCES sales_tickets(id) ON DELETE RESTRICT,
 station_id INTEGER NOT NULL REFERENCES kitchen_stations(id) ON DELETE RESTRICT,
 ready_at INTEGER NOT NULL, PRIMARY KEY(ticket_id,station_id))`);
}
async function counters(app, outletId) {
  return query(app, "pos-user").findMany({
    where: { outlet: { id: outletId }, persona: "Kitchen", active: true },
    select: ["id", "name", "defaultCounter"],
    populate: {
      stations: { select: ["id", "name"], orderBy: { name: "asc" } },
    },
    orderBy: { name: "asc" },
  });
}
async function list(db, outlet) {
  const devices = await counters(strapi, outlet.id);
  return devices.map((d) => ({
    id: d.id,
    label: d.name,
    defaultCounter: d.defaultCounter,
    stations: d.stations.map((s) => s.name),
    station: d.stations[0]?.name ?? null,
  }));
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
  if (action === "route") {
    if (typeof station !== "string" || !station.trim() || station.length > 60)
      ctx.throw(400, "Enter a station name");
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
  const {
    stations = station ? [station] : [],
    defaultCounter = false,
    replaceDefault = false,
  } = ctx.request.body;
  if (
    !["assign", "edit"].includes(action) ||
    typeof defaultCounter !== "boolean" ||
    !Array.isArray(stations) ||
    stations.some((s) => typeof s !== "string" || !s.trim())
  )
    ctx.throw(400, "Check counter settings");
  if (!defaultCounter && !stations.length)
    ctx.throw(400, "Choose at least one station or the default counter");
  const current =
    action === "edit" && Number.isSafeInteger(id)
      ? await db("pos_users")
          .where({ ...scope, id, persona: "Kitchen", active: true })
          .first()
      : null;
  if (action === "edit" && !current) ctx.throw(404, "Unknown device");
  const selected = await db("kitchen_stations as s")
    .join("menu_items as m", "m.station_id", "s.id")
    .where("m.outlet_id", outlet.id)
    .whereIn("s.name", stations)
    .distinct("s.id")
    .pluck("s.id");
  if (selected.length !== new Set(stations).size)
    ctx.throw(400, "Choose stations used by this outlet");
  if (defaultCounter) {
    const previous = await db("pos_users")
      .where({
        ...scope,
        active: true,
        persona: "Kitchen",
        default_counter: true,
      })
      .whereNot("id", current?.id ?? -1)
      .first();
    if (previous) {
      if (replaceDefault !== previous.id)
        ctx.throw(409, "Confirm the change of default counter");
      await db("pos_users")
        .where({ id: previous.id })
        .update({ default_counter: false, updated_at: Date.now() });
    }
  }
  if (current) {
    await query(app, "pos-user").update({
      where: { id },
      data: { stations: { set: selected }, defaultCounter },
    });
    return { updated: true };
  }
  if (typeof label !== "string" || !label.trim() || label.length > 50)
    ctx.throw(400, "Enter a device name");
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
    selected,
    defaultCounter,
  );
  return { key };
}
async function display(ctx) {
  ctx.set("Cache-Control", "no-store");
  const user = await users.identity(ctx);
  if (user.persona !== "Kitchen") ctx.throw(401, "Station key required");
  ctx.body = await strapi.db.transaction(async ({ trx: db, onCommit }) => {
    const devices = await counters(strapi, user.outlet_id);
    const d = devices.find((device) => device.id === user.id);
    if (!d) ctx.throw(403, "Counter unavailable");
    // Only active secondary counters claim a station. The main counter
    // receives the complement, including pending lines after a reassignment.
    const claimed = devices
      .filter((device) => !device.defaultCounter)
      .flatMap((device) => device.stations.map((s) => s.id));
    const version = db.raw(
      "(SELECT count(*) FROM ticket_edits e WHERE e.ticket_id=t.id) as version",
    );
    const tickets = () => {
      const q = db("sales_tickets as t")
        .join("ticket_lines as l", "l.ticket_id", "t.id")
        .where("t.outlet_id", user.outlet_id);
      return d.defaultCounter
        ? q.whereNotIn("l.station_id", claimed)
        : q.whereIn(
            "l.station_id",
            d.stations.map((s) => s.id),
          );
    };
    if (ctx.method === "POST") {
      const id = ctx.request.body?.id;
      if (!Number.isSafeInteger(id)) ctx.throw(400, "Choose a ticket");
      const requested = ctx.request.body.stationId;
      if (requested !== undefined && !Number.isSafeInteger(requested))
        ctx.throw(400, "Invalid station");
      const groups = await tickets()
        .where("t.id", id)
        .distinct("t.stage", "l.station_id", version);
      if (requested === undefined && groups.length > 1)
        ctx.throw(409, "Select a station to complete");
      const ticket =
        requested === undefined
          ? groups[0]
          : groups.find((g) => g.station_id === requested);
      if (!ticket) ctx.throw(404, "Unknown ticket");
      if (ticket.version !== (ctx.request.body.version ?? 0))
        ctx.throw(409, "Refresh edited ticket");
      if (["Queued", "Preparing"].includes(ticket.stage)) {
        onCommit(() => require("./notifications").changed(user.outlet_id));
        await db("station_completions")
          .insert({
            ticket_id: id,
            station_id: ticket.station_id,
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
      .join("kitchen_stations as s", "s.id", "l.station_id")
      .whereIn("t.stage", ["Queued", "Preparing"])
      .whereNotExists(
        db("station_completions as c")
          .whereColumn("c.station_id", "l.station_id")
          .whereColumn("c.ticket_id", "t.id"),
      )
      .select(
        "t.id",
        "l.station_id",
        version,
        "s.name as station",
        "t.table_number",
        "t.note",
        "t.created_at",
        "l.sold_title",
        "l.quantity",
      )
      .orderBy(["t.created_at", "t.id", "l.position"]);
    const orders = new Map();
    for (const r of rows) {
      const key = r.id + "-" + r.station_id;
      if (!orders.has(key))
        orders.set(key, {
          version: r.version,
          stationId: r.station_id,
          station: r.station,
          id: r.id,
          seat: r.table_number ? "Table " + r.table_number : "Takeaway",
          note: r.note,
          createdAt: new Date(r.created_at).toISOString(),
          lines: [],
        });
      orders.get(key).lines.push({ title: r.sold_title, qty: r.quantity });
    }
    return {
      station: d.defaultCounter
        ? "Main counter"
        : d.stations.map((s) => s.name).join(" · ") || "Unassigned",
      defaultCounter: d.defaultCounter,
      stations: d.stations.map((s) => s.name),
      outlet: user.outletName,
      device: d.name,
      orders: [...orders.values()],
    };
  });
}
module.exports = { install, list, configure, display };

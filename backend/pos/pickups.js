"use strict";

// A ticket can return to a station several times before payment. Keep pickup
// acknowledgements separate from the station's current preparation state.
async function install(db) {
  await db.raw(`CREATE TABLE IF NOT EXISTS pickup_rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES sales_tickets(id),
    station_id INTEGER NOT NULL REFERENCES kitchen_stations(id),
    ready_at INTEGER NOT NULL, quantities TEXT NOT NULL, items TEXT NOT NULL,
    captain INTEGER, picked_at INTEGER, served_at INTEGER)`);
  await db.raw(
    "CREATE INDEX IF NOT EXISTS pickup_ticket ON pickup_rounds(ticket_id,station_id,id)",
  );
  // Imported ready/served orders can predate kitchen displays.
  await db.raw(`INSERT OR IGNORE INTO station_completions(ticket_id,station_id,ready_at)
    SELECT DISTINCT t.id,l.station_id,COALESCE(t.updated_at,t.created_at)
    FROM sales_tickets t JOIN ticket_lines l ON l.ticket_id=t.id
    WHERE t.stage IN ('Ready','Served') AND NOT EXISTS
      (SELECT 1 FROM payments p WHERE p.ticket_id=t.id)`);
  // Seed only open tickets from installations with one pickup per station.
  const legacy = await db("station_completions as c")
    .join("sales_tickets as t", "t.id", "c.ticket_id")
    .whereNotIn("t.id", db("payments").select("ticket_id"))
    .whereNotIn("t.id", db("pickup_rounds").select("ticket_id"))
    .distinct("t.id", "t.stage");
  for (const t of legacy) {
    await capture(db, t.id, true);
    if (t.stage === "Served") await serve(db, t.id);
  }
}

// Snapshot only newly completed portions. Reconciliation can run repeatedly
// (including when all additions are removed), without duplicating a pickup.
async function capture(db, id, legacy = false) {
  const completed = await db("station_completions").where({ ticket_id: id });
  for (const { station_id, ready_at } of completed) {
    const scope = { ticket_id: id, station_id };
    const last = await db("pickup_rounds")
      .where(scope)
      .orderBy("id", "desc")
      .first();
    const old = last ? JSON.parse(last.quantities) : {};
    const lines = await db("ticket_lines").where(scope).orderBy("position");
    const quantities = {},
      items = [];
    for (const l of lines) {
      quantities[l.dish_id] = l.quantity;
      const qty = l.quantity - (old[l.dish_id] ?? 0);
      if (qty > 0) items.push({ qty, title: l.sold_title });
    }
    if (!items.length) continue;
    const picked = legacy ? await db("pos_pickups").where(scope).first() : null;
    await db("pickup_rounds").insert({
      ...scope,
      ready_at,
      quantities: JSON.stringify(quantities),
      items: JSON.stringify(items),
      captain: picked?.captain ?? null,
      picked_at: picked?.picked_at ?? null,
    });
  }
}

async function serve(db, id) {
  await db("pickup_rounds")
    .where({ ticket_id: id })
    .whereNull("served_at")
    .update({ served_at: Date.now() });
}
function outstanding(db, outlet) {
  return db("pickup_rounds as c")
    .join("sales_tickets as t", "t.id", "c.ticket_id")
    .where("t.outlet_id", outlet.id)
    .whereIn("t.stage", ["Preparing", "Ready"])
    .whereNull("c.picked_at")
    .whereNull("c.served_at");
}
async function alerts(db, outlet) {
  const rows = await outstanding(db, outlet)
    .join("kitchen_stations as s", "s.id", "c.station_id")
    .select(
      "c.id",
      "c.ticket_id",
      "c.station_id",
      "c.ready_at",
      "t.table_number",
      "s.name",
      "c.items",
    )
    .orderBy(["c.ready_at", "c.id"]);
  return rows.map((row) => ({
    key: [row.ticket_id, row.station_id, row.table_number ?? 0, row.id].join(
      "-",
    ),
    roundId: row.id,
    ticket: row.ticket_id,
    stationId: row.station_id,
    station: row.name,
    seat: row.table_number ? "Table " + row.table_number : "Takeaway",
    readyAt: row.ready_at,
    items: JSON.parse(row.items),
  }));
}
async function pickup(ctx, outlet) {
  const { ticket, stationId, roundId } = ctx.request.body || {};
  if (!Number.isSafeInteger(ticket) || !Number.isSafeInteger(stationId))
    ctx.throw(400, "Invalid pickup");
  ctx.body = await strapi.db.transaction(async ({ trx, onCommit }) => {
    const scope = { ticket_id: ticket, station_id: stationId };
    const q = outstanding(trx, outlet).where({
      "c.ticket_id": ticket,
      "c.station_id": stationId,
    });
    if (Number.isSafeInteger(roundId)) q.where("c.id", roundId);
    else if (
      roundId !== undefined ||
      (await trx("pickup_rounds").where(scope).limit(2)).length !== 1
    )
      ctx.throw(409, "Refresh pickups");
    const row = await q.select("c.id").first();
    if (!row) ctx.throw(409, "Pickup no longer available");
    await trx("pickup_rounds")
      .where({ id: row.id })
      .update({ captain: ctx.state.pos.id, picked_at: Date.now() });
    onCommit(() => require("./notifications").changed(outlet.id));
    return { ok: true };
  });
}
module.exports = { install, capture, serve, alerts, pickup };

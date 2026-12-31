"use strict";
// A station completion is also a durable notification. One acknowledgement
// clears that station's pickup for all captains, never another station's work.
function outstanding(db, outlet) {
  return db("station_completions as c")
    .join("sales_tickets as t", "t.id", "c.ticket_id")
    .where("t.outlet_id", outlet.id)
    .whereIn("t.stage", ["Preparing", "Ready"])
    .whereNotExists(
      db("pos_pickups as p")
        .whereColumn("p.ticket_id", "c.ticket_id")
        .whereColumn("p.station_id", "c.station_id"),
    );
}
async function alerts(db, outlet) {
  const rows = await outstanding(db, outlet)
    .join("kitchen_stations as s", "s.id", "c.station_id")
    .join("ticket_lines as l", function () {
      this.on("l.ticket_id", "c.ticket_id").andOn(
        "l.station_id",
        "c.station_id",
      );
    })
    .select(
      "c.ticket_id",
      "c.station_id",
      "c.ready_at",
      "t.table_number",
      "s.name",
      "l.quantity",
      "l.sold_title",
    )
    .orderBy(["c.ready_at", "c.ticket_id", "c.station_id", "l.position"]);
  const queue = new Map();
  for (const row of rows) {
    const key = row.ticket_id + "-" + row.station_id;
    if (!queue.has(key))
      queue.set(key, {
        key: key+"-"+(row.table_number??0),
        ticket: row.ticket_id,
        stationId: row.station_id,
        station: row.name,
        seat: row.table_number ? "Table " + row.table_number : "Takeaway",
        readyAt: row.ready_at,
        items: [],
      });
    queue.get(key).items.push({ qty: row.quantity, title: row.sold_title });
  }
  return [...queue.values()];
}
async function pickup(ctx, outlet) {
  const { ticket, stationId } = ctx.request.body || {};
  if (!Number.isSafeInteger(ticket) || !Number.isSafeInteger(stationId))
    ctx.throw(400, "Invalid pickup");
  ctx.body = await strapi.db.transaction(async ({ trx, onCommit }) => {
    onCommit(() => require("./notifications").changed(outlet.id));
    if (
      !(await outstanding(trx, outlet)
        .where({ "c.ticket_id": ticket, "c.station_id": stationId })
        .first())
    )
      ctx.throw(409, "Pickup no longer available");
    await trx("pos_pickups").insert({
      ticket_id: ticket,
      station_id: stationId,
      captain: ctx.state.pos.id,
      picked_at: Date.now(),
    });
    return { ok: true };
  });
}
module.exports = { alerts, pickup };

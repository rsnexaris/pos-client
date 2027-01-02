"use strict";

// One batch per addition. Adding a dish to an old ticket must not jump ahead
// of a more recent table that already ordered it.
async function install(db) {
  await db.raw(`CREATE TABLE IF NOT EXISTS prep_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES sales_tickets(id) ON DELETE CASCADE,
    dish_id INTEGER NOT NULL, placed_at INTEGER NOT NULL,
    qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 99),
    done INTEGER NOT NULL DEFAULT 0 CHECK(done BETWEEN 0 AND qty))`);
  await db.raw(
    "CREATE INDEX IF NOT EXISTS prep_ticket ON prep_batches(ticket_id,dish_id)",
  );
  await db.raw(`INSERT INTO prep_batches(ticket_id,dish_id,placed_at,qty)
    SELECT t.id,l.dish_id,t.created_at,l.quantity FROM sales_tickets t
    JOIN ticket_lines l ON l.ticket_id=t.id
    WHERE t.stage IN ('Queued','Preparing') AND NOT EXISTS
      (SELECT 1 FROM prep_batches b WHERE b.ticket_id=t.id AND b.dish_id=l.dish_id)
    ORDER BY t.created_at,t.id,l.position`);
}

async function schedule(db, id, lines, at, edit = false) {
  const remaining = new Map(lines.map((l) => [l.dish, l.quantity]));
  if (edit) {
    const old = await db("prep_batches")
      .where({ ticket_id: id })
      .orderBy(["placed_at", "id"]);
    for (const b of old) {
      const wanted = remaining.get(b.dish_id) ?? 0;
      const keep = Math.min(b.qty, wanted);
      if (!keep) await db("prep_batches").where({ id: b.id }).del();
      else if (keep < b.qty)
        await db("prep_batches").where({ id: b.id }).update({ qty: keep });
      remaining.set(b.dish_id, wanted - keep);
    }
  }
  const additions = [];
  for (const [dish_id, qty] of remaining)
    if (qty) additions.push({ ticket_id: id, dish_id, qty, placed_at: at });
  if (additions.length) await db("prep_batches").insert(additions);
}

function pending(db, query) {
  return query
    .join("prep_batches as b", function () {
      this.on("b.ticket_id", "t.id").andOn("b.dish_id", "l.dish_id");
    })
    .whereNotIn("t.id", db("ticket_voids").select("ticket_id"))
    .whereIn("t.stage", ["Queued", "Preparing"])
    .whereColumn("b.done", "<", "b.qty")
    .whereNotExists(
      db("station_completions as c")
        .whereColumn("c.station_id", "l.station_id")
        .whereColumn("c.ticket_id", "t.id"),
    )
    .orderBy(["b.placed_at", "t.id", "b.id"]);
}

// Both per-portion and whole-station actions must respect the same queue.
// A retry never spills over to the following ticket.
async function prepare(db, ctx, tickets, id, stationId, allowPortion = true) {
  const body = ctx.request.body;
  const unit =
    allowPortion &&
    (Object.hasOwn(body, "batchId") || Object.hasOwn(body, "done"));
  if (
    unit &&
    (!Number.isSafeInteger(body.batchId) ||
      !Number.isSafeInteger(body.done) ||
      body.stationId !== stationId)
  )
    ctx.throw(400, "Invalid portion");
  const queue = await pending(db, tickets())
    .where("l.station_id", stationId)
    .select("b.*");
  const mine = queue.filter((b) => b.ticket_id === id);
  const selected = unit ? mine.filter((b) => b.id === body.batchId) : mine;
  if (!selected.length) ctx.throw(409, "Refresh the kitchen queue");
  for (const b of selected) {
    const earlier = queue
      .slice(0, queue.indexOf(b))
      .some(
        (other) =>
          other.dish_id === b.dish_id && (unit || other.ticket_id !== id),
      );
    if (earlier || (unit && body.done !== b.done))
      ctx.throw(409, "Refresh the kitchen queue");
  }
  for (const b of selected) {
    const changed = await db("prep_batches")
      .where({ id: b.id, done: b.done })
      .update({ done: unit ? b.done + 1 : b.qty });
    if (changed !== 1) ctx.throw(409, "Refresh the kitchen queue");
  }
  return (
    !unit || (mine.length === 1 && selected[0].done + 1 === selected[0].qty)
  );
}

// Removing the last outstanding portion can finish a station or the ticket.
async function reconcile(db, id) {
  const now = Date.now();
  await db.raw(
    `INSERT OR IGNORE INTO station_completions(ticket_id,station_id,ready_at)
    SELECT l.ticket_id,l.station_id,? FROM ticket_lines l
    LEFT JOIN prep_batches b ON b.ticket_id=l.ticket_id AND b.dish_id=l.dish_id
    WHERE l.ticket_id=? GROUP BY l.ticket_id,l.station_id
    HAVING SUM(CASE WHEN b.id IS NULL OR b.done<b.qty THEN 1 ELSE 0 END)=0`,
    [now, id],
  );
  await require("./pickups").capture(db, id);
  const pending = await db("ticket_lines as l")
    .where("l.ticket_id", id)
    .whereNotExists(
      db("station_completions as c")
        .where("c.ticket_id", id)
        .whereColumn("c.station_id", "l.station_id"),
    )
    .first();
  if (!pending)
    await db("sales_tickets")
      .where({ id, stage: "Preparing" })
      .update({ stage: "Ready", updated_at: now });
}
module.exports = { reconcile, install, schedule, pending, prepare };

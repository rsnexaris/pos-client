"use strict";
const { query } = require("./catalog");

function menuQuery(db, outletId) {
  return db("menu_items as d")
    .join("menu_categories as c", "c.id", "d.category_id")
    .join("kitchen_stations as s", "s.id", "d.station_id")
    .where({ "d.outlet_id": outletId, "d.available": true })
    .select(
      "d.id",
      "d.title",
      "d.price",
      "c.name as category",
      "s.name as station",
    )
    .orderBy("d.id");
}

function unpaid(db, outletId) {
  return db("sales_tickets as t")
    .where("t.outlet_id", outletId)
    .whereNotExists(
      db("payments as p").select("p.id").whereColumn("p.ticket_id", "t.id"),
    );
}

async function board(db, outletId) {
  const rows = await unpaid(db, outletId)
    .join("ticket_lines as l", "l.ticket_id", "t.id")
    .join("kitchen_stations as s", "s.id", "l.station_id")
    .select(
      "t.id",
      "t.table_number",
      "t.document_id",
      "t.note",
      "t.stage",
      "t.created_at",
      "l.dish_id",
      "l.sold_title",
      "l.quantity",
      "l.unit_price",
      "s.name",
    )
    .orderBy(["t.id", "l.position"]);
  const orders = new Map();
  for (const row of rows) {
    if (!orders.has(row.id))
      orders.set(row.id, {
        id: row.id,
        documentId: row.document_id,
        seat:
          row.table_number === null ? "Takeaway" : "Table " + row.table_number,
        note: row.note,
        stage: row.stage,
        createdAt: new Date(row.created_at).toISOString(),
        lines: [],
        total: 0,
      });
    const order = orders.get(row.id);
    order.lines.push({
      id: row.dish_id,
      title: row.sold_title,
      station: row.name,
      qty: row.quantity,
      price: row.unit_price,
    });
    order.total += row.quantity * row.unit_price;
  }
  const day = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00+05:30");
  const report = await db("payments as p")
    .join("sales_tickets as t", "t.id", "p.ticket_id")
    .where({ "t.outlet_id": outletId, "p.method": "Cash" })
    .where("p.paid_at", ">=", midnight)
    .where("p.paid_at", "<", midnight + 86400000)
    .sum({ cash: "p.amount" })
    .count({ count: "p.id" })
    .first();
  return {
    orders: [...orders.values()],
    cash: report.cash ?? 0,
    count: report.count,
  };
}

async function totalFor(db, id) {
  const row = await db("ticket_lines")
    .where({ ticket_id: id })
    .select(db.raw("SUM(quantity * unit_price) as total"))
    .first();
  return row.total;
}

async function submit(app, ctx, outletId, source, fingerprint) {
  const { key, seat, items, note = "" } = ctx.request.body;
  const scope = { outlet_id: outletId, source, request_key: key };
  const lookup = (db) => db("sales_tickets").where(scope).first();
  async function replay(db, row) {
    if (row.fingerprint !== fingerprint)
      ctx.throw(409, "Order key already used");
    return { id: row.id, total: await totalFor(db, row.id) };
  }
  try {
    return await app.db.transaction(async ({ trx }) => {
      const existing = await lookup(trx);
      if (existing) return replay(trx, existing);
      const dishes = await menuQuery(trx, outletId)
        .select("d.station_id")
        .whereIn(
          "d.id",
          items.map((i) => i.id),
        );
      const lines = items.map(({ id, price, qty, title, station }, index) => {
        const dish = dishes.find((d) => d.id === id);
        if (
          !dish ||
          dish.price !== price ||
          (title !== undefined && title !== dish.title) ||
          (station !== undefined && station !== dish.station)
        )
          ctx.throw(409, "Menu changed. Review cart");
        return {
          dish: id,
          soldTitle: dish.title,
          station: dish.station_id,
          position: index + 1,
          unitPrice: price,
          quantity: qty,
        };
      });
      const total = lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);
      if (total > 100000000) ctx.throw(400, "Order exceeds limit");
      const { id } = await query(app, "ticket").create({
        data: {
          ...(ctx.recordedAt ? { createdAt: ctx.recordedAt } : {}),
          requestKey: key,
          fingerprint,
          outlet: outletId,
          source,
          note,
          tableNumber: seat === "Takeaway" ? null : Number(seat.slice(6)),
          stage: "Queued",
        },
      });
      for (const line of lines)
        await query(app, "ticket-line").create({
          data: { ...line, ticket: id },
        });
      return { id, total };
    });
  } catch (error) {
    if (error.status) throw error;
    // A concurrent submission may already have committed this request.
    const saved = await lookup(app.db.connection);
    if (!saved) throw error;
    return replay(app.db.connection, saved);
  }
}

async function advance(app, ctx, outletId, id, stage, next, cash) {
  return app.db.transaction(async ({ trx, onCommit }) => {
    if (next === "Ready" || next === "Served")
      onCommit(() => require("./notifications").changed(outletId));
    const row = await unpaid(trx, outletId)
      .where({ "t.id": id, "t.stage": stage })
      .first();
    if (!row) ctx.throw(409, "Check order state");
    if (next === "Paid") {
      if ((await totalFor(trx, id)) !== cash) ctx.throw(409, "Check amount");
      await query(app, "payment").create({
        data: {
          ticket: id,
          amount: cash,
          method: "Cash",
          paidAt: ctx.recordedAt ?? new Date(),
        },
      });
    } else {
      const changed = await trx("sales_tickets")
        .where({ id, outlet_id: outletId, stage })
        .update({ stage: next, updated_at: Date.now() });
      if (changed !== 1) ctx.throw(409, "Check order state");
      if (next === "Ready") {
        await trx.raw(
          "INSERT OR IGNORE INTO station_completions(ticket_id,station_id,ready_at) SELECT DISTINCT ticket_id,station_id,? FROM ticket_lines WHERE ticket_id=?",
          [Date.now(), id],
        );
      }
    }
    return { stage: next };
  });
}
module.exports = { menuQuery, board, submit, advance, totalFor };

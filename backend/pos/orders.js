"use strict";
const { breakdown, rateFor } = require("./tax");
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
    .whereNotIn("t.id", db("ticket_voids").select("ticket_id"))
    .where("t.outlet_id", outletId)
    .whereNotExists(
      db("payments as p").select("p.id").whereColumn("p.ticket_id", "t.id"),
    );
}

function version(db) {
  return db.raw(
    "(SELECT count(*) FROM ticket_edits e WHERE e.ticket_id=t.id) as version",
  );
}

async function tickets(db, outletId, paid, ticketId) {
  const query = paid
    ? db("sales_tickets as t")
        .join("payments as p", "p.ticket_id", "t.id")
        .whereIn(
          "p.id",
          db("payments as r")
            .join("sales_tickets as b", "b.id", "r.ticket_id")
            .where("b.outlet_id", outletId)
            .modify((q) => {
              if (ticketId != null) q.where("b.id", ticketId);
            })
            .select("r.id")
            .orderBy("r.id", "desc")
            .limit(20),
        )
        .select("p.method", "p.paid_at", "p.id as payment")
        .orderBy("p.id", "desc")
    : unpaid(db, outletId).select(
        version(db),
        db.raw(`CASE WHEN EXISTS(SELECT 1 FROM station_completions c WHERE c.ticket_id=t.id AND c.station_id=l.station_id)
          THEN l.quantity ELSE (SELECT SUM(b.done) FROM prep_batches b WHERE b.ticket_id=t.id AND b.dish_id=l.dish_id) END as prepared`),
        db.raw(
          "EXISTS(SELECT 1 FROM station_completions c WHERE c.ticket_id=t.id AND c.station_id=l.station_id) as completed",
        ),
      );
  const rows = await query
    .join("ticket_lines as l", "l.ticket_id", "t.id")
    .join("kitchen_stations as s", "s.id", "l.station_id")
    .select(
      "t.id",
      "t.table_number",
      "t.document_id",
      "t.gst_bps",
      "t.note",
      "t.source",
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
        gstBps: row.gst_bps,
        documentId: row.document_id,
        seat:
          row.table_number === null ? "Takeaway" : "Table " + row.table_number,
        note: row.note,
        stage: paid ? "Paid" : row.stage,
        ...(paid
          ? {
              payment: row.payment,
              method: row.method,
              paidAt: new Date(row.paid_at).toISOString(),
            }
          : {
              version: row.version,
              source: row.source,
              editable: true,
            }),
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
      ...(row.completed ? { stationReady: true } : {}),
      ...(row.prepared ? { prepared: row.prepared } : {}),
      price: row.unit_price,
    });
    order.total += row.quantity * row.unit_price;
  }
  return [...orders.values()].map((o) => ({
    ...o,
    ...breakdown(o.total, o.gstBps),
  }));
}

async function board(db, outletId, includeReceipts = false) {
  const day = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00+05:30");
  const report = await db("payments as p")
    .join("sales_tickets as t", "t.id", "p.ticket_id")
    .where({ "t.outlet_id": outletId })
    .where("p.paid_at", ">=", midnight)
    .where("p.paid_at", "<", midnight + 86400000)
    .select(
      db.raw("SUM(CASE WHEN p.method='Cash' THEN p.amount ELSE 0 END) as cash"),
    )
    .count({ count: "p.id" })
    .first();
  return {
    orders: await tickets(db, outletId, false),
    ...(includeReceipts ? { receipts: await tickets(db, outletId, true) } : {}),
    cash: report.cash ?? 0,
    count: report.count,
  };
}

async function totalFor(db, id) {
  const row = await db("ticket_lines")
    .join("sales_tickets as t", "t.id", "ticket_lines.ticket_id")
    .where({ ticket_id: id })
    .groupBy("t.gst_bps")
    .select("t.gst_bps")
    .select(db.raw("SUM(quantity * unit_price) as total"))
    .first();
  return breakdown(row.total, row.gst_bps).total;
}

async function submit(app, ctx, outlet, source, fingerprint, editId) {
  const outletId = outlet.id;
  const { key, seat, items, note = "" } = ctx.request.body;
  const scope = { outlet_id: outletId, source, request_key: key };
  const lookup = (db) => db("sales_tickets").where(scope).first();
  async function replay(db, row) {
    if (row.fingerprint !== fingerprint)
      ctx.throw(409, "Order key already used");
    return { id: row.id, total: await totalFor(db, row.id) };
  }
  try {
    return await app.db.transaction(async ({ trx, onCommit }) => {
      const existing = editId ? null : await lookup(trx);
      if (existing) return replay(trx, existing);
      await require("./tables").validate(ctx, trx, outletId, seat);
      let previous = [],
        ticket;
      if (editId) {
        const body = ctx.request.body;
        ticket = await unpaid(trx, outletId)
          .where("t.id", editId)
          .select("t.*", version(trx))
          .first();
        if (
          !ticket ||
          ticket.document_id !== body.documentId ||
          ticket.version !== body.version ||
          ticket.stage !== body.stage ||
          (ticket.source === "kiosk" &&
            seat !==
              (ticket.table_number
                ? "Table " + ticket.table_number
                : "Takeaway"))
        )
          ctx.throw(409, "Ticket changed or already prepared");
        previous = await trx("ticket_lines")
          .where({ ticket_id: editId })
          .orderBy("position");
      }
      const dishes = await menuQuery(trx, outletId)
        .select("d.station_id")
        .whereIn(
          "d.id",
          items.map((i) => i.id),
        );
      const lines = items.map(({ id, price, qty, title, station }, index) => {
        const old = previous.find((l) => l.dish_id === id);
        if (old && old.unit_price === price && qty <= old.quantity)
          return {
            dish: id,
            soldTitle: old.sold_title,
            station: old.station_id,
            position: index + 1,
            unitPrice: price,
            quantity: qty,
          };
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
      const gstBps = editId ? ticket.gst_bps : rateFor(outlet.code);
      const subtotal = lines.reduce(
        (sum, l) => sum + l.quantity * l.unitPrice,
        0,
      );
      const { total } = breakdown(subtotal, gstBps);
      if (total > 100000000) ctx.throw(400, "Order exceeds limit");
      if (editId) {
        const finished = new Set(
          await trx("station_completions")
            .where({ ticket_id: editId })
            .pluck("station_id"),
        );
        const batches = await trx("prep_batches")
          .where({ ticket_id: editId })
          .groupBy("dish_id")
          .select("dish_id")
          .sum({ done: "done" });
        for (const old of previous) {
          const complete = finished.has(old.station_id);
          const done = complete
            ? old.quantity
            : (batches.find((b) => b.dish_id === old.dish_id)?.done ?? 0);
          const line = lines.find((l) => l.dish === old.dish_id);
          if (
            done &&
            (!line ||
              line.quantity < done ||
              line.station !== old.station_id ||
              line.unitPrice !== old.unit_price ||
              line.soldTitle !== old.sold_title)
          )
            ctx.throw(409, "Prepared portions cannot be changed");
        }
        const repeat = ticket.stage === "Ready" || ticket.stage === "Served";
        const additions = lines.filter(
          (line) =>
            line.quantity >
            (previous.find((old) => old.dish_id === line.dish)?.quantity ?? 0),
        );
        if (
          repeat &&
          (!additions.length ||
            seat !==
              (ticket.table_number
                ? "Table " + ticket.table_number
                : "Takeaway"))
        )
          ctx.throw(409, "Add items to this table before saving");
        for (const station_id of new Set(additions.map((l) => l.station))) {
          if (!finished.has(station_id)) continue;
          const station = { ticket_id: editId, station_id };
          // Manual Ready and older versions may not have portion records.
          const prepared = previous.filter((l) => l.station_id === station_id);
          for (const l of prepared) {
            const scope = { ticket_id: editId, dish_id: l.dish_id };
            const updated = await trx("prep_batches")
              .where(scope)
              .update({ done: trx.ref("qty") });
            if (!updated)
              await trx("prep_batches").insert({
                ...scope,
                qty: l.quantity,
                done: l.quantity,
                placed_at: ticket.created_at,
              });
          }
          await trx("pos_pickups").where(station).del();
          await trx("station_completions").where(station).del();
        }
        const scope = { ticket_id: editId, version: ticket.version + 1 };
        await trx("ticket_edits").insert({
          ...scope,
          active: 1,
          actor: ctx.state.pos.id ?? null,
          edited_at: Date.now(),
          previous: JSON.stringify({
            note: ticket.note,
            table: ticket.table_number,
            lines: previous,
          }),
        });
        if (!lines.length) {
          await trx("ticket_voids").insert({
            ticket_id: editId,
            reason: "Unavailable",
            actor: ctx.state.pos.id ?? null,
            voided_at: Date.now(),
          });
          await trx("ticket_edits").where(scope).update({ active: 0 });
          return {
            id: editId,
            version: scope.version,
            cancelled: true,
            total: 0,
          };
        }
        await trx("sales_tickets")
          .where({ id: editId })
          .update({
            note,
            ...(repeat ? { stage: "Preparing" } : {}),
            table_number: seat === "Takeaway" ? null : Number(seat.slice(6)),
            updated_at: Date.now(),
          });
        await trx("ticket_lines").where({ ticket_id: editId }).del();
        for (const line of lines)
          await query(app, "ticket-line").create({
            data: { ...line, ticket: editId },
          });
        await require("./preparation").schedule(
          trx,
          editId,
          lines,
          Date.now(),
          true,
        );
        await trx("ticket_edits").where(scope).update({ active: 0 });
        if (repeat || ticket.stage === "Preparing") {
          await require("./preparation").reconcile(trx, editId);
          onCommit(() => require("./notifications").changed(outletId));
        }
        return { id: editId, total, version: scope.version };
      }
      const { id } = await query(app, "ticket").create({
        data: {
          ...(ctx.recordedAt ? { createdAt: ctx.recordedAt } : {}),
          requestKey: key,
          gstBps,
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
      await require("./preparation").schedule(
        trx,
        id,
        lines,
        ctx.recordedAt?.getTime() ?? Date.now(),
      );
      return { id, total };
    });
  } catch (error) {
    if (editId || error.status) throw error;
    // A concurrent submission may already have committed this request.
    const saved = await lookup(app.db.connection);
    if (!saved) throw error;
    return replay(app.db.connection, saved);
  }
}

async function advance(app, ctx, outletId, id, stage, next, amount, method) {
  return app.db.transaction(async ({ trx, onCommit }) => {
    if (next === "Ready" || next === "Served")
      onCommit(() => require("./notifications").changed(outletId));
    const row = await unpaid(trx, outletId)
      .select("t.*", version(trx))
      .where({ "t.id": id, "t.stage": stage })
      .first();
    if (!row || row.version !== (ctx.request.body.version ?? 0))
      ctx.throw(409, "Check order state");
    if (next === "Paid") {
      if ((await totalFor(trx, id)) !== amount) ctx.throw(409, "Check amount");
      await query(app, "payment").create({
        data: {
          ticket: id,
          amount,
          method,
          paidAt: ctx.recordedAt ?? new Date(),
        },
      });
    } else {
      if (next === "Ready") {
        // The counter's whole-ticket shortcut must not skip a waiting table.
        const prep = require("./preparation");
        const queue = () =>
          trx("sales_tickets as t")
            .join("ticket_lines as l", "l.ticket_id", "t.id")
            .where("t.outlet_id", outletId);
        const stations = await prep
          .pending(trx, queue())
          .where("t.id", id)
          .distinct("l.station_id");
        const displays = await require("./stations").counters(app, outletId);
        for (const { station_id } of stations) {
          // Outlets without a display can still reconcile manual offline service.
          if (
            displays.some(
              (d) =>
                d.defaultCounter || d.stations.some((s) => s.id === station_id),
            )
          )
            await prep.prepare(trx, ctx, queue, id, station_id, false);
        }
      }
      const changed = await trx("sales_tickets")
        .where({ id, outlet_id: outletId, stage })
        .update({ stage: next, updated_at: Date.now() });
      if (changed !== 1) ctx.throw(409, "Check order state");
      if (next === "Ready") {
        await trx.raw(
          "INSERT OR IGNORE INTO station_completions(ticket_id,station_id,ready_at) SELECT DISTINCT ticket_id,station_id,? FROM ticket_lines WHERE ticket_id=?",
          [Date.now(), id],
        );
        await require("./pickups").capture(trx, id);
      } else if (next === "Served") {
        await require("./pickups").serve(trx, id);
      }
    }
    return { stage: next };
  });
}
// Table moves use a separate authorization marker. They never unlock lines or notes.
async function move(ctx, outlet, staff) {
  if (!staff) ctx.throw(403, "Staff only");
  const { seat, documentId, version: expected } = ctx.request.body ?? {};
  const id = Number(ctx.params.id);
  if (!Number.isSafeInteger(id) || id < 1) ctx.throw(400, "Invalid ticket");
  ctx.body = await strapi.db.transaction(async ({ trx, onCommit }) => {
    const ticket = await unpaid(trx, outlet.id)
      .where("t.id", id)
      .select("t.*", version(trx))
      .first();
    if (
      !ticket ||
      ticket.document_id !== documentId ||
      ticket.version !== expected
    )
      ctx.throw(409, "Ticket changed or already paid. Refresh before moving.");
    const table = await require("./tables").validate(ctx, trx, outlet.id, seat);
    if (table === ticket.table_number) return { id, seat, version: expected };
    const scope = { ticket_id: id, version: expected + 1 };
    await trx("ticket_edits").insert({
      ...scope,
      active: 2,
      actor: ctx.state.pos?.id ?? ctx.state.user?.id ?? null,
      edited_at: Date.now(),
      previous: JSON.stringify({
        table: ticket.table_number,
        destination: table,
      }),
    });
    await trx("sales_tickets")
      .where({ id })
      .update({ table_number: table, updated_at: Date.now() });
    await trx("ticket_edits").where(scope).update({ active: 0 });
    onCommit(() => require("./notifications").changed(outlet.id));
    return { id, seat, version: scope.version };
  });
}
module.exports = {
  tickets,
  unpaid,
  move,
  menuQuery,
  board,
  submit,
  advance,
  totalFor,
};

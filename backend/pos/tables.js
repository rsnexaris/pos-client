"use strict";

async function read(db, outletId) {
  const row = await db("outlet_layouts").where({ outlet_id: outletId }).first();
  return row
    ? { version: row.version, tables: JSON.parse(row.layout) }
    : { version: 0, tables: [] };
}

async function save(ctx, outlet, db) {
  const { version, tables } = ctx.request.body ?? {};
  const current = await read(db, outlet.id);
  if (version !== current.version)
    ctx.throw(409, "Layout changed. Refresh before saving.");
  if (!Array.isArray(tables) || tables.length > 999)
    ctx.throw(400, "Invalid layout");
  const ids = new Set(),
    cells = new Set();
  const within = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
  const layout = tables.map((t) => {
    const { number, area, seats, row, column } = t ?? {};
    if (
      !within(number, 999) ||
      !within(seats, 99) ||
      !within(row, 50) ||
      !within(column, 20) ||
      typeof area !== "string" ||
      !area.trim() ||
      area.length > 40
    )
      ctx.throw(400, "Check table number, area, capacity and grid position.");
    const cell = JSON.stringify([area.trim().toLowerCase(), row, column]);
    if (ids.has(number) || cells.has(cell))
      ctx.throw(400, "Use unique table numbers and grid positions.");
    ids.add(number);
    cells.add(cell);
    return { number, area: area.trim(), seats, row, column };
  });
  if (layout.length || current.tables.length) {
    const occupied = await db("sales_tickets as t")
      .leftJoin("payments as p", "p.ticket_id", "t.id")
      .where("t.outlet_id", outlet.id)
      .whereNull("p.id")
      .whereNotNull("t.table_number")
      .pluck("t.table_number");
    const missing = occupied.find((id) => !ids.has(id));
    if (missing)
      ctx.throw(
        409,
        "Move or settle the open orders at Table " + missing + " first.",
      );
  }
  const record = {
    outlet_id: outlet.id,
    version: version + 1,
    layout: JSON.stringify(layout),
  };
  await db("outlet_layouts").insert(record).onConflict("outlet_id").merge();
  return { version: record.version, tables: layout };
}

async function validate(ctx, db, outletId, seat) {
  if (seat === "Takeaway") return null;
  if (typeof seat !== "string" || !/^Table [1-9]\d{0,2}$/.test(seat))
    ctx.throw(400, "Invalid table");
  const number = Number(seat.slice(6));
  const { tables } = await read(db, outletId);
  if (tables.length && !tables.some((t) => t.number === number))
    ctx.throw(409, "Select a table at this outlet.");
  return number;
}
module.exports = { read, save, validate };

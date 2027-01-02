"use strict";
const { query, catalog } = require("../pos/catalog");
const { board } = require("../pos/orders");
const indiaDay = () =>
  new Date(Date.now() + 19800000).toISOString().slice(0, 10);
function day(ctx, date) {
  const time = Date.parse(date + "T00:00:00+05:30");
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(time) ||
    new Date(time + 19800000).toISOString().slice(0, 10) !== date
  )
    ctx.throw(400, "Invalid date");
  return time;
}
function name(ctx, value, limit = 90) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit)
    ctx.throw(400, "Check the text fields");
  return value.trim();
}
function integer(ctx, value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    ctx.throw(400, "Invalid amount or identifier");
  return value;
}

async function report(ctx, outlet, db) {
  const from = ctx.query.from ?? indiaDay(),
    to = ctx.query.to ?? indiaDay();
  const start = day(ctx, from),
    end = day(ctx, to) + 86400000;
  if (start >= end || end - start > 93 * 86400000)
    ctx.throw(400, "Select 1 to 93 days");
  // Aggregate each ledger separately so joining multiple lines or expenses
  // cannot multiply a payment.
  const comparison = await db("outlets as o")
    .leftJoin(
      db("sales_tickets as st")
        .join("payments as sp", "sp.ticket_id", "st.id")
        .where("sp.paid_at", ">=", start)
        .where("sp.paid_at", "<", end)
        .select("st.outlet_id")
        .sum({ sales: "sp.amount" })
        .count({ bills: "sp.id" })
        .groupBy("st.outlet_id")
        .as("sales"),
      "sales.outlet_id",
      "o.id",
    )
    .leftJoin(
      db("expenses")
        .whereBetween("spent_on", [from, to])
        .whereNull("voided_at")
        .select("outlet_id")
        .sum({ spend: "amount" })
        .groupBy("outlet_id")
        .as("expense"),
      "expense.outlet_id",
      "o.id",
    )
    .select(
      "o.name",
      "o.code",
      db.raw(
        "coalesce(sales.sales,0) as sales, coalesce(sales.bills,0) as bills, coalesce(expense.spend,0) as spend",
      ),
    )
    .orderBy("o.id");
  const products = await db("menu_items as m")
    .join("menu_categories as c", "c.id", "m.category_id")
    .join("kitchen_stations as s", "s.id", "m.station_id")
    .where("m.outlet_id", outlet.id)
    .select(
      "m.id",
      "m.title",
      "m.price",
      "m.available",
      "m.updated_at as version",
      "c.name as category",
      "s.name as station",
      db.raw(
        "(select unit_cost from dish_costs where dish_id=m.id order by created_at desc limit 1) as cost",
      ),
    )
    .orderBy("m.title");
  const expenses = await db("expenses as e")
    .join("expense_categories as c", "e.category_id", "c.id")
    .where("e.outlet_id", outlet.id)
    .whereBetween("e.spent_on", [from, to])
    .select(
      "e.id",
      "e.spent_on as date",
      "c.name as category",
      "e.amount",
      "e.description",
      "e.void_reason as voidReason",
    )
    .orderBy("e.spent_on", "desc")
    .orderBy("e.id", "desc");
  const rows = await db("payments as p")
    .join("sales_tickets as t", "t.id", "p.ticket_id")
    .join("ticket_lines as l", "l.ticket_id", "t.id")
    .where("t.outlet_id", outlet.id)
    .where("p.paid_at", ">=", start)
    .where("p.paid_at", "<", end)
    .select(
      "t.id",
      "t.source",
      "t.gst_bps",
      "t.table_number",
      "t.created_at",
      "t.note",
      "p.id as payment",
      "p.paid_at",
      "p.method",
      "p.amount",
      "l.dish_id",
      "l.sold_title",
      "l.quantity",
      "l.unit_price",
      db.raw(
        `(select unit_cost from dish_costs where dish_id=l.dish_id and created_at<=t.created_at order by created_at desc limit 1) as cost`,
      ),
    )
    .orderBy("p.paid_at", "desc")
    .orderBy("l.position");
  const bills = new Map();
  for (const r of rows) {
    if (!bills.has(r.id))
      bills.set(r.id, {
        id: r.id,
        source: r.source,
        seat: r.table_number ? "Table " + r.table_number : "Takeaway",
        createdAt: r.created_at,
        note: r.note,
        payment: r.payment,
        paidAt: r.paid_at,
        method: r.method,
        gstBps: r.gst_bps,
        total: r.amount,
        lines: [],
      });
    bills.get(r.id).lines.push({
      id: r.dish_id,
      title: r.sold_title,
      qty: r.quantity,
      price: r.unit_price,
      cost: r.cost,
    });
  }
  const { orders } = await board(db, outlet.id);
  return {
    from,
    to,
    comparison,
    today: indiaDay(),
    outlet: outlet.name,
    code: outlet.code,
    orders,
    products,
    layout: await require("../pos/tables").read(db, outlet.id),
    devices: await require("../pos/stations").list(db, outlet),
    expenses,
    bills: [...bills.values()].map((b) => ({
      ...require("../pos/tax").breakdown(
        b.lines.reduce((n, l) => n + l.price * l.qty, 0),
        b.gstBps,
      ),
      ...b,
    })),
    categories: await db("menu_categories").orderBy("name").pluck("name"),
    stations: await db("kitchen_stations").orderBy("name").pluck("name"),
    expenseCategories: await db("expense_categories")
      .orderBy("name")
      .pluck("name"),
  };
}
async function product(ctx, outlet, db, app) {
  const b = ctx.request.body ?? {};
  const title = name(ctx, b.title),
    price = integer(ctx, b.price, 1, 1000000);
  if (typeof b.available !== "boolean") ctx.throw(400, "Choose availability");
  const scope = { outlet_id: outlet.id };
  let current;
  if (b.id !== undefined) {
    current = await db("menu_items")
      .where({ ...scope, id: integer(ctx, b.id, 1, Number.MAX_SAFE_INTEGER) })
      .first();
    if (!current) ctx.throw(404, "Unknown product");
    if (current.updated_at !== b.version)
      ctx.throw(409, "Product changed. Refresh and retry.");
  }
  const duplicate = await db("menu_items")
    .where(scope)
    .whereRaw("lower(title)=lower(?)", [title])
    .first();
  if (duplicate && duplicate.id !== current?.id)
    ctx.throw(409, "A product with this name already exists");
  const { resolve } = await catalog(app);
  const data = {
    outlet: outlet.id,
    title,
    price,
    available: b.available,
    category: await resolve("category", name(ctx, b.category, 60)),
    station: await resolve("station", name(ctx, b.station, 60)),
    updatedBy: ctx.state.user.id,
  };
  const dishes = query(app, "dish");
  const saved = current
    ? await dishes.update({ where: { id: current.id }, data })
    : await dishes.create({ data: { ...data, createdBy: ctx.state.user.id } });
  if (b.cost != null) {
    const unitCost = integer(ctx, b.cost, 0, 10000000);
    const last = await db("dish_costs")
      .where({ dish_id: saved.id })
      .orderBy("created_at", "desc")
      .first();
    if (last?.unit_cost !== unitCost)
      await query(app, "dish-cost").create({
        data: { dish: saved.id, unitCost, createdBy: ctx.state.user.id },
      });
  }
  return { id: saved.id };
}
async function expense(ctx, outlet, db, app) {
  const b = ctx.request.body ?? {};
  day(ctx, b.date);
  if (b.date > indiaDay()) ctx.throw(400, "Choose today or a past date");
  if (typeof b.key !== "string" || !/^[a-f0-9]{32}$/.test(b.key))
    ctx.throw(400, "Missing expense reference");
  const description = name(ctx, b.description, 180),
    amount = integer(ctx, b.amount, 1, 1000000000);
  const category = await (
    await catalog(app)
  ).resolve("expense-category", name(ctx, b.category, 60));
  const old = await db("expenses")
    .where({ outlet_id: outlet.id, request_key: b.key })
    .first();
  if (old) {
    if (
      old.category_id !== category ||
      old.spent_on !== b.date ||
      old.description !== description ||
      old.amount !== amount
    )
      ctx.throw(409, "Expense already recorded");
    return { id: old.id };
  }
  const saved = await query(app, "expense").create({
    data: {
      description,
      amount,
      category,
      outlet: outlet.id,
      spentOn: b.date,
      requestKey: b.key,
      createdBy: ctx.state.user.id,
    },
  });
  return { id: saved.id };
}
async function voidExpense(ctx, outlet, db) {
  const reason = name(ctx, ctx.request.body?.reason, 180);
  const changed = await db("expenses")
    .where({ id: ctx.params.id, outlet_id: outlet.id })
    .whereNull("voided_at")
    .update({
      voided_at: Date.now(),
      void_reason: reason,
      updated_at: Date.now(),
      updated_by_id: ctx.state.user.id,
    });
  if (!changed) ctx.throw(409, "Expense missing or already void");
  return { voided: true };
}

module.exports = (app) => {
  const endpoints = [
    [
      "GET",
      "/outlets",
      async (ctx) => {
        ctx.body = {
          outlets: await app.db
            .connection("outlets")
            .select("code", "name")
            .orderBy("id"),
          today: indiaDay(),
        };
      },
    ],
    ["GET", "/:code/report", report],
    ["POST", "/:code/tables", require("../pos/tables").save],
    ["POST", "/:code/devices", require("../pos/stations").configure],
    ["POST", "/:code/products", product],
    ["POST", "/:code/expenses", expense],
    ["POST", "/:code/expenses/:id/void", voidExpense],
  ];
  app.server.routes({
    type: "admin",
    prefix: "/office-api",
    routes: endpoints.map(([method, path, handler]) => ({
      method,
      path,
      config: { policies: ["admin::isAuthenticatedAdmin"] },
      async handler(ctx) {
        ctx.set("Cache-Control", "no-store");
        if (
          !ctx.state.user?.roles?.some((r) => r.code === "strapi-super-admin")
        )
          ctx.throw(403, "Owner access required");
        if (!ctx.params.code) return handler(ctx);
        const outlet = await app.db
          .connection("outlets")
          .where({ code: ctx.params.code })
          .first();
        if (!outlet) ctx.throw(404, "Unknown outlet");
        ctx.body = await app.db.transaction(({ trx }) =>
          handler(ctx, outlet, trx, app),
        );
      },
    })),
  });
};

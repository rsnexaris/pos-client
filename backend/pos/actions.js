"use strict";
const { createHash } = require("node:crypto");
const stages = ["Queued", "Preparing", "Ready", "Served", "Paid"];
const { menuQuery, board, submit, advance } = require("./orders");
module.exports = {
  move: require("./orders").move,
  pickup: require("./pickups").pickup,
  receipt: async (ctx, outlet) => {
    if (!["Captain", "Cashier"].includes(ctx.state.pos.persona))
      ctx.throw(403, "Staff bills only");
    const id = Number(ctx.params.id);
    if (!Number.isSafeInteger(id) || id < 1)
      ctx.throw(400, "Invalid ticket number");
    const [receipt] = await require("./orders").tickets(
      strapi.db.connection,
      outlet.id,
      true,
      id,
    );
    if (!receipt) ctx.throw(404, "Paid ticket not found");
    ctx.body = receipt;
  },
  read: async (ctx, outlet, staff) => {
    ctx.body = await strapi.db.transaction(async ({ trx }) => {
      const user = ctx.state.pos;
      const reporting = ["StoreAdmin", "BusinessOwner"].includes(user.persona);
      const menu = reporting ? [] : await menuQuery(trx, outlet.id);
      const summary = reporting
        ? { orders: [] }
        : staff
          ? await board(
              trx,
              outlet.id,
              ["Captain", "Cashier"].includes(user.persona),
            )
          : {};
      if (staff && !reporting)
        summary.tables = (
          await require("./tables").read(trx, outlet.id)
        ).tables;
      if (user.persona === "Captain") {
        delete summary.cash;
        delete summary.count;
        summary.alerts = await require("./pickups").alerts(trx, outlet);
      }
      if (reporting) {
        const start =
          Math.floor((Date.now() + 19800000) / 86400000) * 86400000 - 19800000;
        const totals = trx("outlets as o")
          .leftJoin("sales_tickets as t", "t.outlet_id", "o.id")
          .leftJoin("payments as p", function () {
            this.on("p.ticket_id", "t.id")
              .andOnVal("p.paid_at", ">=", start)
              .andOnVal("p.paid_at", "<", start + 86400000);
          })
          .select("o.name")
          .count({ bills: "p.id" })
          .sum({ sales: "p.amount" })
          .groupBy("o.id")
          .orderBy("o.name");
        if (user.persona === "StoreAdmin") totals.where("o.id", outlet.id);
        summary.daily = await totals;
      }
      return {
        persona: user.persona,
        userName: user.name,
        ...(user.expires ? { userId: user.id } : {}),
        ...(user.persona === "Cashier"
          ? { syncVersion: 1, serverTime: Date.now() }
          : {}),
        outlet: outlet.code,
        outletName: outlet.name,
        gstBps: require("./tax").rateFor(outlet.code),
        menu,
        ...summary,
      };
    });
  },
  edit: async (ctx, outlet, staff) => {
    if (!staff) ctx.throw(403, "Staff only");
    return module.exports.order(ctx, outlet, staff, Number(ctx.params.id));
  },
  order: async (ctx, outlet, staff, editId = null) => {
    const { key, seat, items, note = "" } = ctx.request.body || {};
    if (
      (editId == null
        ? typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)
        : !Number.isSafeInteger(editId) || editId < 1) ||
      typeof seat !== "string" ||
      !(seat === "Takeaway" || (staff && /^Table [1-9]\d{0,2}$/.test(seat))) ||
      typeof note !== "string" ||
      note.length > 180 ||
      !Array.isArray(items) ||
      (!items.length &&
        !(editId && ctx.request.body.cancelUnavailable === true)) ||
      items.length > 50
    )
      ctx.throw(400, "Check order details");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ seat, note, items }))
      .digest("hex");
    const ids = new Set();
    for (const item of items) {
      if (
        !Number.isSafeInteger(item?.id) ||
        ids.has(item.id) ||
        !Number.isInteger(item.qty) ||
        item.qty < 1 ||
        item.qty > 99
      )
        ctx.throw(400, "Invalid item or quantity");
      ids.add(item.id);
    }
    ctx.body = await submit(
      strapi,
      ctx,
      outlet,
      staff ? "staff" : "kiosk",
      fingerprint,
      editId,
    );
  },
  update: async (ctx, outlet, staff) => {
    if (!staff) ctx.throw(403, "Staff only");
    const { stage, amount, cash, method = "Cash" } = ctx.request.body || {};
    const index = stages.indexOf(stage);
    if (index < 0 || index >= 4 || !/^\d+$/.test(ctx.params.id))
      ctx.throw(400, "Invalid transition");
    const paid = amount ?? cash;
    if (
      index === 3 &&
      (!Number.isSafeInteger(paid) ||
        paid <= 0 ||
        !["Cash", "UPI", "Card"].includes(method) ||
        (method !== "Cash" && cash !== undefined))
    )
      ctx.throw(400, "Check payment method and amount");
    ctx.body = await advance(
      strapi,
      ctx,
      outlet.id,
      Number(ctx.params.id),
      stage,
      stages[index + 1],
      paid,
      method,
    );
  },
};

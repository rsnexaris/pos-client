"use strict";
const { createHash } = require("node:crypto");
const actions = require("./actions");
const kitchen = ["Queued", "Preparing", "Ready", "Served"];
const { totalFor } = require("./orders");

// One ticket per atomic request. The reply can be lost after commit, so each
// event also has a durable key independent of the HTTP request and batch size.
async function sync(ctx, outlet, staff) {
  if (!staff) ctx.throw(403, "Staff only");
  const { outlet: code, ticketId, events } = ctx.request.body ?? {};
  if (code !== outlet.code) ctx.throw(403, "Outlet changed");
  if (
    !Array.isArray(events) ||
    !events.length ||
    events.length > 5 ||
    (ticketId != null && (!Number.isSafeInteger(ticketId) || ticketId < 1))
  )
    ctx.throw(400, "Invalid sync request");
  ctx.body = await strapi.db.transaction(async ({ trx }) => {
    let id = ticketId;
    const seen = new Set();
    for (const event of events) {
      const { key, at, body } = event ?? {};
      if (
        typeof key !== "string" ||
        !/^[a-f0-9]{32}$/.test(key) ||
        seen.has(key) ||
        !Number.isSafeInteger(at) ||
        at < 1577836800000 ||
        at > Date.now() + 300000 ||
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
      )
        ctx.throw(400, "Invalid event or device time");
      seen.add(key);
      const create = body.items !== undefined;
      if (create !== (id == null) || (create && key !== body.key))
        ctx.throw(400, "Invalid event order");
      const hash = createHash("sha256")
        .update(JSON.stringify({ code, at, body }))
        .digest("hex");
      const receipt = await trx("mobile_events")
        .where({ event_key: key })
        .first();
      if (receipt) {
        if (receipt.digest !== hash || (!create && receipt.ticket_id !== id))
          ctx.throw(409, "Event key already used");
        id = receipt.ticket_id;
        continue;
      }
      const request = {
        request: { body },
        throw: ctx.throw.bind(ctx),
        params: { id: String(id) },
        recordedAt: new Date(at),
      };
      if (create) {
        await actions.order(request, outlet, true);
        id = request.body.id;
      } else {
        const ticket = await trx("sales_tickets")
          .where({ id, outlet_id: outlet.id })
          .first();
        if (
          !ticket ||
          (ticket.document_id !== body.documentId && body.documentId != null)
        )
          ctx.throw(409, "Ticket changed");
        if (body.stage === "Served" && at < ticket.created_at - 300000)
          ctx.throw(400, "Check device time");
        // If another terminal already completed this kitchen step, keep its
        // progress. Cash always needs its own, exact acknowledgement.
        const stage = kitchen.indexOf(body.stage);
        if (
          stage < 0 ||
          body.stage === "Served" ||
          kitchen.indexOf(ticket.stage) <= stage
        )
          await actions.update(request, outlet, true);
      }
      await trx("mobile_events").insert({
        event_key: key,
        ticket_id: id,
        digest: hash,
        occurred_at: at,
        received_at: Date.now(),
      });
    }
    const ticket = await trx("sales_tickets")
      .where({ id, outlet_id: outlet.id })
      .first();
    if (!ticket) ctx.throw(409, "Ticket changed");
    const paid = await trx("payments").where({ ticket_id: id }).first();
    return {
      id,
      documentId: ticket.document_id,
      stage: paid ? "Paid" : ticket.stage,
      total: await totalFor(trx, id),
      ack: [...seen],
    };
  });
}
module.exports = sync;

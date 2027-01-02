"use strict";
const users = require("../../../../pos/users");
const actions = require("../../../../pos/actions");
function protect(handler) {
  return async (ctx) => {
    const u = await users.identity(ctx);
    if (u.persona === "Kitchen") ctx.throw(401, "Station access only");
    if (
      !["Kiosk", "Cashier", "Captain", "StoreAdmin", "BusinessOwner"].includes(
        u.persona,
      )
    )
      ctx.throw(403, "Unknown persona");
    if (
      ["StoreAdmin", "BusinessOwner"].includes(u.persona) &&
      handler !== actions.read
    )
      ctx.throw(403, "Reporting access only");
    if (u.persona === "Captain") {
      if (handler === actions.update && ctx.request.body?.stage !== "Ready")
        ctx.throw(403, "Captains can only mark ready tickets served");
      if (
        handler !== actions.update &&
        handler !== actions.read &&
        handler !== actions.receipt &&
        handler !== actions.order &&
        handler !== actions.edit &&
        handler !== actions.move &&
        handler !== actions.pickup
      )
        ctx.throw(403, "Captain access only");
    }
    if (handler === actions.pickup && u.persona !== "Captain")
      ctx.throw(403, "Captain only");
    await handler(
      ctx,
      { id: u.outlet_id, code: u.code, name: u.outletName },
      u.persona !== "Kiosk",
    );
  };
}
module.exports = {
  notifications: require("../../../../pos/notifications").watch,
  login: users.login,
  logout: users.logout,
  station: require("../../../../pos/stations").display,
  sync: protect(require("../../../../pos/sync")),
  read: protect(actions.read),
  receipt: protect(actions.receipt),
  order: protect(actions.order),
  move: protect(actions.move),
  edit: protect(actions.edit),
  update: protect(actions.update),
  pickup: protect(actions.pickup),
};

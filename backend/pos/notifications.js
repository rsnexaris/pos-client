"use strict";
const { createHash } = require("node:crypto");
const { identity } = require("./users");
const { alerts } = require("./pickups");

// Long polls never hold a SQLite connection. Wake only the affected outlet
// after commit. The full outstanding queue repairs missed events on reconnect.
const listeners = new Map();
function changed(id) {
  for (const wake of listeners.get(id) ?? []) wake();
}
async function watch(ctx) {
  const user = await identity(ctx);
  if (user.persona !== "Captain") ctx.throw(403, "Captain only");
  const id = user.outlet_id;
  const snapshot = async () => {
    const queue = await alerts(strapi.db.connection, { id });
    return {
      alerts: queue,
      cursor: createHash("sha256").update(JSON.stringify(queue)).digest("hex"),
    };
  };
  if (!ctx.query.cursor) {
    ctx.body = await snapshot();
    return;
  }
  let wake;
  const pending = new Promise((resolve) => {
    wake = resolve;
  });
  const group = listeners.get(id) ?? new Set();
  if (group.size >= 200) ctx.throw(429, "Too many open requests");
  listeners.set(id, group);
  group.add(wake);
  ctx.res.once("close", wake);
  const timer = setTimeout(wake, 22000);
  try {
    const current = await snapshot();
    if (current.cursor !== ctx.query.cursor) {
      ctx.body = current;
      return;
    }
    await pending;
    if (ctx.res.destroyed) return;
    const fresh = await identity(ctx);
    if (fresh.outlet_id !== id || fresh.persona !== "Captain")
      ctx.throw(403, "Access changed");
    ctx.body = await snapshot();
  } finally {
    clearTimeout(timer);
    ctx.res.off("close", wake);
    group.delete(wake);
    if (!group.size) listeners.delete(id);
  }
}
module.exports = { watch, changed };

"use strict";

const query = (app, name) => app.db.query(`api::${name}.${name}`);

// Cache lookups only during a single import, never across transactions.
async function catalog(app) {
  const outlets = new Map(
    (await query(app, "outlet").findMany()).map((o) => [o.code, o.id]),
  );
  const cache = new Map();
  async function resolve(type, name) {
    const key = type + ":" + name;
    if (!cache.has(key)) {
      const q = query(app, type);
      const record =
        (await q.findOne({ where: { name } })) ||
        (await q.create({ data: { name } }));
      cache.set(key, record.id);
    }
    return cache.get(key);
  }
  function outlet(code) {
    if (!outlets.has(code)) throw Error("Unknown outlet " + code);
    return outlets.get(code);
  }
  return { outlet, resolve };
}

async function importLegacy(app, trx, directory) {
  if (!(await trx.schema.hasTable("pos_import_dishes"))) return;
  const { outlet, resolve } = directory;
  for (const { outlet: code, category, station, ...row } of await trx(
    "pos_import_dishes",
  )) {
    await trx("menu_items").insert({
      ...row,
      outlet_id: outlet(code),
      category_id: await resolve("category", category),
      station_id: await resolve("station", station),
    });
  }
  for (const {
    outlet: code,
    seat,
    lines,
    total,
    paid_at,
    stage,
    request_key,
    ...row
  } of await trx("pos_import_tickets")) {
    const [, source, key] = request_key.split(":");
    await trx("sales_tickets").insert({
      ...row,
      outlet_id: outlet(code),
      source,
      request_key: key,
      table_number: seat === "Takeaway" ? null : Number(seat.slice(6)),
      stage: stage === "Paid" ? "Served" : stage,
    });
    for (const [index, l] of JSON.parse(lines).entries()) {
      await query(app, "ticket-line").create({
        data: {
          ticket: row.id,
          position: index + 1,
          dish: l.id,
          soldTitle: l.title,
          station: await resolve("station", l.station),
          quantity: l.qty,
          unitPrice: l.price,
        },
      });
    }
    if (paid_at != null)
      await query(app, "payment").create({
        data: {
          ticket: row.id,
          method: "Cash",
          amount: total,
          paidAt: new Date(paid_at),
        },
      });
  }
  await trx.schema.dropTable("pos_import_tickets");
  await trx.schema.dropTable("pos_import_dishes");
}

// Strapi's document transformer skips useJoinTable:false fields. Resolve the
// admin's document links explicitly before validating single-column FKs.
async function resolveDishLinks(app, data) {
  const { ValidationError } = require("@strapi/utils").errors;
  for (const field of ["outlet", "category", "station"]) {
    if (!(field in data)) continue;
    const input = data[field];
    const links = input?.connect ?? input?.set ?? input;
    const values = Array.isArray(links) ? links : [links];
    if (
      !values.length &&
      Array.isArray(input?.connect) &&
      !input.disconnect?.length
    ) {
      delete data[field];
      continue;
    }
    const ref = values[0];
    if (values.length !== 1 || !ref)
      throw new ValidationError("Select one " + field);
    const identifier = ref.documentId ?? ref.id ?? ref;
    const where =
      typeof identifier === "number"
        ? { id: identifier }
        : { documentId: identifier };
    if (typeof identifier !== "number" && typeof identifier !== "string")
      throw new ValidationError("Invalid " + field);
    const record = await query(app, field).findOne({ where, select: ["id"] });
    if (!record) throw new ValidationError("Unknown " + field);
    data[field] = record.id;
  }
}
module.exports = { query, catalog, importLegacy, resolveDishLinks };

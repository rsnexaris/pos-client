"use strict";

// Strapi generates nullable FK columns with SET NULL. Reject orphaned records
// and enforce the pilot's keys even for writes outside the document service.
module.exports = async function install(trx) {
  await trx.raw(`CREATE TABLE IF NOT EXISTS mobile_events (
    event_key TEXT PRIMARY KEY NOT NULL,
    ticket_id INTEGER NOT NULL REFERENCES sales_tickets(id) ON DELETE RESTRICT,
    digest TEXT NOT NULL, occurred_at INTEGER NOT NULL, received_at INTEGER NOT NULL
  )`);
  await trx.raw(
    "CREATE INDEX IF NOT EXISTS mobile_ticket ON mobile_events(ticket_id)",
  );
  await trx.raw(`CREATE TABLE IF NOT EXISTS ticket_voids (
    ticket_id INTEGER PRIMARY KEY REFERENCES sales_tickets(id),
    reason TEXT NOT NULL, actor INTEGER, voided_at INTEGER NOT NULL)`);
  await require("./stations").install(trx);
  const keys = {
    dish_costs: ["dish_id,created_at"],
    expenses: ["outlet_id,request_key"],
    expense_categories: ["name"],
    outlets: ["code"],
    menu_categories: ["name"],
    kitchen_stations: ["name"],
    menu_items: ["outlet_id,title"],
    sales_tickets: ["outlet_id,source,request_key"],
    ticket_lines: ["ticket_id,position", "ticket_id,dish_id"],
    payments: ["ticket_id"],
  };
  for (const [table, groups] of Object.entries(keys)) {
    for (const cols of groups) {
      await trx.raw(
        `CREATE UNIQUE INDEX IF NOT EXISTS pos_${table}_${cols.replaceAll(",", "_")} ON ${table}(${cols})`,
      );
    }
  }
  await trx.raw(`CREATE TABLE IF NOT EXISTS outlet_layouts (
    outlet_id INTEGER PRIMARY KEY REFERENCES outlets(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, layout TEXT NOT NULL)`);
  await trx.raw(`CREATE TABLE IF NOT EXISTS ticket_edits (
    ticket_id INTEGER NOT NULL REFERENCES sales_tickets(id), version INTEGER NOT NULL,
    previous TEXT NOT NULL, actor INTEGER, edited_at INTEGER NOT NULL, active INTEGER NOT NULL,
    PRIMARY KEY(ticket_id,version))`);
  for (const name of [
    "pos_payments_INSERT",
    "pos_payments_UPDATE",
    "pos_lock_ticket_lines_DELETE",
    "pos_ticket_state",
    "pos_sales_tickets_UPDATE",
    "pos_sales_tickets_INSERT",
  ])
    await trx.raw("DROP TRIGGER IF EXISTS " + name);
  const editing = (
    id,
  ) => `EXISTS(SELECT 1 FROM ticket_edits e JOIN sales_tickets t ON t.id=e.ticket_id
    WHERE e.ticket_id=${id} AND e.active=1 AND t.stage IN ('Queued','Preparing','Ready','Served')
    AND NOT EXISTS(SELECT 1 FROM ticket_voids WHERE ticket_id=t.id)
    AND NOT EXISTS(SELECT 1 FROM payments WHERE ticket_id=t.id))`;
  await trx.raw(`CREATE TRIGGER pos_lock_ticket_lines_DELETE BEFORE DELETE ON ticket_lines
    WHEN NOT (${editing("OLD.ticket_id")}) BEGIN SELECT RAISE(ABORT,'Immutable sale record'); END`);
  const rules = {
    dish_costs:
      "NEW.dish_id IS NOT NULL AND NEW.created_at IS NOT NULL AND typeof(NEW.unit_cost)='integer' AND NEW.unit_cost BETWEEN 0 AND 10000000",
    expenses: `NEW.outlet_id IS NOT NULL AND NEW.category_id IS NOT NULL AND length(NEW.request_key)>0
      AND length(trim(NEW.description))>0 AND date(NEW.spent_on)=NEW.spent_on
      AND typeof(NEW.amount)='integer' AND NEW.amount BETWEEN 1 AND 1000000000
      AND ((NEW.voided_at IS NULL AND NEW.void_reason IS NULL) OR (NEW.voided_at IS NOT NULL AND length(trim(NEW.void_reason))>0))`,
    expense_categories: "length(trim(NEW.name))>0",
    outlets: "NEW.code IS NOT NULL AND NEW.name IS NOT NULL",
    menu_categories: "length(trim(NEW.name)) > 0",
    kitchen_stations: "length(trim(NEW.name)) > 0",
    menu_items: `NEW.outlet_id IS NOT NULL AND NEW.category_id IS NOT NULL AND NEW.station_id IS NOT NULL
      AND length(trim(NEW.title)) > 0 AND NEW.available IN (0,1)
      AND typeof(NEW.price)='integer' AND NEW.price BETWEEN 1 AND 1000000`,
    sales_tickets: `NEW.outlet_id IS NOT NULL AND NEW.source IN ('staff','kiosk')
      AND length(NEW.request_key)>0 AND length(NEW.fingerprint)>0
      AND (NEW.table_number IS NULL OR (typeof(NEW.table_number)='integer' AND NEW.table_number BETWEEN 1 AND 999))
      AND NEW.stage IN ('Queued','Preparing','Ready','Served')`,
    ticket_lines: `NEW.station_id IS NOT NULL AND length(NEW.sold_title)>0
      AND typeof(NEW.quantity)='integer' AND NEW.quantity BETWEEN 1 AND 99
      AND typeof(NEW.position)='integer' AND NEW.position BETWEEN 1 AND 50
      AND typeof(NEW.unit_price)='integer' AND NEW.unit_price BETWEEN 1 AND 1000000
      AND EXISTS(SELECT 1 FROM sales_tickets t JOIN menu_items d ON d.outlet_id=t.outlet_id
                 WHERE t.id=NEW.ticket_id AND d.id=NEW.dish_id)
      AND NOT EXISTS(SELECT 1 FROM payments WHERE ticket_id=NEW.ticket_id)`,
    payments: `NEW.method IN ('Cash','UPI','Card') AND NEW.paid_at IS NOT NULL AND NEW.amount BETWEEN 1 AND 100000000
      AND EXISTS(SELECT 1 FROM sales_tickets WHERE id=NEW.ticket_id AND stage='Served')
      AND NEW.amount=(SELECT SUM(quantity*unit_price) + 2 * CAST((SUM(quantity*unit_price) * coalesce(t.gst_bps,0) + 5000) / 10000 AS INTEGER) FROM ticket_lines JOIN sales_tickets t ON t.id=ticket_id WHERE ticket_id=NEW.ticket_id GROUP BY t.gst_bps)`,
  };
  for (const [table, rule] of Object.entries(rules)) {
    for (const op of ["INSERT", "UPDATE"]) {
      const guard =
        table === "sales_tickets" && op === "INSERT"
          ? " AND (NEW.source='staff' OR NEW.table_number IS NULL)"
          : "";
      await trx.raw(`CREATE TRIGGER IF NOT EXISTS pos_${table}_${op} BEFORE ${op} ON ${table}
        WHEN NOT coalesce((${rule}${guard}),0) BEGIN SELECT RAISE(ABORT,'Invalid ${table}'); END`);
    }
  }
  await trx.raw(`CREATE TRIGGER IF NOT EXISTS pos_fixed_outlet BEFORE UPDATE OF outlet_id ON menu_items
    WHEN OLD.outlet_id IS NOT NEW.outlet_id BEGIN SELECT RAISE(ABORT,'Cannot move a menu item'); END`);
  for (const table of ["ticket_lines", "payments", "dish_costs"]) {
    for (const op of ["UPDATE", "DELETE"]) {
      await trx.raw(`CREATE TRIGGER IF NOT EXISTS pos_lock_${table}_${op} BEFORE ${op} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Immutable sale record'); END`);
    }
  }
  await trx.raw(`CREATE TRIGGER IF NOT EXISTS pos_fixed_station BEFORE UPDATE OF name ON kitchen_stations
    WHEN OLD.name IS NOT NEW.name AND EXISTS (SELECT 1 FROM ticket_lines WHERE station_id=OLD.id)
    BEGIN SELECT RAISE(ABORT,'Create a new station to preserve sale history'); END`);
  await trx.raw(`CREATE TRIGGER IF NOT EXISTS pos_ticket_state BEFORE UPDATE ON sales_tickets
    WHEN EXISTS(SELECT 1 FROM ticket_voids WHERE ticket_id=OLD.id) OR NEW.outlet_id IS NOT OLD.outlet_id OR NEW.source IS NOT OLD.source OR NEW.request_key IS NOT OLD.request_key
    OR NEW.gst_bps IS NOT OLD.gst_bps OR NEW.fingerprint IS NOT OLD.fingerprint OR NOT (
      (NEW.stage=OLD.stage AND NEW.note IS OLD.note
        AND EXISTS(SELECT 1 FROM ticket_edits e WHERE e.ticket_id=OLD.id AND e.active=2)
        AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.ticket_id=OLD.id)) OR
      ((NEW.stage=OLD.stage OR (OLD.stage IN ('Ready','Served') AND NEW.stage='Preparing'))
        AND ${editing("OLD.id")}) OR
      (NEW.table_number IS OLD.table_number AND NEW.note IS OLD.note AND ((OLD.stage='Queued' AND NEW.stage='Preparing')
      OR (OLD.stage='Preparing' AND NEW.stage='Ready') OR (OLD.stage='Ready' AND NEW.stage='Served'))))
    BEGIN SELECT RAISE(ABORT,'Invalid order change'); END`);
  await trx.raw(
    "CREATE INDEX IF NOT EXISTS pos_expenses_by_day ON expenses(outlet_id,spent_on)",
  );
  await trx.raw(
    "CREATE INDEX IF NOT EXISTS pos_payment_time ON payments(paid_at)",
  );
};

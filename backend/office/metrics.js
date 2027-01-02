const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);
function metrics({ bills, expenses, orders }) {
  const sales = sum(bills, (b) => b.total),
    tax = sum(bills, (b) => (b.cgst || 0) + (b.sgst || 0)),
    spend = sum(
      expenses.filter((e) => !e.voidReason),
      (e) => e.amount,
    );
  const byDish = new Map(),
    byDay = new Map();
  let missing = 0,
    cost = 0;
  for (const b of bills) {
    const date = new Date(b.paidAt + 19800000).toISOString().slice(0, 10);
    byDay.set(date, (byDay.get(date) || 0) + b.total);
    for (const l of b.lines) {
      if (l.cost == null) missing += l.qty;
      else cost += l.qty * l.cost;
      const item = byDish.get(l.id) || {
        title: l.title,
        qty: 0,
        sales: 0,
        cost: 0,
      };
      item.qty += l.qty;
      item.sales += l.price * l.qty;
      if (l.cost == null) item.cost = null;
      else if (item.cost !== null) item.cost += l.cost * l.qty;
      byDish.set(l.id, item);
    }
  }
  return {
    sales,
    tax,
    spend,
    missing,
    cost: missing ? null : cost,
    net: missing ? null : sales - tax - cost - spend,
    outstanding: sum(orders, (o) => o.total),
    items: [...byDish.values()].sort((a, b) => b.sales - a.sales),
    byDay,
  };
}
function csv(rows) {
  return rows
    .map((row) =>
      row
        .map((value) => {
          let s = String(value ?? "");
          if (typeof value === "string" && /^\s*[=+@-]/.test(s)) s = "'" + s;
          return '"' + s.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
module.exports = { metrics, csv };

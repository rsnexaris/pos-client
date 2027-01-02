const { test } = require("node:test");
const assert = require("node:assert/strict");
const { metrics, csv } = require("../office/metrics");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { transformSync } = require("esbuild");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const file = require.resolve("../office/main.jsx");
const views = {};
const { code } = transformSync(fs.readFileSync(file, "utf8"), {
  loader: "jsx",
  format: "cjs",
  target: "node22",
});
new Function("require", "module", code)(createRequire(file), views);
const dish = {
  id: 1,
  title: "Ghee roast",
  qty: 2,
  price: 29900,
  cost: 10500,
  category: "Starters",
  station: "Coastal",
  available: true,
};
const bill = {
  id: 1,
  seat: "Table 12",
  total: 59800,
  lines: [dish],
  payment: 2,
  paidAt: Date.now(),
  method: "Cash",
};
const data = {
  devices: [],
  comparison: [{ name: "Coastal 24", sales: 59800, bills: 1, spend: 5800 }],
  bills: [bill],
  orders: [{ ...bill, payment: null, createdAt: Date.now(), stage: "Queued" }],
  expenses: [
    { id: 1, description: "Power", amount: 5800, category: "Utilities" },
    { id: 2, amount: 999, voidReason: "Duplicate" },
  ],
  products: [dish],
  today: "2026-12-28",
  to: "2026-12-28",
  outlet: "Coastal 24",
  categories: ["Starters"],
  stations: ["Coastal"],
  expenseCategories: [],
};
test("sales, expense voids and incomplete cost coverage", () => {
  const m = metrics(data);
  assert.equal(m.net, 33000);
  assert.equal(m.outstanding, 59800);
  assert.equal(m.spend, 5800);
  const incomplete = metrics({
    ...data,
    bills: [{ ...bill, lines: [{ ...dish, cost: null }] }],
  });
  assert.equal(incomplete.net, null);
  assert.equal(incomplete.cost, null);
  assert.equal(incomplete.missing, 2);
  assert.equal(csv([["=example", 'A"B', -5]]), '"\'=example","A""B","-5"');
});
test("render owner pages, forms and receipt", () => {
  for (const [name, expected] of Object.entries({
    Login: "Open office",
    Sales: "Total collected",
    Billing: "Paid bills",
    Products: "Ghee roast",
    Costs: "Power",
    Reports: "Contribution",
    Stations: "Assign a device",
    Tables: "Save layout",
    ProductForm: "Edit product",
    ExpenseForm: "Record expense",
    Bill: "Payment",
  })) {
    const rendered = renderToStaticMarkup(
      React.createElement(views.exports[name], {
        data,
        m: metrics(data),
        p: dish,
        b: bill,
      }),
    );
    assert.ok(rendered.includes(expected), name);
  }
});

test("open bills in the owner portal have no ticket actions", () => {
  for (const stage of ["Queued", "Preparing", "Ready", "Served"]) {
    const html = renderToStaticMarkup(
      React.createElement(views.exports.Bill, {
        data,
        b: { ...data.orders[0], stage },
      }),
    );
    assert.match(html, /OPEN ORDER/);
    assert.doesNotMatch(
      html,
      /Move table|Collect payment|Start preparing|Mark ready|Mark served|Edit ticket|Payment mode/,
    );
  }
});

test("Coastal receipt shows GST, IST and extended prices, with isolated branding", () => {
  const b = {
    ...bill,
    paidAt: Date.parse("2027-01-01T19:30:00Z"),
    lines: [{ ...dish, qty: 2, price: 51500 }],
    ...require("../pos/tax").breakdown(103000, 250),
  };
  const render = (data, b) =>
    renderToStaticMarkup(React.createElement(views.exports.Bill, { data, b }));
  const html = render(data, b);
  for (const value of [
    "Coastal 24",
    "a unit of Smera Elite Eateries PVT LTD",
    "GSTIN: 29ABNCS7194Q1ZZ",
    "2027-01-02",
    "01:00:00",
    "Cash",
    "2 × Ghee roast",
    "₹1,030.00",
    "CGST (2.5%)",
    "SGST (2.5%)",
    "₹1,081.50",
  ])
    assert.ok(html.includes(value), value);
  assert.equal(html.split("₹25.75").length, 3);
  assert.doesNotMatch(
    render({ ...data, outlet: "Aisir Veg" }, bill),
    /GSTIN|Smera|CGST|SGST/,
  );
  assert.doesNotMatch(render(data, bill), /CGST|SGST/);
  assert.equal(metrics({ ...data, bills: [b] }).net, 103000 - 21000 - 5800);
});

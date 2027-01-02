import React, { useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { metrics, csv } from "./metrics";
const money = (n) =>
  n == null
    ? "—"
    : (n < 0 ? "−" : "") +
      "₹" +
      (Math.abs(n) / 100).toLocaleString("en-IN", {
        minimumFractionDigits: n % 100 ? 2 : 0,
        maximumFractionDigits: 2,
      });
const paise = (s) => Math.round(Number(s) * 100);
const time = (t) =>
  new Date(t).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
const nonce = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
const tabs = [
  "Overview",
  "Bill history",
  "Products",
  "Costs",
  "Reports",
  "Stations",
  "Tables",
];
const icons = [
  "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  "M5 3h14v18l-3-2-4 2-4-2-3 2z M9 8h6 M9 12h6",
  "M2 17h20 M4 15a8 8 0 0 1 16 0 M12 7V4 M10 4h4 M5 20h14",
  "M3 7h18v13H3z M3 7V5l14-3v5 M21 11h-6v5h6",
  "M4 20V4 M4 20h17 M9 16v-5 M14 16V5 M19 16V8",
  "M4 8a9 9 0 1 1 0 8 M4 3v6h6",
  "M10 4H4v16h6 M9 12h12 M16 7l5 5-5 5",
  "M3 7h18v5H3z M5 12v7 M19 12v7 M9 12v4 M15 12v4",
];
function Icon({ i }) {
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[i]} />
    </svg>
  );
}
function Brand() {
  return (
    <div className="brand">
      <div className="logo">
        <Icon i={2} />
      </div>
      Restaurant Office
    </div>
  );
}
async function http(path, token, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout?.(20000),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json)
    throw Object.assign(
      new Error(
        response.status === 403
          ? "Super Admin access required."
          : json?.error?.message ||
              "Could not reach Restaurant Office. Check Strapi.",
      ),
      { status: response.status },
    );
  return json;
}
function Login({ enter, message }) {
  const [error, setError] = useState(message),
    [busy, setBusy] = useState(false);
  async function login(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const credentials = Object.fromEntries(new FormData(e.currentTarget));
      const deviceId = nonce().replace(
        /^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/,
        "$1-$2-4$3-8$4-$5",
      );
      const { data } = await http("/admin/login", null, {
        ...credentials,
        deviceId,
      });
      const info = await http("/office-api/outlets", data.token).catch(
        (err) => {
          if (err.status === 404)
            throw Error(
              "Restart the Strapi backend to activate the office API.",
            );
          throw err;
        },
      );
      if (!info?.outlets?.length) throw Error("No outlets configured.");
      enter({
        ...info,
        deviceId,
        token: data.token,
        userId: data.user.id,
        user: data.user.firstname || "Owner",
      });
    } catch (e) {
      setError(e.status === 400 ? "Check your email and password." : e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <form className="card" onSubmit={login}>
        <Brand />
        <h1>Sign in</h1>
        <p>Use your Strapi Super Admin account.</p>
        <label>
          Email
          <input name="email" autoComplete="username" required type="email" />
        </label>
        <label>
          Password
          <input
            name="password"
            autoComplete="current-password"
            required
            type="password"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy}>
          {busy ? "Signing in…" : "Open office →"}
        </button>
      </form>
    </main>
  );
}
function CounterForm({ device, stations, main, save, busy, onDone }) {
  const [fallback, setFallback] = useState(device?.defaultCounter ?? false);
  const [selected, select] = useState(
    (device?.stations ?? []).filter((s) => stations.includes(s)),
  );
  async function submit(e) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const input = {
      action: device ? "edit" : "assign",
      defaultCounter: fallback,
      stations: selected,
    };
    if (device) input.id = device.id;
    else input.label = data.get("label");
    if (fallback && main && device?.id !== main.id) {
      if (
        !confirm(
          "Replace " +
            main.label +
            " as main counter? It will receive only its selected stations, or stay idle if it has none.",
        )
      )
        return;
      input.replaceDefault = main.id;
    }
    if (
      !fallback &&
      device?.defaultCounter &&
      !confirm(
        "Remove the main counter? Unassigned stations will have no display.",
      )
    )
      return;
    const result = await save(
      "/devices",
      input,
      device ? "Counter updated" : "Device assigned",
    );
    if (result) onDone(result.key);
  }
  return (
    <form className="card counter" onSubmit={submit}>
      <h2>{device ? "Edit " + device.label : "Assign a device"}</h2>
      {!device && (
        <label>
          Device name
          <input
            name="label"
            required
            maxLength={50}
            placeholder="Main kitchen"
          />
        </label>
      )}
      <label className="choice">
        <input
          type="checkbox"
          checked={fallback}
          onChange={(e) => setFallback(e.target.checked)}
        />
        Main counter (default)
      </label>
      <p>
        {fallback
          ? "Receives every station without a secondary counter. With no other assignments, all orders arrive here."
          : "Choose one or more stations for this counter."}
      </p>
      <fieldset>
        <legend>
          {fallback
            ? "Stations if moved to secondary (optional)"
            : "Assigned stations"}
        </legend>
        {stations.map((s) => (
          <label key={s} className="choice">
            <input
              type="checkbox"
              checked={selected.includes(s)}
              onChange={(e) =>
                select(
                  e.target.checked
                    ? [...selected, s]
                    : selected.filter((x) => x !== s),
                )
              }
            />
            {s}
          </label>
        ))}
        {!stations.length && <small>No products have been routed yet.</small>}
      </fieldset>
      <button disabled={busy || (!fallback && !selected.length)}>
        {device ? "Save assignments" : "Create device key"}
      </button>
      {device && (
        <button
          type="button"
          className="light"
          disabled={busy}
          onClick={() => onDone()}
        >
          Cancel
        </button>
      )}
    </form>
  );
}

function Stations({ data, save, busy }) {
  const stations = [...new Set(data.products.map((p) => p.station))].sort();
  const categories = [...new Set(data.products.map((p) => p.category))].sort();
  const main = data.devices.find((d) => d.defaultCounter);
  const [editing, edit] = useState(null);
  const current = data.devices.find((d) => d.id === editing);
  const [revision, reset] = useState(0);
  const [secret, reveal] = useState(null);
  const [category, choose] = useState(categories[0]);
  const dishes = data.products.filter((p) => p.category === category);
  function submit(action) {
    return async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.currentTarget));
      if (
        action === "route" &&
        !confirm(
          "Move all " +
            dishes.length +
            " products in " +
            category +
            " to " +
            body.station +
            " for future orders?",
        )
      )
        return;
      await save("/devices", { action, ...body }, "Station updated");
    };
  }
  return (
    <>
      {secret && (
        <section className="card">
          <h2>Connect your device</h2>
          <p>
            Enter this device key in the Flutter app. Save it securely before
            closing this page. It is shown only once.
          </p>
          <p>
            <code style={{ overflowWrap: "anywhere", fontSize: 18 }}>
              {secret}
            </code>
          </p>
          <button onClick={() => reveal(null)}>Done</button>
        </section>
      )}
      <div className="split">
        <form className="card" onSubmit={submit("route")}>
          <h2>Route a category</h2>
          <p>
            Change individual dishes in Products. Existing tickets keep their
            original station.
          </p>
          <label>
            Category
            <select
              name="category"
              value={category}
              onChange={(e) => choose(e.target.value)}
            >
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <small>
            {dishes.length} dishes · Currently at{" "}
            {[...new Set(dishes.map((p) => p.station))].join(", ")}
          </small>
          <label>
            New or existing station
            <input
              name="station"
              required
              maxLength={60}
              list="stations"
              placeholder="Tea / Coffee"
            />
          </label>
          <datalist id="stations">
            {stations.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </datalist>
          <button disabled={busy || !dishes.length}>Route category</button>
        </form>
        <CounterForm
          key={(current?.id ?? "new") + "-" + revision}
          device={current}
          main={main}
          stations={stations}
          busy={busy || !!secret}
          save={save}
          onDone={(key) => {
            if (key) reveal(key);
            edit(null);
            reset((n) => n + 1);
          }}
        />
      </div>
      <section className="card">
        <h2>Kitchen counters · {data.outlet}</h2>
        <p>
          {main
            ? "Main counter: " + main.label
            : "No main counter selected. Unassigned stations have no kitchen display."}
        </p>
        {data.devices.map((d) => (
          <div key={d.id}>
            <hr />
            <header>
              <div>
                <strong>{d.label}</strong>
                <small>
                  {d.defaultCounter
                    ? "Main · All uncovered stations"
                    : d.stations.join(" · ") || "Idle · Assign stations"}
                </small>
              </div>
              <div>
                <button
                  type="button"
                  disabled={busy || !!secret}
                  className="light"
                  onClick={() => {
                    edit(d.id);
                    document
                      .querySelector(".counter")
                      ?.scrollIntoView({ block: "start" });
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="text"
                  disabled={busy || !!secret}
                  onClick={async () => {
                    if (
                      confirm(
                        "Disconnect " +
                          d.label +
                          "?" +
                          (d.defaultCounter
                            ? " Unassigned stations will have no display."
                            : ""),
                      )
                    ) {
                      const result = await save(
                        "/devices",
                        { action: "revoke", id: d.id },
                        "Device revoked",
                      );
                      if (result && editing === d.id) edit(null);
                    }
                  }}
                >
                  Revoke
                </button>
              </div>
            </header>
          </div>
        ))}
      </section>
      <section className="card">
        <h2>Station coverage</h2>
        <p>
          Secondary counters assigned to the same station share its queue.
          Coverage reflects active accounts, even when a screen is offline.
        </p>
        {stations.map((s) => {
          const assigned = data.devices.filter(
            (d) => !d.defaultCounter && d.stations.includes(s),
          );
          return (
            <div key={s}>
              <hr />
              <strong>{s}</strong> ·{" "}
              {data.products.filter((p) => p.station === s).length} products
              <small>
                {assigned.length
                  ? assigned.map((d) => d.label).join(", ")
                  : main
                    ? main.label + " (default)"
                    : "No device assigned"}
              </small>
            </div>
          );
        })}
      </section>
    </>
  );
}

function App() {
  const [session, setSession] = useState(null),
    [message, setMessage] = useState("");
  function exit(msg) {
    setMessage(msg);
    setSession(null);
  }
  return session ? (
    <Office session={session} exit={exit} />
  ) : (
    <Login enter={setSession} message={message} />
  );
}
function Download({ rows, file }) {
  return (
    <button
      className="light"
      disabled={rows.length < 2}
      onClick={() => {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob(["\uFEFF", csv(rows)], { type: "text/csv;charset=utf-8" }),
        );
        link.download = file + ".csv";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 2000);
      }}
    >
      Export CSV ↓
    </button>
  );
}
function Table({ head, rows, empty = "No records in this period." }) {
  return rows.length ? (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="empty">{empty}</p>
  );
}
function Card({ title, action, children }) {
  return (
    <section className="card">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}
function Stat({ title, value, caption }) {
  return (
    <article>
      <small>{title}</small>
      <strong>{value}</strong>
      <small>{caption}</small>
    </article>
  );
}
function Status({ s }) {
  return (
    <span
      className={
        "pill " +
        (s === "Paid" || s === "Available" || s === "Ready" ? "good" : "")
      }
    >
      {s}
    </span>
  );
}
function Sales({ data, m, open, go }) {
  const total = data.bills.length;
  return (
    <>
      <div className="stats">
        <Stat
          title="Total collected"
          value={money(m.sales)}
          caption={total + " paid bills · GST " + money(m.tax)}
        />
        <Stat
          title="Outstanding now"
          value={money(m.outstanding)}
          caption={data.orders.length + " open orders"}
        />
        <Stat
          title="Operating expenses"
          value={money(m.spend)}
          caption="Excludes food costs"
        />
        <Stat
          title="Estimated balance"
          value={money(m.net)}
          caption={
            m.missing
              ? m.missing + " units missing cost"
              : "Sales less food and expenses"
          }
        />
      </div>
      <div className="split">
        <Card
          title="Open orders"
          action={
            <button className="text" onClick={() => go(1)}>
              Bill history →
            </button>
          }
        >
          <Table
            head={["Ticket", "Order", "Stage", "Amount"]}
            empty="No open orders. New tickets will appear here."
            rows={data.orders.slice(0, 7).map((o) => [
              <button className="text" onClick={() => open({ bill: o })}>
                #{o.id}
              </button>,
              o.seat,
              <Status s={o.stage} />,
              money(o.total),
            ])}
          />
        </Card>
        <Card
          title="Top dishes"
          action={
            <button className="text" onClick={() => go(4)}>
              Reports →
            </button>
          }
        >
          {!m.items.length ? (
            <p className="empty">Settle a bill to see product sales.</p>
          ) : (
            m.items.slice(0, 5).map((r, i) => (
              <div className="bar" key={i}>
                <div>
                  <span>
                    {r.title} · {r.qty}
                  </span>
                  <b>{money(r.sales)}</b>
                </div>
                <progress max={m.items[0].sales} value={r.sales} />
              </div>
            ))
          )}
        </Card>
      </div>
      <Card
        title="Menu health"
        action={
          <button className="text" onClick={() => go(2)}>
            Manage products →
          </button>
        }
      >
        <div className="health">
          {[
            ["Available", (d) => d.available],
            ["Unavailable", (d) => !d.available],
            ["Missing unit cost", (d) => d.cost == null],
            ["Cost above price", (d) => d.cost > d.price],
          ].map(([s, f]) => (
            <div key={s}>
              <b>{data.products.filter(f).length}</b> {s}
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}
function Billing({ data, open, file }) {
  const [q, set] = useState("");
  const filter = (b) =>
    ("#" + b.id + " " + b.seat + " " + b.lines.map((l) => l.title).join(" "))
      .toLowerCase()
      .includes(q.toLowerCase());
  const paid = data.bills.filter(filter);
  return (
    <>
      <input
        className="search"
        placeholder="Search ticket, table or dish"
        value={q}
        onChange={(e) => set(e.target.value)}
      />
      <Card title="Open now">
        <Table
          head={["Ticket", "Order", "Opened", "Stage", "Due", "Action"]}
          empty="No matching open orders."
          rows={data.orders
            .filter(filter)
            .map((b) => [
              "#" + b.id,
              b.seat,
              time(b.createdAt),
              <Status s={b.stage} />,
              money(b.total),
              <button onClick={() => open({ bill: b })}>View</button>,
            ])}
        />
      </Card>
      <Card
        title="Paid bills"
        action={
          <Download
            file={file + "-payments"}
            rows={[
              [
                "Ticket",
                "Paid (IST)",
                "Order",
                "Method",
                "Subtotal INR",
                "CGST INR",
                "SGST INR",
                "Amount INR",
              ],
              ...paid.map((b) => [
                b.id,
                time(b.paidAt),
                b.seat,
                b.method,
                (b.subtotal ?? b.total) / 100,
                (b.cgst ?? 0) / 100,
                (b.sgst ?? 0) / 100,
                b.total / 100,
              ]),
            ]}
          />
        }
      >
        <Table
          head={["Ticket", "Order", "Paid", "Method", "Amount", "Receipt"]}
          rows={paid.map((b) => [
            "#" + b.id,
            b.seat,
            time(b.paidAt),
            b.method,
            money(b.total),
            <button className="light" onClick={() => open({ bill: b })}>
              View / print
            </button>,
          ])}
        />
      </Card>
    </>
  );
}
function Products({ data, open, file }) {
  const [q, set] = useState(""),
    [cat, select] = useState(""),
    [status, filter] = useState("");
  const list = data.products.filter(
    (p) =>
      (!cat || p.category === cat) &&
      p.title.toLowerCase().includes(q.toLowerCase()) &&
      (!status ||
        (status === "missing"
          ? p.cost == null
          : status === "unavailable"
            ? !p.available
            : p.available)),
  );
  return (
    <Card
      title={list.length + " products"}
      action={
        <Download
          file={file + "-products"}
          rows={[
            [
              "Product",
              "Category",
              "Station",
              "Price INR",
              "Cost INR",
              "Available",
            ],
            ...list.map((p) => [
              p.title,
              p.category,
              p.station,
              p.price / 100,
              p.cost == null ? "" : p.cost / 100,
              !!p.available,
            ]),
          ]}
        />
      }
    >
      <div className="row filters">
        <input
          placeholder="Search products"
          value={q}
          onChange={(e) => set(e.target.value)}
        />
        <select value={cat} onChange={(e) => select(e.target.value)}>
          <option value="">All categories</option>
          {data.categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={status} onChange={(e) => filter(e.target.value)}>
          <option value="">All products</option>
          <option value="missing">Missing cost</option>
          <option value="available">Available</option>
          <option value="unavailable">Unavailable</option>
        </select>
      </div>
      <Table
        head={[
          "Dish",
          "Kitchen",
          "Price",
          "Unit cost",
          "Margin",
          "Status",
          "Edit",
        ]}
        empty="No products match these filters."
        rows={list.map((p) => [
          <>
            <b>{p.title}</b>
            <small>{p.category}</small>
          </>,
          p.station,
          money(p.price),
          money(p.cost),
          p.cost == null
            ? "—"
            : (((p.price - p.cost) * 100) / p.price).toFixed(1) + "%",
          <Status s={p.available ? "Available" : "Unavailable"} />,
          <button className="light" onClick={() => open({ product: p })}>
            Edit
          </button>,
        ])}
      />
    </Card>
  );
}
function Costs({ data, m, open, file }) {
  const groups = new Map();
  for (const e of data.expenses)
    if (!e.voidReason)
      groups.set(e.category, (groups.get(e.category) || 0) + e.amount);
  return (
    <>
      <div className="stats">
        <Stat
          title="Operating expenses"
          value={money(m.spend)}
          caption="For the selected dates"
        />
        <Stat
          title="Estimated food cost"
          value={money(m.cost)}
          caption={
            m.missing ? m.missing + " units missing cost" : "At time of order"
          }
        />
        <Stat
          title="Food cost ratio"
          value={
            m.sales === m.tax || m.missing
              ? "—"
              : ((100 * m.cost) / (m.sales - m.tax)).toFixed(1) + "%"
          }
          caption="Of sales before GST"
        />
        <Stat
          title="Estimated balance"
          value={money(m.net)}
          caption="After recorded costs"
        />
      </div>
      <Card
        title="Operating expenses"
        action={
          <Download
            file={file + "-expenses"}
            rows={[
              ["Date", "Category", "Expense", "INR", "Void reason"],
              ...data.expenses.map((e) => [
                e.date,
                e.category,
                e.description,
                e.amount / 100,
                e.voidReason,
              ]),
            ]}
          />
        }
      >
        <p>
          Enter food cost per portion in Products. Keep those costs out of
          expenses to avoid double counting.
        </p>
        <div className="health">
          {[...groups].map(([k, v]) => (
            <div key={k}>
              {k} <b>{money(v)}</b>
            </div>
          ))}
        </div>
        <Table
          head={["Date", "Category", "Description", "Amount", "Action"]}
          rows={data.expenses.map((e) => [
            e.date,
            e.category,
            e.description,
            money(e.amount),
            e.voidReason ? (
              "Voided · " + e.voidReason
            ) : (
              <button className="light" onClick={() => open({ void: e })}>
                Void
              </button>
            ),
          ])}
        />
      </Card>
    </>
  );
}
function Reports({ m, data, file }) {
  const daily = [...m.byDay].sort(([a], [b]) => a.localeCompare(b));
  return (
    <>
      <Card
        title="Outlet comparison"
        action={
          <Download
            file={"outlets-" + data.from + "-" + data.to}
            rows={[
              ["Outlet", "Paid bills", "Sales INR", "Operating expenses INR"],
              ...data.comparison.map((c) => [
                c.name,
                c.bills,
                c.sales / 100,
                c.spend / 100,
              ]),
            ]}
          />
        }
      >
        <Table
          head={[
            "Outlet",
            "Paid bills",
            "Sales",
            "Average bill",
            "Operating expenses",
          ]}
          rows={data.comparison.map((c) => [
            c.name,
            c.bills,
            money(c.sales),
            money(c.bills ? Math.round(c.sales / c.bills) : null),
            money(c.spend),
          ])}
        />
      </Card>
      <Card
        title="Sales by day"
        action={
          <Download
            file={file + "-daily"}
            rows={[
              ["Date IST", "Sales INR"],
              ...daily.map(([d, v]) => [d, v / 100]),
            ]}
          />
        }
      >
        {!daily.length && (
          <p className="empty">No paid bills in this period.</p>
        )}
        {daily.map(([d, v]) => (
          <div className="bar" key={d}>
            <div>
              {d}
              <b>{money(v)}</b>
            </div>
            <progress max={Math.max(...daily.map((r) => r[1]))} value={v} />
          </div>
        ))}
      </Card>
      <Card
        title="Product contribution"
        action={
          <Download
            file={file + "-sales"}
            rows={[
              [
                "Product",
                "Units",
                "Sales INR",
                "Food cost INR",
                "Contribution INR",
              ],
              ...m.items.map((r) => [
                r.title,
                r.qty,
                r.sales / 100,
                r.cost == null ? "" : r.cost / 100,
                r.cost == null ? "" : (r.sales - r.cost) / 100,
              ]),
            ]}
          />
        }
      >
        <p>
          Average bill{" "}
          {money(
            data.bills.length ? Math.round(m.sales / data.bills.length) : null,
          )}{" "}
          ·{" "}
          {m.missing
            ? "A dash means a unit cost was missing at sale."
            : "Contribution excludes operating expenses."}
        </p>
        <Table
          head={["Dish", "Units", "Sales", "Food cost", "Contribution"]}
          rows={m.items.map((r) => [
            r.title,
            r.qty,
            money(r.sales),
            money(r.cost),
            money(r.cost == null ? null : r.sales - r.cost),
          ])}
        />
      </Card>
    </>
  );
}
function InputMoney({ label, name, value, max = 10000, optional = false }) {
  return (
    <label>
      {label} (₹)
      <input
        name={name}
        type="number"
        min={optional ? 0 : 0.01}
        max={max}
        step="0.01"
        required={!optional}
        defaultValue={value == null ? "" : value / 100}
      />
    </label>
  );
}
function Choice({ name, values, value, label }) {
  return (
    <label>
      {label}
      <input
        name={name}
        defaultValue={value}
        list={name}
        required
        maxLength="60"
        placeholder="Choose or type a new name"
      />
      <datalist id={name}>
        {values.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </label>
  );
}
function ProductForm({ p, data, save }) {
  function submit(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    save(
      "/products",
      {
        ...f,
        id: p.id,
        version: p.version,
        price: paise(f.price),
        cost: f.cost === "" ? null : paise(f.cost),
        available: !!f.available,
      },
      "Product saved",
    );
  }
  return (
    <form onSubmit={submit}>
      <h2>{p.id ? "Edit product" : "Add product"}</h2>
      <label>
        Dish name
        <input name="title" defaultValue={p.title} maxLength="90" required />
      </label>
      <Choice
        name="category"
        label="Menu category"
        values={data.categories}
        value={p.category}
      />
      <Choice
        name="station"
        label="Kitchen station"
        values={data.stations}
        value={p.station}
      />
      <div className="pair">
        <InputMoney name="price" label="Selling price" value={p.price} />
        <InputMoney
          name="cost"
          label="Cost per portion"
          max={100000}
          value={p.cost}
          optional
        />
      </div>
      <p>
        Costs apply to new orders. Leave cost blank to keep the current value.
      </p>
      <label className="row">
        <input
          type="checkbox"
          name="available"
          defaultChecked={p.id ? !!p.available : true}
        />{" "}
        Available for ordering
      </label>
      <button>Save product</button>
    </form>
  );
}
function ExpenseForm({ data, save }) {
  const [key] = useState(nonce);
  function submit(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    save(
      "/expenses",
      { ...f, key, amount: paise(f.amount) },
      "Expense recorded",
    );
  }
  return (
    <form onSubmit={submit}>
      <h2>Record expense</h2>
      <Choice
        label="Category"
        name="category"
        values={[
          ...new Set([
            ...data.expenseCategories,
            "Rent",
            "Utilities",
            "Payroll",
            "Maintenance",
            "Packaging",
            "Transport",
          ]),
        ]}
      />
      <label>
        Description
        <input
          name="description"
          required
          maxLength="180"
          placeholder="e.g. Electricity bill"
        />
      </label>
      <InputMoney label="Amount" name="amount" max={10000000} />
      <label>
        Spent on
        <input
          name="date"
          type="date"
          required
          max={data.today}
          defaultValue={data.to > data.today ? data.today : data.to}
        />
      </label>
      <button>Record expense</button>
    </form>
  );
}
function Tables({ data, save, busy }) {
  const layout = data.layout ?? { version: 0, tables: [] };
  const [tables, set] = useState(layout.tables);
  const areas = [...new Set(tables.map((t) => t.area.trim()).filter(Boolean))];
  const update = (i, change) =>
    set(tables.map((t, index) => (i === index ? { ...t, ...change } : t)));
  const add = () => {
    const area = tables.at(-1)?.area || "Main hall";
    let number = 1,
      cell = 0;
    while (tables.some((t) => t.number === number)) number++;
    while (
      tables.some(
        (t) =>
          t.area === area &&
          t.row === Math.floor(cell / 5) + 1 &&
          t.column === 1 + (cell % 5),
      )
    )
      cell++;
    set([
      ...tables,
      {
        number,
        area,
        seats: 4,
        row: 1 + Math.floor(cell / 5),
        column: 1 + (cell % 5),
      },
    ]);
  };
  const count = (t) =>
    data.orders.filter((o) => o.seat === "Table " + t.number).length;
  return (
    <form
      className="table-plan"
      onSubmit={(e) => {
        e.preventDefault();
        save(
          "/tables",
          { version: layout.version, tables },
          "Table layout saved",
        );
      }}
    >
      <div className="row">
        <h2>
          {data.outlet} · {tables.length} tables
        </h2>
        <button
          type="button"
          className="light"
          disabled={busy || tables.length >= 999}
          onClick={add}
        >
          ＋ Add table
        </button>
        <button disabled={busy}>Save layout</button>
      </div>
      <p>
        Use a unique table number across this outlet. Row and column set the
        position within each area. Save an empty layout to use manual table
        entry.
      </p>
      {areas.map((area) => (
        <section key={area}>
          <h3>{area}</h3>
          <div className="floor-grid">
            {tables.map(
              (t, i) =>
                t.area.trim() === area && (
                  <button
                    key={i}
                    type="button"
                    className={count(t) ? "occupied" : "free"}
                    style={{ gridRow: t.row, gridColumn: t.column }}
                    onClick={() =>
                      document.getElementById("table-" + i).focus()
                    }
                  >
                    Table {t.number}
                    <small>
                      {t.seats} seats · {count(t) ? count(t) + " open" : "Free"}
                    </small>
                  </button>
                ),
            )}
          </div>
        </section>
      ))}
      <datalist id="area-names">
        {areas.map((a) => (
          <option value={a} key={a} />
        ))}
      </datalist>
      <fieldset disabled={busy}>
        {tables.map((t, i) => (
          <div key={i} className="table-line">
            <label>
              Area
              <input
                id={"table-" + i}
                required
                list="area-names"
                maxLength={40}
                value={t.area}
                onChange={(e) => update(i, { area: e.target.value })}
              />
            </label>
            {[
              ["number", "Table ID", 999],
              ["seats", "Seats", 99],
              ["row", "Row", 50],
              ["column", "Column", 20],
            ].map(([key, label, max]) => (
              <label key={key}>
                {label}
                <input
                  required
                  type="number"
                  min={1}
                  max={max}
                  value={t[key] || ""}
                  onChange={(e) => update(i, { [key]: Number(e.target.value) })}
                />
              </label>
            ))}
            <button
              type="button"
              className="light"
              onClick={() => set(tables.filter((_, n) => n !== i))}
            >
              Remove
            </button>
          </div>
        ))}
      </fieldset>
    </form>
  );
}
function Bill({ b, data }) {
  const paid = !!b.payment;
  const coastal =
    data.code === "coastal24" || (!data.code && data.outlet === "Coastal 24");
  const stamp = new Date(
    new Date(b.paidAt ?? b.createdAt).getTime() + 19800000,
  ).toISOString();
  const price = (n) =>
    "₹" +
    (n / 100).toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const row = (label, value, key = label) => (
    <div className="line" key={key}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
  return (
    <section className="receipt">
      <div className="bill-brand">
        <h2>{data.outlet}</h2>
        {coastal && (
          <>
            <div>a unit of Smera Elite Eateries PVT LTD</div>
            <div>GSTIN: 29ABNCS7194Q1ZZ</div>
          </>
        )}
      </div>
      <hr />
      {row("Date", stamp.slice(0, 10))}
      {row("Time (IST)", stamp.slice(11, 19))}
      {row(paid ? "Receipt No" : "Ticket No", "#" + (b.payment ?? b.id))}
      {paid && row("Ticket No", "#" + b.id)}
      {row("Order", b.seat)}
      {row("Payment", paid ? b.method : "Unpaid")}
      {!paid && row("OPEN ORDER", b.stage)}
      {!paid && b.note && <div className="noPrint">{b.note}</div>}
      <hr />
      {b.lines.map((l) =>
        row(l.qty + " × " + l.title, price(l.qty * l.price), l.id),
      )}
      <div className="bill-summary">
        <hr />
        {row("SUBTOTAL", price(b.subtotal ?? b.total))}
        {b.gstBps > 0 && (
          <>
            {row("CGST (" + b.gstBps / 100 + "%)", price(b.cgst))}
            {row("SGST (" + b.gstBps / 100 + "%)", price(b.sgst))}
          </>
        )}
        <div className="bill-total">
          {row(paid ? "TOTAL" : "TOTAL DUE", price(b.total))}
        </div>
        <hr />
        <div className="bill-brand">PLEASE VISIT US AGAIN. THANK YOU</div>
      </div>
      <div className="row noPrint">
        <button className="light" onClick={() => window.print()}>
          Print
        </button>
      </div>
    </section>
  );
}
function Modal({ panel, data, save, close, busy, error }) {
  const ref = useRef();
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header className="noPrint">
        <b>{data.outlet}</b>
        <button
          className="light"
          disabled={busy}
          onClick={close}
          aria-label="Close"
        >
          ×
        </button>
      </header>
      <fieldset disabled={busy}>
        {panel.bill && <Bill b={panel.bill} data={data} />}
        {panel.product && (
          <ProductForm p={panel.product} data={data} save={save} />
        )}
        {panel.expense && <ExpenseForm data={data} save={save} />}
        {panel.void && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save(
                "/expenses/" + panel.void.id + "/void",
                { reason: e.target.elements.reason.value },
                "Expense voided",
              );
            }}
          >
            <h2>Void {money(panel.void.amount)} expense?</h2>
            <p>{panel.void.description}</p>
            <label>
              Reason
              <input name="reason" required maxLength="180" />
            </label>
            <button>Confirm void</button>
          </form>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
function Office({ session, exit }) {
  const token = useRef(session.token),
    serial = useRef(0);
  const [code, select] = useState(session.outlets[0].code),
    [page, go] = useState(0),
    [dates, range] = useState({ from: session.today, to: session.today });
  const [data, set] = useState(null),
    [panel, open] = useState(null),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [notice, say] = useState("");
  const prefix = "/office-api/" + code;
  async function api(path, body) {
    try {
      return await http(prefix + path, token.current, body);
    } catch (e) {
      if (e.status !== 401) throw e;
      try {
        const response = await http("/admin/access-token", null, {});
        token.current = response.data.token;
        if (
          (await http("/admin/users/me", token.current)).data.id !==
          session.userId
        )
          throw Error("Account changed");
      } catch {
        exit("Session expired. Please sign in again.");
        throw e;
      }
      return http(prefix + path, token.current, body);
    }
  }
  async function load() {
    const version = ++serial.current;
    wait(true);
    fail("");
    try {
      const r = await api("/report?" + new URLSearchParams(dates));
      if (version === serial.current) set(r);
    } catch (e) {
      if (version === serial.current) fail(e.message);
    } finally {
      if (version === serial.current) wait(false);
    }
  }
  useEffect(() => {
    set(null);
    say("");
    load();
    return () => {
      serial.current++;
    };
  }, [code, dates]);
  useEffect(() => {
    if (panel || busy || page > 1 || error) return;
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, 20000);
    return () => clearInterval(timer);
  }, [panel, busy, page, error, dates, code]);
  async function save(path, body, msg) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      const r = await api(path, body);
      open(null);
      say(msg);
      await load();
      return r;
    } catch (e) {
      fail(e.message);
      wait(false);
    }
  }
  const View = [Sales, Billing, Products, Costs, Reports, Stations, Tables][
    page
  ];
  const action = [
    null,
    null,
    ["Add product", { product: {} }],
    ["Record expense", { expense: true }],
  ][page];
  const name = session.outlets.find((o) => o.code === code).name;
  const show = (p) => {
    fail("");
    say("");
    open(p);
  };
  return (
    <div className="layout">
      <aside>
        <Brand />
        <small>WORKSPACE</small>
        <nav>
          {tabs.map((t, i) => (
            <button
              className={i === page ? "current" : ""}
              key={t}
              onClick={() => {
                go(i);
                say("");
              }}
            >
              <Icon i={i === 5 ? 2 : i} />
              {t}
            </button>
          ))}
        </nav>
        <div className="bottom">
          <b>{session.user}</b>
          <small>Super Admin</small>
          <button
            onClick={async () => {
              try {
                await http("/admin/logout", token.current, {
                  deviceId: session.deviceId,
                });
                exit("");
              } catch {
                exit(
                  "The office is closed. Server sign-out could not be confirmed.",
                );
              }
            }}
          >
            <Icon i={6} />
            Sign out
          </button>
        </div>
      </aside>
      <main className="workspace">
        <div className="top">
          <select
            aria-label="Outlet"
            value={code}
            disabled={busy}
            onChange={(e) => select(e.target.value)}
          >
            {session.outlets.map((o) => (
              <option key={o.code} value={o.code}>
                {o.name}
              </option>
            ))}
          </select>
          <div className="row">
            <button disabled={busy} onClick={load} className="light">
              <Icon i={5} />
              {busy ? "Updating…" : "Refresh"}
            </button>
            <a href="/admin/" target="_blank" rel="noreferrer">
              Strapi ↗
            </a>
          </div>
        </div>
        <header className="heading">
          <div>
            <small>{name.toUpperCase()} / IST</small>
            <h1>{tabs[page]}</h1>
          </div>
          {action && (
            <button
              disabled={!data || busy || data.code !== code}
              onClick={() => show(action[1])}
            >
              ＋ {action[0]}
            </button>
          )}
        </header>
        {page !== 2 && page !== 5 && page !== 6 && (
          <form
            className="dates"
            key={code + dates.from + dates.to}
            onSubmit={(e) => {
              e.preventDefault();
              range(Object.fromEntries(new FormData(e.target)));
            }}
          >
            <input
              type="date"
              aria-label="From"
              name="from"
              required
              defaultValue={dates.from}
            />
            <span>to</span>
            <input
              type="date"
              aria-label="To"
              name="to"
              required
              defaultValue={dates.to}
            />
            <button className="light">Apply</button>
            <button
              className="text"
              type="button"
              onClick={() => {
                const day = new Date(Date.now() + 19800000)
                  .toISOString()
                  .slice(0, 10);
                range({ from: day, to: day });
              }}
            >
              Today
            </button>
          </form>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && !panel && <p role="alert">{error}</p>}
        {data && data.code === code && (
          <View
            save={save}
            busy={busy}
            key={page === 6 ? code + "-" + data.layout.version : code}
            data={data}
            m={metrics(data)}
            open={show}
            go={go}
            file={code + "-" + data.from + "-" + data.to}
          />
        )}
        {panel && data && (
          <Modal
            panel={panel}
            data={data}
            save={save}
            busy={busy}
            error={error}
            close={() => {
              open(null);
              fail("");
            }}
          />
        )}
      </main>
    </div>
  );
}
export {
  Tables,
  Stations,
  Login,
  Sales,
  Billing,
  Products,
  Costs,
  Reports,
  ProductForm,
  ExpenseForm,
  Bill,
};
if (typeof document !== "undefined")
  createRoot(document.getElementById("root")).render(<App />);

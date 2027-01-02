# Restaurant development tracker

Update this file in the same change as each implementation. Check a task after verifying its acceptance condition. Keep platform and hardware sign-off separate.

## 1. Counter, mobile and Windows kiosk
- [x] Generate Android, iOS and Windows Flutter runners and resolve dependencies.
- [x] Configure Strapi 5 with a persistent local SQLite database and private API.
- [x] Scope menu and order access to the configured outlet and device role.
- [x] Seed sample categories, prices and kitchen stations. Allow admin edits and sold-out flags.
- [x] Browse categories, search by name, add items, adjust quantities and review total.
- [x] Capture dine-in table or takeaway and kitchen instructions.
- [x] Validate quantities and recompute paise totals on the server. Reject stale prices.
- [x] Save immutable ticket lines. Deduplicate submission retries.
- [x] Restrict self-service to takeaway ordering and show a collection token.
- [x] Show open orders and advance kitchen states through ready and served.
- [x] Record exact cash settlement once and show daily totals.
- [x] Exercise Flutter layouts and ordering with widget tests.
- [x] Run in-process HTTP integration tests against Strapi.
- [x] Test Enter/Done login, Android emulator and iOS Simulator defaults, key rejection, role errors and unreachable servers with simulated HTTP responses.
- [x] Set the default Flutter Strapi origin to `https://billing.dataphion.com` and verify mocked login requests on Windows, Android and iOS.
- [ ] Test the live Flutter connection, Strapi admin edits and LAN reconnects.
- [ ] Verify Android and iOS devices, Windows touch and keyboard, kiosk lockdown and signed installers.

## Windows builds from macOS
- [x] Stage a Windows-only source archive without backend data or mobile signing keys. Verify archive integrity and launcher syntax.
- [x] Add a PowerShell build script and private GitHub Actions workflow for the staff executable.
- [ ] Run on Windows and verify the packaged cashier and station logins on Windows terminals.

## Two-outlet pilot
- [x] Show Tickets and Outlets in Strapi Content Manager. Verify existing ticket details and block document edits and deletion outside POS flows.
- [x] Configure Coastal 24 and Aisir Veg with separate staff and kiosk keys and show the authenticated outlet in Flutter.
- [x] Import 123 Coastal 24 dishes and 154 Aisir Veg dishes. Hold eight variable-rate seafood items.
- [x] Test dine-in and kiosk takeaway through paid status on a disposable database copy. Verify separate cash totals, retry handling and cross-outlet access denial.
- [ ] Confirm Aisir Veg prices, kitchen station assignments, special service hours and seafood rates with outlet staff.
- [ ] Verify both outlets on physical terminals over a live connection.

## Relational schema and migration
- [x] Link menu items to outlets, categories and stations with foreign keys. Verify Strapi document links for creation and editing.
- [x] Replace JSON lines and combined seat labels with ordered ticket lines and a nullable table number. Compute totals from sold prices.
- [x] Separate cash settlement from kitchen state. Enforce one payment, exact amount, outlet ownership and scoped retry keys.
- [x] Verify migration, backup integrity and historical line values on a disposable copy of both outlet menus and the existing ticket.
- [x] Test rollback after a failed line insert, duplicate payments, cross-outlet links and price changes.
- [ ] Restart the running backend and verify the seven collections in the live admin UI.

## Restaurant Office
- [x] Serve the browser app from Strapi, require Super Admin access, and reject device keys and editor sessions.
- [x] Show the outlet picker, daily overview, read-only open orders and paid bill details.
- [x] Create and edit dishes, category and kitchen links, availability, prices and effective unit costs.
- [x] Track operating expenses, duplicate request prevention, void reasons and historical food costs.
- [x] Calculate daily sales, product contributions, missing costs and outlet comparisons. Render CSV controls and a printable receipt.
- [x] Verify sign-in page in Chrome, rendered views, isolated owner API flows and the existing database copy.
- [ ] Restart Strapi and verify the authenticated browser flow, CSV downloads and physical receipt printing on site.
- [ ] Add outlet-restricted manager roles, stock-linked recipe costing and full shift reconciliation.

## Offline mobile staff mode
- [x] Persist menu, ticket snapshots, cash summary, cart, table and kitchen notes in device SQLite, scoped by outlet and server.
- [x] Support offline reopening following a verified staff login. Lock the cache on rejected credentials.
- [x] Commit local actions and outgoing events together. Retry on resume, after edits and while active.
- [x] Apply ticket batches atomically with deduplication and original sale and payment times. Flag conflicts without dropping pending data.
- [x] Verify SQLite reopening, lost responses, partial connectivity, concurrent edits, conflicting prices, outlet separation and payment retries against isolated Strapi.
- [ ] Verify real Android and iOS airplane mode, OS termination, storage exhaustion and device power loss.
- [ ] Test managed device policies and additional local encryption before production use.

## Station devices and kitchen routing
- [x] Link multiple stations to one Kitchen account and preserve existing station links and keys on upgrade.
- [x] Configure a single active main counter for each outlet and route uncovered items there, including pending work after reassignment or deactivation.
- [x] Edit station selections, transfer the default and review coverage in Restaurant Office. Test duplicate defaults and access across outlets.
- [x] Render separate cards for each station on a mixed ticket. Verify independent readiness in Flutter and the Strapi API.
- [x] Assign categories and individual products to stations per outlet. Preserve sold-line routing.
- [x] Issue and revoke station keys in Restaurant Office. Show stations without assigned devices.
- [x] Route only matching ticket items to Flutter kitchen displays and share completion status across each station.
- [x] Verify mixed coffee and dosa orders, duplicate completion, scoped access, revocation, Office rendering and Flutter station login and completion.
- [ ] Pair physical devices, verify LAN reconnects and confirm station assignments at each outlet.

## Strapi accounts and captain alerts
- [x] Create outlets in Content Manager with stable codes and preserve outlet edits.
- [x] Import legacy device keys into POS users once. Keep kitchen accounts scoped to outlet and station.
- [x] Create POS users with hashed passkeys, active status and six personas. Test session expiry, reset, logout, deactivation and role changes.
- [x] Add Flutter named sign-in and separate local drafts by account. Test same-outlet cashier handover and reopening with a new session.
- [x] Show outlet sales summaries for store admins and all outlet summaries for the business owner.
- [x] Alert active captain screens for each completed station and share pickup acknowledgements. Test duplicate readiness, cross-outlet denial and partial orders.
- [ ] Roll out accounts and check sound, vibration and reconnection on physical phones.
- [x] Add an outlet-scoped HTTPS notification feed for Android shifts. Test station completion, acknowledgement, outlet separation and denied cashier access.
- [x] Add opt-in Android foreground service, notification permission, private alerts, reconnect and pickup removal. Package and verify the signed ARM64 pilot APK.
- [ ] Verify installation, locked-phone delivery, pickup removal, sign-out, power management and reconnection on staff Android phones.

## 1B. Pilot readiness
- [ ] Onboard business, outlet, currency, timezone, hours, tax profiles and invoice series.
- [ ] Add manager overrides and staff audit history.
- [ ] Isolate tenant data across admin, API, backups and exports. Test negative access.
- [ ] Import menus, variants, add-ons, combos, portions, schedules and channel pricing.
- [ ] Add daily seafood rates, weight entry, meal refills and breakfast shortcuts.
- [ ] Configure floor plans, capacities, waiter assignment, occupancy, transfer and merge.
- [ ] Append incremental KOTs, route by station, track delays and notify captains.
- [ ] Support holds, repeats, cancellations, refunds and approval reasons.
- [ ] Calculate configured taxes, discounts, packaging charges and rounding with fixtures.
- [ ] Split bills and tenders. Verify UPI and card confirmations and reconcile pending payments.
- [ ] Issue numbered invoices, digital receipts and audited reprints.
- [ ] Open shifts, record expenses, count denominations and reconcile closing balances.
- [ ] Bind QR sessions to active tables. Implement guest ordering and service requests.
- [ ] Add token and customer displays, printer queues, retries and failover.
- [x] Persist staff mobile drafts and outbox. Test interrupted sync and retries with SQLite. Physical power-loss testing is tracked separately.
- [ ] Verify LAN operation, cloud sync, backup restoration and failover.
- [ ] Add owner reports, exports, revenue alerts and outlet comparisons.
- [ ] Validate accessibility, Kannada and Hindi translations and service-speed targets.

## 2. Business operations
- [ ] Model stock units, batches, expiry, counts, waste and transfers.
- [ ] Version recipes, calculate yield and reconcile theoretical versus actual usage.
- [ ] Reconcile supplier quotes, purchase approvals, receipts, returns and invoices.
- [ ] Plan central kitchen batches, dispatch and outlet acknowledgements.
- [ ] Manage brands, franchise permissions, consolidated procurement and reporting.
- [ ] Track attendance, shifts, tips, payroll exports and staff meals.
- [ ] Manage reservations, waitlists, event quotations, deposits and catering settlement.
- [ ] Produce expense and contribution reports, accounting exports and tax summaries.

## 3. Customer growth
- [ ] Capture consent, preferences, history, feedback and deletion requests.
- [ ] Implement reward ledger, referrals, subscriptions and gift vouchers.
- [ ] Test offer eligibility, stacking, caps and redemptions.
- [ ] Add direct web, WhatsApp and aggregator orders, dispatch and settlement matching.
- [ ] Schedule campaigns with opt-outs and measure conversions.

## 4. Intelligence
- [ ] Ground owner questions and daily briefs in permission-filtered metrics.
- [ ] Backtest forecasts for demand, purchasing, staffing and kitchen wait times.
- [ ] Review menu margins, waste, retention and anomalies against historical outcomes.
- [ ] Require human confirmation for voice orders, scanned invoices and suggested actions.
- [ ] Add audited automation rules, webhooks and privacy review for optional vision features.

## Ticket changes and billing

- [x] Edit synced Queued and Preparing tickets, preserving prepared portions, queue order and edit history. Reject stale revisions.
- [x] Share the full-screen menu grid, search and category filters between the home screen and Add items. Keep additions separate until confirmed.
- [x] Add new dishes and repeat portions on unpaid tickets through service, with one bill and separate kitchen pickup alerts for later rounds.
- [x] Remove or replace unavailable portions, reconcile station pickup alerts and allow confirmed cancellation when nothing is prepared.
- [x] Record Cash, UPI or Card, preserve offline retries and separate the cash tally from all paid bills.
- [x] Render bill PDFs, add Android WhatsApp sharing and Windows Share, and expose system printing for open and recent paid tickets.
- [ ] Verify a packaged Windows build, printer drivers and WhatsApp handoff on actual counter devices.

## Outlet seating

- [x] Configure area, position, capacity and numeric table ID in Restaurant Office for each outlet.
- [x] Select a table on phones and Windows, display open counts, and keep manual entry for outlets without layouts.
- [x] Transfer unpaid tickets after cooking starts or finishes. Preserve station progress and update outstanding pickup alerts.
- [x] Test layout isolation, occupied tables, role checks, concurrent changes, receipt assignment and payment locking.

## Staff and administrator access

- [x] Allow captains and cashiers to edit eligible tickets and move unpaid tickets. Keep payment collection with cashiers.
- [x] Remove Office ticket writes and limit StoreAdmin and BusinessOwner POS accounts to sales reporting.
- [x] Test staff editing, admin write denial, report visibility and the read-only Office bill view.

## Kiosk sign-in

- [x] Route unassigned Kiosk users to self-service and assigned kitchen kiosks to the station display. Keep cashiers, captains and admins out of the dedicated kiosk build.
- [x] Test logins and takeaway orders on both Flutter configurations and reject cashier logins on dedicated kiosks.

## Kitchen ticket preparation

- [x] Show ticket and grouped item views for station-assigned Kiosk and Kitchen accounts.
- [x] Persist one-portion completions and enforce oldest outstanding portions first per outlet, station and menu item.
- [x] Check stale taps, separate displays, table transfers, later additions, staff progress and station pickup notifications.
- [ ] Verify touch workflow and counter assignments on the outlet devices.

## Windows installer

- [x] Stage a Windows launcher and Inno Setup definition with the Flutter source bundle.
- [x] Package Flutter release files and architecture-specific Visual C++ runtime DLLs into one per-user installer with shortcuts and uninstall support.
- [ ] Compile on Windows and verify installation, launch, upgrade and removal on a clean target PC.

## Coastal 24 receipts

- [x] Show the company name, GSTIN, item quantities, line amounts and tax breakdown on printed bills and shared PDFs.
- [x] Apply 2.5% CGST and 2.5% SGST to new Coastal 24 tickets across checkout, edits, offline sync, payment validation and Office reports. Preserve older totals and Aisir Veg pricing.
- [x] Verify the ₹1,030 sample, test offline payments and run the upgrade against a disposable database copy.
- [x] Allow Captains and Cashiers to print and share running and paid bills, including older paid tickets by number. Restrict lookup to the current outlet and preserve Cashier-only payment collection.

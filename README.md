# Coastal 24 and Aisir Veg restaurant pilot

Each outlet has its own menu, POS users, tickets and daily cash totals. Run the Flutter app in staff mode on a phone or counter and self-service mode on Windows. Both use the same Strapi service. Track progress in [tasks.md](tasks.md).

## Outlets and POS users

1. Open Strapi **Content Manager → Outlets** as Super Admin. Create a name and a permanent lowercase code such as `kalyan-nagar`. This pilot supports INR and Asia/Kolkata. New outlets start with an empty menu. Select the outlet in Dishes or Restaurant Office to add products and assign stations.
2. In **Content Manager → POS Users**, create a unique login name, typed passkey (at least 8 characters and up to 72 UTF-8 bytes), persona and outlet. Keep Active enabled. For Kitchen, select one or more Stations, or enable Default counter. Names are case sensitive. The passkey uses Strapi password hashing. This is password login, not WebAuthn.
3. In Flutter, enter the server address, name and passkey. Use the regular app for all roles. Kitchen users and named Kiosk users with a station or default counter assignment open the kitchen display. Use the sign-out icon before another employee takes over. Named sessions last 12 hours. A new sign-in requires connectivity.
4. Before changing an account, sync its pending work. Edit the account to replace a passkey or turn off Active to disable access. Changes to credentials, name, persona, outlet or Active invalidate existing logins on the next request. Counter assignments refresh without replacing keys. An offline terminal must reconnect for revocation to take effect.

| Persona | POS access |
| --- | --- |
| Cashier | Take orders, advance kitchen and service stages, edit open tickets, move tables, print and share running and paid bills, record payments and view the outlet cash total |
| Captain | Take orders, edit open tickets, move tables, print and share running and paid bills, receive station alerts, acknowledge pickup and mark ready tickets served. No cash collection or daily totals |
| Kitchen | See and complete routed items separately for each station |
| Kiosk | With assigned stations or Default counter, prepare kitchen tickets. Without either, browse the menu and place takeaway orders. |
| StoreAdmin | Read-only daily sales for the assigned outlet |
| BusinessOwner | Read-only daily sales across all outlets |

POS personas are separate from Strapi administrator accounts. Only Strapi Super Admins manage the directory and use Restaurant Office.

### Migrating existing devices

Back up the database and sync queued orders before upgrading. On the first updated startup, Strapi imports existing staff and kiosk keys as Cashier and Kiosk accounts and converts station registrations into Kitchen accounts. It stores key digests associated with POS users. Existing keys still work with Name left blank. New installs need no POS keys in the environment. After confirming the import, remove legacy staff and kiosk key variables from the deployment configuration. Editing them no longer changes access. Keep Strapi application secrets in place.

To replace a shared key, create individual accounts, check sign-in and disable the original account. A key-only account needs a passkey set before it can use named login. Changing its access invalidates the old key. For a replacement kitchen key use a fresh device name in Restaurant Office.

### Captain pickup alerts

Every signed-in Captain at the outlet sees pending station pickups in the active mobile app. The screen checks every three seconds and on resume. Each new station completion triggers a banner and requests system sound and haptic feedback where supported. Tap the banner to see ticket number, table or takeaway, station, dishes and quantities. Tap **Picked up** to clear just that station for all captains. **Mark served** applies to the whole ticket once ready.

If the Dosa station finishes first, the captain can collect the dosas while coffee is still being prepared. The coffee generates a separate alert. Manual whole-ticket completion also generates alerts for outstanding stations. Open pickups return on reconnect until collected or served. On Android, enable **Background pickup alerts** for shift notifications. Other platforms require the app to be open.

### Android APK pilot

1. Deploy the updated Strapi backend. Use an HTTPS origin trusted by the phones. Allow at least 35 seconds of idle time through the reverse proxy for `GET /api/pos/notifications`. The backend holds each authenticated request for up to 22 seconds and responds when a station finishes, an order is served or a captain acknowledges pickup. It rechecks access before replying to a waiting client. Each response includes the outstanding queue and a cursor for the next request. The wake-up signal is local to the Strapi process. Other processes catch up on timeout.
2. Share only `dist/Restaurant-POS-1.1.0-arm64.apk` with staff who have ARM64 Android phones running Android 7 or later. This signed pilot has its own package ID, `com.dataphion.restaurant.pilot`. Sync orders from an older build before switching. Its local drafts and pending orders do not move to this package.
3. Sign in using a named Captain account, turn on **Background pickup alerts** and allow notifications. Check for **Connected** in the ongoing shift notification. Lock-screen details follow Android privacy settings. Keep the app in the recent apps list. Turning off the switch, signing out, removing the task or force-stopping ends background delivery. After a restart, sign in and enable it again.
4. Place a test order for coffee and dosa. Lock the phone, finish coffee and verify one notification. Have a second captain collect it. Check the first notification clears and the dosa appears independently when ready. Repeat with Wi-Fi briefly disconnected. Check **Offline** and subsequent recovery of outstanding items.
5. This is a private HTTPS service without Firebase. The phone must be able to reach Strapi during the shift. Android power management, network conditions and notification settings may delay or silence alerts. Use the live kitchen board as fallback. Physical phone sign-off is pending.

**Signing and updates.** The local pilot signing key and its settings are in `app/android/pilot.jks` and `app/android/key.properties`. Keep both private and back them up securely outside the project. Never distribute them with the APK or source archive. For updates, retain the same package and key, increase the build number in `app/pubspec.yaml` and run `flutter build apk --release --target-platform android-arm64` from `app` with a working Android toolchain. Verify the APK signature before distribution. The first pilot was assembled directly with offline compiler and Android SDK tools because Gradle could not open its local socket.

## Kitchen displays

Restart Strapi with Node 22 and install the updated Flutter staff build on each kitchen device. Use HTTPS on the restaurant network. Rebuild the kiosk app and sign in again after changing the purpose of a Kiosk account.

1. Sign in to Restaurant Office as Super Admin, select Aisir Veg and open **Stations**. In the sample menu, **Coffee, Tea & Milk** shares **Bar** with other beverages. Route that category to **Tea / Coffee**. Dosas already use **Dosa**. Use **Products** for individual exceptions. Sync outstanding offline orders first, since station changes can cause a menu conflict.
2. Under **Assign a device**, name the main kitchen screen and select **Main counter (default)**. No station selection is required. Alternatively, edit an existing device and select the same option. Only one active main counter is allowed per outlet. Confirm a transfer to replace an existing main counter. A previous main counter with no station selections stays idle until assigned.
3. For each secondary screen, select one or more stations, for example Dosa and Tea / Coffee. Use **Create device key** and store the key securely. Connect with the staff build, leaving Name blank for a device key. A named Kitchen user in Strapi works too. For an existing named Kiosk user, open **Strapi → Content Manager → POS Users**, choose its outlet and assign **Stations** or enable **Default counter**. Save and sign in again. An unassigned Kiosk user or legacy customer key keeps takeaway access only.
4. Check **Station coverage**. Every station without an active secondary assignment goes to the main screen. With no secondary assignments, the main screen receives all pending items. With no main screen configured, uncovered items remain on the staff order board. A disconnected device still counts as assigned. Edit or deactivate it to redirect pending work.
5. Test with coffee, dosa and idli. The secondary screen has separate coffee and dosa cards with the same ticket number. The main counter handles idli. **Mark station prepared** completes that ticket at this station and alerts captains. The ticket becomes Ready after all stations finish. Staff still control serving and settlement.
6. Changing counter assignments affects pending work on refresh. Changing the station on a product affects future orders only. Existing single-station accounts retain their keys and assignments on upgrade. Install the updated Flutter staff app before activating multi-station routing because older clients cannot select a station for a mixed ticket.

### Preparing tickets in order

**Tickets** shows pending dishes, quantities, kitchen notes, the ticket number and the current table. Tap **Done 1** for one portion. Use **Mark station prepared** only when all remaining dishes on that card are prepared. An earlier order for the same dish must be completed first.

**By item** combines the same menu item within a station across tickets. The highlighted row and button identify the oldest waiting table. If Table 4 orders two dosas, then Table 7 orders one, the next three taps record Table 4, Table 4 and Table 7. A table move preserves the ticket's position. Items added later join at the time of the addition. For synced offline tickets the original order time is used. The kitchen cannot see an offline order until it syncs.

Strapi checks the queue, ticket revision and portion count before accepting each tap. On a stale screen, check the refreshed table and quantity before continuing. A partial completion changes the ticket to Preparing and updates the staff ticket counts. The captain receives a pickup alert when the station finishes its part. All stations must finish before the ticket becomes Ready. Preparation does not change the bill.

Displays refresh every three seconds. They show a stale warning on a failed refresh and retry automatically. Offline sales appear after sync if still queued or preparing. A ticket marked Ready, Served or paid at the counter leaves the kitchen queue. Multiple displays at one station share completion status.

## Start the backend

Use Node 22 with npm. On this Mac use the nvm installation of Node 22. The Homebrew Node binary has a missing library.

```sh
cd backend
npm ci
node setup.js
npm run build
npm start
```

Run setup once on a fresh copy only. This working directory already has a private .env. The setup script refuses to overwrite it. Do not distribute .env or the .tmp database. The lockfile and overrides reflect packages available in the local cache. Review dependencies before deployment.

The local server defaults to http://127.0.0.1:1337. Open /admin on that origin to register the first administrator on a private machine. Content Manager → Dishes controls title, price in paise, category, station and availability. Select the outlet by its name. The Strapi administrator can manage both outlets. The POS API derives outlet and persona from the authenticated account.

Fresh installs populate empty outlets from backend/menus with SEED_MENUS=true. Set it to false to preserve an intentionally empty menu. Startup skips populated outlets and preserves admin edits.

- Coastal 24 uses 6-yakshagana-night-A3-front-back.pdf. Eight size-priced seafood dishes start unavailable. Confirm the sale price in paise before enabling each dish. Premium fish upgrades are excluded.
- Aisir Veg uses Aisiri_Editable_Canva_Menu.pptx (2).pdf from November 10. Sambhar Sadam appears once at ₹60. Breakfast Combo is a single ₹150 item.
- Station assignments are inferred. Staff must manage availability manually, including Sunday and time-specific specials. Prices are menu subtotals. New Coastal 24 tickets add 2.5% CGST and 2.5% SGST. Each component rounds to the nearest paise on the bill subtotal, with ties rounded up. Aisir Veg and tickets already in the database retain their original pricing.

## Restaurant Office

Restaurant Office is for reports and administration. Super Admins configure outlets, tables, stations, products and costs. Use a Captain or Cashier account in Flutter for ticket edits and table changes. Only a Cashier can record payments. Sync outstanding mobile work before upgrading, restart Strapi, then update the Flutter terminals and reload the portal.

Open [Restaurant Office](http://localhost:1337/office/index.html) on the Mac after restarting Strapi. Sign in with the email and password of a Strapi Super Admin. No extra server or device key is needed. The office uses Strapi admin sessions. Super Admins can access both outlets. Other roles and POS device keys cannot use the office API. For another device use the same trusted HTTPS deployment as the staff app with restricted admin access.

The outlet picker changes which outlet you manage. The date range covers inclusive Indian calendar days, up to 93 days at a time. Open orders and current menu availability always show current data. Overview and Bill history refresh every 20 seconds while visible and idle. Use Refresh to load changes elsewhere.

| Page | Workflow |
| --- | --- |
| Overview | Inspect paid sales, money outstanding, estimated balance, top items and missing unit costs. |
| Bill history | View open tickets, review paid bills, export payments and print receipts. Ticket actions are available in the staff app only. |
| Products | Add or edit a menu item. Pick or type a category and station. Set the selling price and estimated per-portion cost in rupees. Turn availability off to retire an item without losing its history. |
| Costs | Record dated operating expenses. To correct a mistake, void the entry with a reason and enter the replacement. |
| Reports | Compare both outlets, review daily sales and product contribution, and download CSV files. |

Enter unit costs before service. The office uses the most recent cost recorded at or before each order. An empty cost is unknown and a zero cost is an explicit estimate. Missing costs suppress the affected estimates. Paid sales use the payment date. Estimated balance deducts GST, the portion costs of the paid items and the operating expenses dated within the range. Do not enter the same ingredients again under operating expenses. No ingredient costs or expenses were assumed. These figures do not implement full accounting or tax reporting.

The browser app is built from `backend/office/main.jsx`. Run `npm run build:office` in backend after changing the JSX or metrics. The compiled assets are included in `backend/public/office`. Backend changes require a restart. The existing Flutter app continues using the same POS routes.

## Upgrade an existing two-outlet pilot

Stop the old Strapi process before starting the new version. Run `npm start` in `backend` with Node 22. The first startup takes a private SQLite backup beside the database named `pos.db.pre-normalization-<timestamp>.bak`. Keep it private. The migration checks ticket totals, source keys, outlet ownership and menu references before schema synchronization. It stages the old data, imports it in one transaction after Strapi creates the new tables, and removes the staging tables on success. It preserves existing menu and ticket IDs, document IDs, timestamps, order sequence and retry keys.

If startup fails, keep the server stopped and inspect the first error. A failed import leaves staging records for retry. For rollback before accepting new orders, keep a copy of the failed database and restore the backup with the previous backend code. Do not restore an old backup over later sales.

## Inspect orders in Strapi

Refresh Content Manager after startup. A super administrator can inspect all eleven collections. For other roles grant the relevant read permissions. POS keys do not grant admin access. Tickets, Ticket Lines and Payments are read-only through the document service. Use the staff app to advance orders and collect cash.

| Collection | SQLite table | Record and key |
| --- | --- | --- |
| POS Users | pos_users | Named login, hashed passkey, persona, outlet, optional kitchen station and active flag |
| Outlets | outlets | One outlet per code, with name, currency and timezone |
| Categories | menu_categories | One shared category per name |
| Kitchen Stations | kitchen_stations | One shared routing label per name |
| Dishes | menu_items | One offering per outlet and title, linked to a category and station |
| Tickets | sales_tickets | One order per outlet, source role and request key |
| Ticket Lines | ticket_lines | One line per ticket and position, with each menu item allowed once per ticket |
| Payments | payments | One Cash, UPI or Card settlement per ticket |
| Product Costs | dish_costs | Effective unit cost by dish and creation timestamp |
| Expense Categories | expense_categories | Unique operating expense category |
| Expenses | expenses | Dated expense with outlet, category, entry reference and optional void reason |

Each table has an integer primary key and a Strapi document ID. The three menu links, ticket outlet, line links to ticket, menu item and station, and payment ticket are foreign keys. A menu item belongs to one outlet. Matching dish names across outlets do not imply identical recipes. Kitchen stations represent routing labels shared by the pilot, without physical station hardware. Use a new station label when changing a route already used by sales.

A blank table number means takeaway. Open a ticket to see its linked items and payment. Each line preserves the title, unit price, quantity and station at sale. Changes to the menu do not reprice old orders. The kitchen stage ends at Served. The payment record determines settlement, and the Flutter app still receives Paid after collection. Prices and amounts are integer paise. The app computes totals from the lines. The Strapi ticket list has no stored total column.

Use this read-only query for a ticket register including computed totals and settlement times.

```sql
SELECT t.id, o.name, t.table_number, t.stage AS kitchen_stage,
       SUM(l.quantity * l.unit_price) AS total_paise,
       p.amount AS paid_paise, p.paid_at
FROM sales_tickets t
JOIN outlets o ON o.id = t.outlet_id
JOIN ticket_lines l ON l.ticket_id = t.id
LEFT JOIN payments p ON p.ticket_id = t.id
GROUP BY t.id, o.name, t.table_number, t.stage, p.amount, p.paid_at
ORDER BY t.id DESC;
```

## Single Windows installer

On the Windows build machine, use the Flutter and Visual Studio C++ tools that already run this project. Install Inno Setup 6.3 or newer once. In PowerShell run:

```powershell
winget install --id JRSoftware.InnoSetup --exact
```

Extract the entire Windows source bundle or use the repository root. Double-click **build-installer.cmd**. For automation run the underlying script instead:

```powershell
.\tools\windows-release.ps1 -Installer
```

The script restores the locked Flutter dependencies, runs tests, compiles the release app and builds one setup file in `dist`. For version 1.1.0+2 on x64 the file is `Restaurant-POS-1.1.0.2-Windows-x64-Setup.exe`. Transfer just the setup EXE. The script also prints its SHA-256 checksum. A failed build leaves the previous setup file in place.

- Use an x64 builder for Windows 10/11 x64 terminals. An ARM64 Flutter build produces a separate native ARM64 installer. There is no 32-bit build.
- Setup includes the Flutter engine, assets, compiled app, plugin DLLs and release Visual C++ runtime DLLs. A normal installation runs per user under Local AppData, creates a Start menu entry and offers a desktop shortcut. Run a newer setup to update. Remove it through Installed apps.
- Setup can run offline. The app connects to `https://billing.dataphion.com` for login and synchronisation. Strapi, credentials, the restaurant database and hardware drivers stay outside this package.
- The installer is unsigned. Test it on a clean Windows PC, including launch, login, upgrade and uninstall, before distribution. Rebuild after Visual C++ runtime updates to distribute the updated app-local DLLs.
- For custom tool locations, pass `-InnoCompiler` with the full path to `ISCC.exe` or `-RuntimeDirectory` with the matching Visual Studio release `VC\Redist\MSVC\<version>\x64\Microsoft.VC143.CRT` directory. Use only redistributable files from the matching Visual Studio installation.
- The original `tools/windows-release.ps1` command without `-Installer` still produces a portable ZIP.

## Build Windows terminals from macOS

Flutter compiles the Windows desktop runner on Windows. The Mac launcher stages the Windows application, Dart code, tests, lockfile and build scripts. It excludes Strapi, databases, device secrets, Android signing files and local build outputs. One staff executable opens either the cashier or kitchen screen based on login.

### Private GitHub Actions build

Run these commands from the project root on the Mac. The first remote command creates a private repository under your account and uploads the staged files. Use a dedicated repository with Actions enabled. GitHub may charge for Windows runner minutes.

```bash
brew install gh
gh auth login --hostname github.com --git-protocol https --scopes workflow
owner=$(gh api user --jq .login)
./build-windows.sh --create-private "$owner/restaurant-windows"
```

For later builds, use `./build-windows.sh --private "$owner/restaurant-windows"`. Each invocation creates a new source branch and retains it in that repository. The script follows the exact commit, waits for tests and packaging, then checks and saves `dist/Restaurant-POS-Windows-x64.zip`. A failed run leaves the last successful ZIP in place. Extract the entire ZIP on each terminal. Install the matching Visual C++ Redistributable if needed, start `restaurant_pos.exe` and enter the HTTPS Strapi origin and assigned login. The ZIP is unsigned. The workflow does not publish the app to a store.

### Windows VM without GitHub

Run `./build-windows.sh --local` to create `dist/Windows-build-source.zip` without uploading anything. Extract it inside Windows with Flutter and Visual Studio Desktop development with C++ installed. In PowerShell at the extracted root, run `./tools/windows-release.ps1`. The output ZIP in dist matches the Windows Flutter toolchain architecture. Use an x64 runner for x64 terminals.

## Run the app

Use Flutter with Dart 3.14 or compatible newer tooling. In another terminal from the project root run the commands for your device.

```sh
cd app
flutter pub get
flutter devices
flutter run
```

The regular Android and Windows apps open self-service when an unassigned **Kiosk** user signs in. Enter the exact POS user name and passkey from the selected Strapi server. A customer can browse the menu and place takeaway orders. Staff tickets, payments and table controls stay hidden. A Kiosk account needs a live connection to sign in.

The dedicated kiosk build accepts kitchen logins, assigned Kiosk accounts, and customer Kiosk logins. For device keys leave Name blank. It rejects cashier, captain and administrative logins. On Windows with Flutter desktop and the Visual Studio C++ desktop toolchain run the following commands.

```powershell
flutter run -d windows --dart-define=KIOSK=true
flutter build windows --release --dart-define=KIOSK=true
```

At startup enter the server origin and your POS login. Leave Name empty only for a registered device key. Press Enter/Done or tap Connect. Flutter preselects `https://billing.dataphion.com` for all platforms and build modes. For local development, enter `http://10.0.2.2:1337` on the Android emulator or `http://127.0.0.1:1337` on the iOS Simulator. Override with --dart-define=POS_URL=https://your-host if needed. After changing Flutter startup defaults use a hot restart (uppercase R in flutter run). For physical devices use a trusted HTTPS reverse proxy pointing to Strapi on a private network. Keep admin access restricted. Do not expose this development service publicly.

## Offline mobile staff mode

Restart the updated Strapi backend first. Stop the old Flutter process, run `flutter pub get` and start a new `flutter run` to register the native SQLite plugin. Hot reload alone cannot add the plugin. Keep the same app installation, server address, POS user, persona and outlet when recovering queued orders. Named cashier, StoreAdmin and BusinessOwner sessions can keep taking orders during a network outage. After restarting the app they must sign in online again. Captains, kitchen displays and kiosks require connectivity.

1. Sign in online once for each outlet on each Android or iOS staff device. Use the same server address when reconnecting. Only legacy staff key accounts can reopen offline after restart, using the same server and key. Allow up to eight seconds for the connection check.
2. While disconnected, use the cached menu and tickets. A local ticket starts with `L-`. Confirm kitchen delivery directly during the outage. Another terminal cannot see a new ticket until Strapi receives it. Designate one person to collect payment for each ticket.
3. Draft quantities, table and note persist. Each submitted order, kitchen action and confirmed payment commits to device SQLite before the app attempts delivery. Tickets shows unconfirmed cash separately. Never collect the same payment twice.
4. Automatic retries run while the app is active, every six seconds when idle, on resume and after local changes. Tap the banner to retry. Reopen the app after a force quit. The phone must run the app to send stored work.
5. Wait for the pending count to clear. A changed menu, competing payment or invalid device time can require staff review under Tickets. Confirm the original details at the counter and retry only after resolving the mismatch. Other valid tickets continue syncing. A rejected key locks access until a valid online sign-in. Do not uninstall, clear app storage or change server origins while work is pending.

The cache is in the app's private SQLite database, without separate database encryption. Android backup is disabled. Use managed devices and strong unique staff keys. Previous offline access can only be revoked when the device contacts Strapi. Each outlet and server has its own cache. Only mobile POS data is cached. Restaurant Office and kiosk mode still need Strapi.

The server applies each ticket batch through `POST /api/pos/sync` in a transaction. The internal `mobile_events` ledger stores a unique event key, ticket reference, payload digest, device time and receipt time. Retried acknowledgements do not repeat the sale. Menu pricing and availability remain server validated. Kitchen steps already completed by another terminal are preserved. The original order and payment times determine the reporting dates, so keep device clocks accurate.

## Outlet layouts and table changes

In **Restaurant Office → Tables**, select the outlet and choose **Add table**. Enter the seating area, table ID (1–999), seats, row and column. For example, use Hall 1 and 2 in row 1, columns 1 and 2, then Terrace 3 in row 1, column 1. The preview uses your grid positions. Select **Save layout**. A table number must be unique within its outlet. Include all occupied numbers when setting up the first layout. Settle or move their tickets before removing them.

On a staff phone or Windows counter, select **Choose table** above the menu, select an area and table, then confirm. The picker shows seat counts and open ticket counts. An occupied table can have several separate tickets. Without a saved layout, staff can still enter a number. Leaving the table blank creates a takeaway order.

In **Tickets**, choose **Move table** or **Assign table**. Cashiers and captains can move a synced unpaid ticket in any kitchen stage, including after service. This requires a live connection. The number, items, totals and completed station work stay on the same ticket. Open pickup alerts and station screens refresh with the new table. Self-service kiosk orders start as takeaway and staff can assign a table later. Paid receipts retain the final table.

## Ticket changes, payment and receipts

Before the GST upgrade, sync all pending devices and back up SQLite. Upgrade Strapi and rebuild the cashier, captain and kiosk clients together. Refresh each client online before resuming offline service so its cached menu includes the correct tax rate. Rebuild the office bundle with `npm run build:office` in backend. Restart Strapi to install the new payment constraints and edit history. Older clients cannot advance a revised ticket.

1. In the cashier or captain app, open **Tickets** and select **Edit ticket** on a synced, unpaid ticket. Choose **Add items** to open the full-screen menu. Browse the same categories as the home screen or search by dish or category. Tap a dish to add a portion, or tap **−** to remove one. The subtotal shows just the additions. Press **Add to ticket**, review the updated bill, then press **Save changes**. Even Ready or Served tickets can receive another round. The same bill and table stay together. Only extra portions enter the kitchen queue, in the order they were added. Each completed round has its own pickup alert. Use **Move table** for seating changes. Edits require a live connection. Choose **Unavailable · Remove** to remove all unprepared portions of a dish from this ticket only. Search for a replacement and select **Save changes**. Prepared portions stay on the bill. If all items are unavailable and none are prepared, remove them all and confirm **Cancel ticket** to close without payment. Table transfers remain available until payment. Tell the kitchen if cooking already started. Saving keeps the ticket number and records the previous contents. Stale saves require a refresh.
2. After service choose **Collect payment**, then **Cash**, **UPI** or **Card**. Verify the money was received before confirming. Digital transactions are recorded manually. Cash today excludes UPI and Card, while the paid count includes all methods.
3. Captains and Cashiers can print or share directly from any running ticket in **Tickets**. The bill shows Unpaid until payment. Expand **Recent paid bills** for the last 20 payments or use **Find by ticket number** while online to retrieve an older paid bill from the same outlet. Use the ticket number, which is separate from the receipt number. Install the printer's Windows driver or Android print service, select the thermal printer and choose its roll width. The app fits the bill to the printable width up to 76 mm. Bluetooth or USB printers that only accept raw ESC/POS commands require a compatible driver or print service.
4. On Android choose **WhatsApp PDF**. Select the recipient and confirm in WhatsApp or WhatsApp Business. On Windows choose **Share PDF** and select WhatsApp if registered in Windows Share. A pending local receipt is marked pending sync. Reprint the synced receipt for the final ticket number.

## Try a sale

1. At Coastal 24 add two Neer Dosa (2 pcs) at ₹45 each, a Kundapura Chicken Ghee Roast at ₹299 and a Fresh Lime Soda at ₹99. The ₹488 subtotal plus ₹12.20 each for CGST and SGST gives ₹512.40. On a phone tap Review order.
2. Choose a table for dine-in or keep Takeaway. Add a kitchen note. Submit once. Kiosk orders get a collection number and pay at the counter.
3. On the staff terminal open Tickets. Start cooking, mark ready and mark served. Other terminals refresh every six seconds.
4. Collect the exact cash amount and confirm. The ticket leaves the open list and cash today increases by ₹512.40. The day resets at midnight in India.
5. Mobile staff orders retry automatically. For online-only terminals, retry an unconfirmed submission with the original order key. Check the staff board before re-entering an order.

## Tests

Run npm test in backend for HTTP parsing, routes, order validation, access separation, retry and cash checks against isolated SQLite. Run `TEST_INSTALLED=true npm test` in backend to exercise migration on a disposable copy of the installed SQLite database. The default migration fixture includes both an open and a paid ticket. Run flutter test and dart analyze in app. The widget tests use mock HTTP responses.

To run the standalone offline test on this Mac with Node 22 and the system SQLite library, start in the project root.

```sh
nvm use 22
cd app/tool/offline_test
dart pub get
dart run check.dart
```

This uses a temporary on-disk mobile database and a separate temporary Strapi server database. It sends real API requests through an in-process HTTP parser, simulates outages and lost responses, closes and reopens the mobile database, and verifies replay, cash, conflicts, credential rejection and outlet isolation.

## Boundaries

This pilot records payment after service. It does not issue fiscal invoices or charge a payment provider. Shared role keys and polling are for development only. Windows kiosk mode restricts app features and still requires OS lockdown. Native builds, live networking, accessibility and hardware need verification before service.

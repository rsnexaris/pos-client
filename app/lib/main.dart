import 'dart:async';
import 'dart:math';
import 'dart:io' show Platform;

import 'package:flutter/services.dart'
    show MethodChannel, HapticFeedback, SystemSound, SystemSoundType;

import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'connect.dart';
import 'offline.dart';
import 'tables.dart';
import 'billing.dart';

const kioskMode = bool.fromEnvironment('KIOSK');
const ink = Color(0xff103d37), paper = Color(0xfff6f5ef);

void main() =>
    runApp(Connect(kioskMode, (api, kiosk) => Restaurant(api, kiosk: kiosk)));

class Restaurant extends StatelessWidget {
  final PosApi api;
  final bool kiosk;
  const Restaurant(this.api, {super.key, this.kiosk = false});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'Restaurant POS',
    theme: ThemeData(
      scaffoldBackgroundColor: paper,
      colorScheme: ColorScheme.fromSeed(seedColor: ink, primary: ink),
      appBarTheme: const AppBarTheme(
        backgroundColor: paper,
        foregroundColor: ink,
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(minimumSize: const Size(48, 52)),
      ),
    ),
    home: Counter(api, kiosk),
  );
}

class Counter extends StatefulWidget {
  final PosApi api;
  final bool kiosk;
  const Counter(this.api, this.kiosk, {super.key});
  @override
  State<Counter> createState() => _CounterState();
}

class _CounterState extends State<Counter> with WidgetsBindingObserver {
  OfflinePos? get store =>
      widget.api is OfflinePos ? widget.api as OfflinePos : null;
  int queued = 0, localCash = 0;
  bool offline = false, syncing = false, restored = false;
  List<Json> tables = [];
  List<Json> issues = [], pendingPaid = [], receipts = [];
  String? storageError;
  String? syncWarning;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && !busy) unawaited(reconnect());
  }

  Future<void> reconnect() async {
    final local = store;
    if (local == null) {
      if (reading) return;
      reading = true;
      try {
        await refresh();
      } finally {
        reading = false;
      }
      return;
    }
    if (syncing || local.locked) return;
    setState(() => syncing = true);
    try {
      await local.sync();
      if (mounted && !busy) await refresh();
    } catch (_) {
      if (mounted) {
        setState(
          () => storageError = 'Local sync failed. Check storage and retry.',
        );
      }
    } finally {
      if (mounted) setState(() => syncing = false);
    }
  }

  Future<void> saveDraft() async {
    final local = store;
    if (local == null || !restored || busy || local.locked) return;
    try {
      await local.draft({
        'items': basket.values.toList(),
        'note': note.text,
        'table': table.text,
      });
      if (mounted && storageError != null) setState(() => storageError = null);
    } catch (_) {
      if (mounted) {
        setState(() => storageError = 'Draft not saved. Check device storage.');
      }
    }
  }

  final search = TextEditingController(),
      note = TextEditingController(),
      table = TextEditingController();
  final basket = <int, Json>{};
  List<Json> menu = [], orders = [];
  String category = 'All', outletName = 'Restaurant POS';
  String? error;
  Json? pending;
  Timer? timer;
  String persona = 'Staff';
  List<Json> alerts = [], daily = [];
  bool get captain => persona == 'Captain';
  bool get reporting => persona == 'StoreAdmin' || persona == 'BusinessOwner';
  bool reading = false;
  static const notifications = MethodChannel('restaurant/captain');
  bool shiftAlerts = false, changingAlerts = false;
  Future<void> toggleAlerts() async {
    if (changingAlerts) return;
    setState(() => changingAlerts = true);
    try {
      final enabled = await notifications.invokeMethod<bool>(
        shiftAlerts ? 'stop' : 'start',
        shiftAlerts ? null : {'url': widget.api.url, 'token': widget.api.key},
      );
      if (!mounted) return;
      if (!shiftAlerts && enabled != true) {
        message(
          'Allow notifications in Android settings to receive background alerts.',
        );
      }
      setState(() => shiftAlerts = enabled == true);
    } catch (_) {
      if (mounted) {
        message('Background alerts unavailable. Keep this screen open.');
      }
    } finally {
      if (mounted) setState(() => changingAlerts = false);
    }
  }

  Future<void> collect(Json notice) async {
    if (busy || error != null) return;
    setState(() {
      busy = true;
      revision++;
    });
    try {
      await widget.api.call({
        'ticket': notice['ticket'],
        'stationId': notice['stationId'],
      }, '/pickup');
    } catch (e) {
      if (mounted) {
        message(
          e is Rejected && e.status == 409
              ? 'Already collected or served.'
              : 'Pickup unconfirmed. Check the queue.',
        );
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
        await refresh();
      }
    }
  }

  Widget pickupBanner() {
    final a = alerts.first;
    return Material(
      color: const Color(0xffdff4b2),
      child: ListTile(
        leading: const Icon(Icons.notifications_active, color: ink),
        title: Text(
          "${a['station']} ready · ${a['seat']} · #${a['ticket']}",
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontWeight: FontWeight.bold),
        ),
        subtitle: Text("${alerts.length} waiting for pickup"),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => setState(() => page = 1),
      ),
    );
  }

  Widget pickupCard(Json a) => Card(
    color: const Color(0xffe4f7c3),
    child: Padding(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            "${a['station']} ready · ${a['seat']} · #${a['ticket']}",
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
          ),
          for (final item in a['items'])
            Text(
              "${item['qty']} × ${item['title']}",
              style: const TextStyle(fontSize: 17),
            ),
          FilledButton(
            onPressed: busy || error != null ? null : () => collect(a),
            child: const Text('Picked up'),
          ),
        ],
      ),
    ),
  );

  int cash = 0, count = 0, page = 0, revision = 0;
  bool busy = false, loaded = false;
  bool get frozen => busy || pending != null || store?.locked == true;
  int get total =>
      basket.values.fold(0, (sum, d) => sum + (d['qty'] * d['price']) as int);
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    refresh().then((_) {
      if (mounted && store != null) unawaited(reconnect());
    });
    timer = Timer.periodic(const Duration(seconds: 3), (tick) {
      if (!busy && (captain || tick.tick.isEven)) unawaited(reconnect());
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    timer?.cancel();
    if (Platform.isAndroid && (shiftAlerts || changingAlerts)) {
      unawaited(notifications.invokeMethod<bool>('stop').then<void>((_) {}));
    }
    for (final c in [search, note, table]) {
      c.dispose();
    }
    widget.api.client.close();
    final local = store;
    if (local != null) unawaited(local.db.close());
    super.dispose();
  }

  Future<void> refresh() async {
    final version = ++revision;
    try {
      final data = await widget.api.call();
      if (!mounted || revision != version) return;
      final incoming = List<Json>.from(data['alerts'] ?? []);
      final known = alerts.map((a) => a['key']).toSet();
      if (!shiftAlerts && incoming.any((a) => !known.contains(a['key']))) {
        unawaited(HapticFeedback.heavyImpact());
        unawaited(SystemSound.play(SystemSoundType.alert));
      }
      setState(() {
        alerts = incoming;
        daily = List<Json>.from(data['daily'] ?? []);
        persona = data['persona'] ?? 'Staff';
        if (!restored) {
          restored = true;
          final draft = data['draft'];
          if (draft != null) {
            for (final d in List<Json>.from(draft['items'])) {
              basket[d['id'] as int] = d;
            }
            table.text = draft['table'];
            note.text = draft['note'];
          }
        }
        offline = store?.offline ?? false;
        syncWarning = store?.warning;
        queued = data['pending'] ?? 0;
        localCash = data['localCash'] ?? 0;
        issues = List<Json>.from(data['issues'] ?? []);
        tables = List<Json>.from(data['tables'] ?? []);
        receipts = List<Json>.from(data['receipts'] ?? []);
        pendingPaid = List<Json>.from(data['pendingPaid'] ?? []);
        outletName = data['outletName'] ?? 'Restaurant POS';
        menu = List<Json>.from(data['menu']);
        orders = List<Json>.from(data['orders'] ?? []);
        cash = data['cash'] ?? 0;
        count = data['count'] ?? 0;
        if (!menu.any((d) => d['category'] == category)) category = 'All';
        loaded = true;
        error = null;
      });
    } catch (e) {
      if (mounted && version == revision) {
        if (e is Rejected &&
            (e.status == 401 || e.status == 403) &&
            widget.api.disconnect != null) {
          widget.api.disconnect!('Session ended. Sign in again.');
          return;
        }
        setState(
          () => error = e is Rejected
              ? 'Access denied. Reopen and sign in online.'
              : store != null
              ? 'Cannot read local storage. Retry.'
              : 'Server unavailable. Retrying…',
        );
      }
    }
  }

  void change(Json d, int delta) {
    if (frozen) return;
    setState(() {
      final id = d['id'] as int;
      final n = (basket[id]?['qty'] ?? 0) + delta;
      if (n <= 0) {
        basket.remove(id);
      } else if (n <= 99) {
        basket[id] = {...d, 'qty': n};
      }
    });
    unawaited(saveDraft());
  }

  void message(String text) => ScaffoldMessenger.of(context)
    ..clearSnackBars()
    ..showSnackBar(SnackBar(content: Text(text)));
  Future<void> submit() async {
    if (busy || basket.isEmpty) return;
    if (basket.length > 50 || total > 100000000) {
      message('Split this order into smaller tickets.');
      return;
    }
    final number = table.text.trim();
    if (number.isNotEmpty && !RegExp(r'^[1-9]\d{0,2}$').hasMatch(number)) {
      message('Enter a table from 1 to 999');
      return;
    }
    if (pending == null &&
        number.isNotEmpty &&
        tables.isNotEmpty &&
        !tables.any((t) => t['number'].toString() == number)) {
      message('Choose a table from the current layout.');
      return;
    }
    final random = Random.secure();
    pending ??= {
      'key': List.generate(
        16,
        (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
      ).join(),
      'seat': number.isEmpty ? 'Takeaway' : 'Table $number',
      'note': note.text.trim(),
      'items': [
        for (final d in basket.values)
          {'id': d['id'], 'qty': d['qty'], 'price': d['price']},
      ],
    };
    setState(() {
      busy = true;
      revision++;
    });
    try {
      final result = await widget.api.call(pending);
      if (!mounted) return;
      setState(() {
        busy = false;
        pending = null;
        basket.clear();
        table.clear();
        note.clear();
        search.clear();
        category = 'All';
        page = 0;
      });
      if (widget.kiosk) {
        await showDialog<void>(
          context: context,
          barrierDismissible: false,
          builder: (ctx) => AlertDialog(
            title: Text('Token #${result['id']}'),
            content: Text('Pay ${money(result['total'])} at the counter.'),
            actions: [
              FilledButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('New order'),
              ),
            ],
          ),
        );
      } else {
        message(
          store == null
              ? 'Ticket #${result['id']} sent to kitchen'
              : '#${result['id']} saved on this device. Delivery pending.',
        );
      }
    } catch (e) {
      if (!mounted) return;
      if (store != null && e is! Rejected) {
        message('Could not save locally. Keep this order and check storage.');
      }
      if (e is Rejected && e.status < 500) {
        pending = null;
        message('Order rejected. Check access and re-add changed items.');
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
        await refresh();
        if (mounted && store != null) unawaited(reconnect());
      }
    }
  }

  Widget tableButton() {
    final number = table.text;
    final area = tables
        .where((t) => t['number'].toString() == number)
        .firstOrNull?['area'];
    return OutlinedButton.icon(
      onPressed: frozen
          ? null
          : () async {
              final choice = await pickTable(
                context,
                tables,
                orders,
                number,
                offline: offline,
              );
              if (!mounted || choice == null || frozen) return;
              setState(() => table.text = choice);
              await saveDraft();
            },
      icon: const Icon(Icons.table_restaurant_outlined),
      label: Text(
        number.isEmpty
            ? 'Choose table · Takeaway'
            : "Table $number${area == null ? '' : ' · $area'} · Change",
        overflow: TextOverflow.ellipsis,
      ),
    );
  }

  Future<void> moveTable(Json order) async {
    final current = order['seat'] == 'Takeaway'
        ? ''
        : order['seat'].toString().substring(6);
    final choice = await pickTable(
      context,
      tables,
      orders,
      current,
      ticket: order,
    );
    if (!mounted || choice == null || busy) return;
    final seat = choice.isEmpty ? 'Takeaway' : 'Table $choice';
    setState(() {
      busy = true;
      revision++;
    });
    try {
      await widget.api.call({
        'seat': seat,
        'version': order['version'],
        'documentId': order['documentId'],
      }, "/${order['id']}/table");
      if (mounted) message("Ticket #${order['id']} moved to $seat");
    } catch (e) {
      if (mounted) {
        message(
          e is Rejected
              ? 'Ticket or layout changed. Refresh before moving.'
              : 'Move unconfirmed. Check the ticket before retrying.',
        );
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
        await reconnect();
      }
    }
  }

  Future<void> edit(Json order) async {
    final body = await showDialog<Json>(
      context: context,
      builder: (_) => TicketEditor(order, menu),
    );
    if (body == null || !mounted || busy) return;
    setState(() {
      busy = true;
      revision++;
    });
    try {
      await widget.api.call(body, "/${order['id']}/edit");
      if (mounted) message("Ticket #${order['id']} updated");
    } catch (e) {
      if (mounted) {
        message(
          e is Rejected
              ? "Ticket or menu changed. Check the refreshed board."
              : "Edit unconfirmed. Check the ticket before retrying.",
        );
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
        await refresh();
      }
    }
  }

  Future<void> advance(Json order) async {
    final pay = order['stage'] == 'Served';
    final method = pay ? await paymentMode(context, order) : null;
    if (!mounted || (pay && method == null)) return;
    setState(() {
      busy = true;
      revision++;
    });
    try {
      await widget.api.call({
        'stage': order['stage'],
        'version': ?order['version'],
        if (pay) ...{'method': method, 'amount': order['total']},
      }, '/${order['ref'] ?? order['id']}');
      if (mounted && pay) {
        message(
          store == null
              ? '$method recorded for #${order['id']}'
              : '$method saved locally for #${order['id']}. Do not collect again.',
        );
      }
    } catch (_) {
      if (mounted) message('Update unconfirmed. Check the refreshed board.');
    } finally {
      if (mounted) {
        setState(() => busy = false);
        await refresh();
        if (mounted && store != null) unawaited(reconnect());
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (store?.locked == true) {
      return const Scaffold(
        body: SafeArea(
          child: Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text(
                'Access changed. Your pending data is saved. Reopen the app and sign in online.',
              ),
            ),
          ),
        ),
      );
    }
    final wide = MediaQuery.sizeOf(context).width >= 900;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          outletName,
          style: const TextStyle(fontWeight: FontWeight.w900),
        ),
        actions: [
          Text(
            widget.kiosk
                ? 'Self service'
                : {
                        'StoreAdmin': 'Store admin',
                        'BusinessOwner': 'Owner',
                      }[persona] ??
                      persona,
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
          if (!widget.kiosk && widget.api.disconnect != null)
            IconButton(
              tooltip: 'Sign out',
              onPressed: busy || syncing || pending != null
                  ? null
                  : widget.api.signOut,
              icon: const Icon(Icons.logout),
            ),
          IconButton(
            tooltip: 'Refresh',
            onPressed: busy || syncing ? null : reconnect,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (captain && Platform.isAndroid)
              SwitchListTile(
                dense: true,
                title: const Text('Background pickup alerts'),
                value: shiftAlerts,
                onChanged: changingAlerts ? null : (_) => toggleAlerts(),
              ),
            if (alerts.isNotEmpty) pickupBanner(),
            if (store != null &&
                (offline ||
                    queued > 0 ||
                    syncWarning != null ||
                    storageError != null))
              Material(
                color: const Color(0xffffedcc),
                child: InkWell(
                  onTap: busy || syncing ? null : reconnect,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      vertical: 8,
                      horizontal: 14,
                    ),
                    child: Row(
                      children: [
                        Icon(offline ? Icons.cloud_off : Icons.sync),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            storageError ??
                                syncWarning ??
                                "${offline ? 'Offline · ' : ''}$queued pending · ${issues.isNotEmpty
                                    ? 'Review Tickets'
                                    : syncing
                                    ? 'Syncing…'
                                    : 'Tap to sync'}",
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            if (error != null)
              Text(error!, style: const TextStyle(color: Colors.red)),
            if (busy || (!loaded && error == null))
              const LinearProgressIndicator(),
            Expanded(
              child: !loaded
                  ? const SizedBox.shrink()
                  : reporting
                  ? salesReport()
                  : page == 1
                  ? board()
                  : wide
                  ? Row(
                      children: [
                        Expanded(child: catalog()),
                        SizedBox(width: 360, child: cart()),
                      ],
                    )
                  : page == 2
                  ? cart()
                  : catalog(),
            ),
            if (!wide && page == 0 && basket.isNotEmpty)
              Padding(
                padding: const EdgeInsets.all(12),
                child: FilledButton(
                  onPressed: () => setState(() => page = 2),
                  child: Center(
                    child: Text('Review order  ·  ${money(total)}'),
                  ),
                ),
              ),
          ],
        ),
      ),
      bottomNavigationBar: widget.kiosk || reporting || !loaded
          ? null
          : NavigationBar(
              selectedIndex: page == 1 ? 1 : 0,
              onDestinationSelected: (n) => setState(() => page = n),
              destinations: [
                const NavigationDestination(
                  icon: Icon(Icons.restaurant_menu),
                  label: 'Menu',
                ),
                NavigationDestination(
                  icon: const Icon(Icons.receipt_long),
                  label: 'Tickets (${orders.length})',
                ),
              ],
            ),
    );
  }

  Widget catalog() {
    final categories = {'All', ...menu.map((d) => d['category'] as String)};
    final visible = menu
        .where(
          (d) =>
              (category == 'All' || category == d['category']) &&
              d['title'].toString().toLowerCase().contains(
                search.text.toLowerCase().trim(),
              ),
        )
        .toList();
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14),
      child: Column(
        children: [
          if (!widget.kiosk)
            Align(alignment: Alignment.centerLeft, child: tableButton()),
          TextField(
            controller: search,
            onChanged: (_) => setState(() {}),
            decoration: const InputDecoration(
              prefixIcon: Icon(Icons.search),
              hintText: 'Search dishes',
              filled: true,
              fillColor: Colors.white,
              border: OutlineInputBorder(),
            ),
          ),
          SizedBox(
            height: 64,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                for (final c in categories)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: Text(c),
                      selected: c == category,
                      onSelected: (_) => setState(() => category = c),
                    ),
                  ),
              ],
            ),
          ),
          if (loaded && visible.isEmpty) const Text('No matching dishes'),
          Expanded(
            child: GridView.builder(
              gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                maxCrossAxisExtent: 240,
                mainAxisExtent: 150,
                crossAxisSpacing: 10,
                mainAxisSpacing: 10,
              ),
              itemCount: visible.length,
              itemBuilder: (ctx, i) {
                final d = visible[i], qty = basket[d['id']]?['qty'];
                return Material(
                  color: qty == null ? Colors.white : const Color(0xffd5eee2),
                  borderRadius: BorderRadius.circular(18),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    onTap: frozen ? null : () => change(d, 1),
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  d['category'],
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(color: ink),
                                ),
                              ),
                              if (qty != null) Text('×$qty'),
                            ],
                          ),
                          const SizedBox(height: 6),
                          Text(
                            d['title'],
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const Spacer(),
                          Row(
                            children: [
                              Expanded(child: Text(money(d['price']))),
                              const Icon(Icons.add_circle, color: ink),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget cart() => ColoredBox(
    color: Colors.white,
    child: Padding(
      padding: const EdgeInsets.all(14),
      child: Column(
        children: [
          Row(
            children: [
              if (page == 2)
                BackButton(onPressed: () => setState(() => page = 0)),
              const Expanded(
                child: Text(
                  'Your order',
                  style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
                ),
              ),
              TextButton(
                onPressed: frozen
                    ? null
                    : () => setState(() {
                        basket.clear();
                        table.clear();
                        note.clear();
                        unawaited(saveDraft());
                        page = 0;
                      }),
                child: const Text('Clear'),
              ),
            ],
          ),
          Expanded(
            child: ListView(
              children: [
                if (basket.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 32),
                    child: Text('Tap a dish to add it.'),
                  ),
                for (final d in basket.values)
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        d['title'],
                        style: const TextStyle(fontWeight: FontWeight.bold),
                      ),
                      Row(
                        children: [
                          Expanded(child: Text(money(d['price'] * d['qty']))),
                          IconButton(
                            tooltip: 'Decrease',
                            onPressed: frozen ? null : () => change(d, -1),
                            icon: const Icon(Icons.remove_circle_outline),
                          ),
                          Text('${d['qty']}'),
                          IconButton(
                            tooltip: 'Increase',
                            onPressed: frozen ? null : () => change(d, 1),
                            icon: const Icon(Icons.add_circle_outline),
                          ),
                        ],
                      ),
                      const Divider(),
                    ],
                  ),
                if (!widget.kiosk && tables.isEmpty)
                  TextField(
                    enabled: !frozen,
                    controller: table,
                    onChanged: (_) {
                      setState(() {});
                      unawaited(saveDraft());
                    },
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(
                      labelText: 'Table no. · blank for takeaway',
                    ),
                  ),
                TextField(
                  enabled: !frozen,
                  controller: note,
                  onChanged: (_) => unawaited(saveDraft()),
                  maxLength: 180,
                  decoration: const InputDecoration(labelText: 'Kitchen note'),
                ),
              ],
            ),
          ),
          if (!widget.kiosk && tables.isNotEmpty && page == 2) tableButton(),
          if (pending != null && !busy)
            const Text("Receipt unconfirmed. Retry this same order."),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: busy || basket.isEmpty || store?.locked == true
                  ? null
                  : submit,
              child: Text(
                "${pending != null
                    ? 'Retry order'
                    : widget.kiosk
                    ? 'Place order'
                    : offline
                    ? 'Save offline'
                    : 'Send to kitchen'}  ·  ${money(total)}",
              ),
            ),
          ),
        ],
      ),
    ),
  );

  Widget salesReport() => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      const Text(
        'Daily sales',
        style: TextStyle(fontWeight: FontWeight.bold, fontSize: 18),
      ),
      for (final row in daily)
        ListTile(
          title: Text(row['name']),
          subtitle: Text("${row['bills']} paid"),
          trailing: Text(money(row['sales'] ?? 0)),
        ),
      if (daily.isEmpty) const Text('No sales to show today.'),
    ],
  );

  Widget board() {
    const actions = {
      'Queued': 'Start cooking',
      'Preparing': 'Mark ready',
      'Ready': 'Mark served',
      'Served': 'Collect payment',
    };
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        for (final a in alerts) pickupCard(a),
        if (!captain)
          Text(
            'Cash today   ${money(cash)}   ·   $count paid',
            style: const TextStyle(
              fontWeight: FontWeight.bold,
              fontSize: 18,
              color: ink,
            ),
          ),
        if (localCash > 0)
          Text(
            'Cash awaiting sync today · ${money(localCash)}',
            style: const TextStyle(fontWeight: FontWeight.bold),
          ),
        if (!captain && receipts.isNotEmpty)
          ExpansionTile(
            title: const Text('Recent paid bills'),
            children: [
              for (final bill in receipts)
                ListTile(
                  title: Text(
                    "#${bill['id']} · ${bill['seat']} · ${bill['method']} · ${money(bill['total'])}",
                  ),
                  subtitle: BillActions(outletName, bill),
                ),
            ],
          ),
        for (final paid in pendingPaid)
          Card(
            child: ExpansionTile(
              title: Text("#${paid['id']} · ${money(paid['total'])}"),
              subtitle: Text(
                "${paid['method'] ?? 'Cash'} saved · Awaiting sync",
              ),
              children: [
                BillActions(outletName, paid),
                for (final line in paid['lines'])
                  ListTile(
                    title: Text("${line['qty']} × ${line['title']}"),
                    trailing: Text(money(line['qty'] * line['price'])),
                  ),
              ],
            ),
          ),
        for (final issue in issues)
          Card(
            color: const Color(0xffffedcc),
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    "Review #${issue['id']} · ${issue['seat']} · ${money(issue['total'])}",
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                  Text(issue['problem']),
                  if (issue['stage'] == 'Paid')
                    const Text(
                      'Payment was recorded locally. Do not collect it again.',
                    ),
                  for (final line in issue['lines'])
                    Text(
                      "${line['qty']} × ${line['title']} · ${money(line['price'])} each",
                    ),
                  TextButton(
                    onPressed: busy || syncing
                        ? null
                        : () async {
                            await store!.retry(issue['ref']);
                            if (mounted) await reconnect();
                          },
                    child: const Text('Retry after review'),
                  ),
                ],
              ),
            ),
          ),
        if (orders.isEmpty)
          const Padding(
            padding: EdgeInsets.only(top: 24),
            child: Text('No open tickets'),
          ),
        for (final o in orders)
          Card(
            color: Colors.white,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    "#${o['id']}   ${o['seat']}   ·   ${o['stage']}",
                    style: const TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 18,
                    ),
                  ),
                  if ((o['pending'] ?? 0) > 0)
                    Text(
                      o['problem'] != null
                          ? 'Sync needs review'
                          : o['id'] is String
                          ? 'Local only · Tell the kitchen directly'
                          : 'Changes pending sync',
                      style: const TextStyle(color: Colors.deepOrange),
                    ),
                  const Divider(),
                  for (final l in o['lines'])
                    Text(
                      "${l['qty']} × ${l['title']}   ·   ${l['station']}${l['prepared'] == null ? '' : ' · ${l['prepared']}/${l['qty']} prepared'}",
                    ),
                  if ((o['note'] ?? '') != '')
                    Text(
                      o['note'],
                      style: const TextStyle(color: Colors.deepOrange),
                    ),
                  if (o['version'] != null)
                    TextButton.icon(
                      onPressed:
                          busy ||
                              offline ||
                              error != null ||
                              (o['pending'] ?? 0) > 0
                          ? null
                          : () => moveTable(o),
                      icon: const Icon(Icons.table_restaurant_outlined),
                      label: Text(
                        o['seat'] == 'Takeaway' ? 'Assign table' : 'Move table',
                      ),
                    ),
                  if (o['editable'] == true)
                    TextButton.icon(
                      onPressed:
                          offline ||
                              busy ||
                              error != null ||
                              (o['pending'] ?? 0) > 0
                          ? null
                          : () => edit(o),
                      icon: const Icon(Icons.edit_outlined),
                      label: const Text('Edit ticket'),
                    ),
                  if (!captain) BillActions(outletName, o),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(child: Text(money(o['total']))),
                      if (!captain || o['stage'] == 'Ready')
                        FilledButton(
                          onPressed:
                              busy || error != null || o['problem'] != null
                              ? null
                              : () => advance(o),
                          child: Text(actions[o['stage']]!),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

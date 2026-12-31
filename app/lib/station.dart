import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'api.dart';

class StationScreen extends StatefulWidget {
  final PosApi api;
  final Json initial;
  final void Function(String?) disconnect;
  const StationScreen(this.api, this.initial, this.disconnect, {super.key});

  @override
  State<StationScreen> createState() => _StationScreenState();
}

typedef _Portion = ({Json ticket, Json line});

class _StationScreenState extends State<StationScreen> {
  late Json board = widget.initial;
  late final Timer timer;
  bool busy = false, stale = false, grouped = false;
  String? notice;
  static const ink = Color(0xff103d37);
  static const heading = TextStyle(
    fontSize: 20,
    fontWeight: FontWeight.bold,
    color: ink,
  );

  @override
  void initState() {
    super.initState();
    timer = Timer.periodic(const Duration(seconds: 3), (_) => refresh());
  }

  @override
  void dispose() {
    timer.cancel();
    widget.api.client.close();
    super.dispose();
  }

  Future<void> refresh([Json? ticket, Json? line]) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final result = await widget.api.call(
        ticket == null
            ? null
            : {
                'id': ticket['id'],
                'stationId': ?ticket['stationId'],
                'version': ?ticket['version'],
                if (line != null) ...{
                  'batchId': line['batchId'],
                  'done': line['done'],
                },
              },
        '/station',
      );
      if (!mounted) return;
      board = result;
      stale = false;
      if (ticket != null) {
        notice =
            "${line == null ? 'Station prepared' : '1 × ${line['title']} done'} · ${ticket['seat']} · #${ticket['id']}";
      }
    } catch (e) {
      if (!mounted) return;
      if (e is Rejected && (e.status == 401 || e.status == 403)) {
        timer.cancel();
        widget.disconnect(
          'Station access removed. Ask the manager for a new key.',
        );
        return;
      }
      if (ticket != null &&
          e is Rejected &&
          (e.status == 404 || e.status == 409)) {
        notice = 'Queue changed. Check the next table before continuing.';
        busy = false;
        await refresh();
        return;
      }
      if (ticket != null) {
        notice = 'Update unconfirmed. Check the refreshed quantities.';
      }
      stale = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  String age(String at) {
    final minutes = DateTime.now().difference(DateTime.parse(at)).inMinutes;
    return minutes < 1 ? 'Just now' : '$minutes min';
  }

  Widget done(Json ticket, Json line, {bool showTable = false}) =>
      FilledButton.icon(
        onPressed: busy || stale || line['next'] != true
            ? null
            : () => refresh(ticket, line),
        icon: const Icon(Icons.check),
        label: Text(
          showTable
              ? "Done 1 · ${ticket['seat']} · #${ticket['id']}"
              : 'Done 1',
        ),
      );

  Widget note(Json ticket) => (ticket['note'] ?? '').isEmpty
      ? const SizedBox.shrink()
      : Text(
          "Order note · ${ticket['note']}",
          style: const TextStyle(
            fontSize: 17,
            color: Color(0xff914000),
            fontWeight: FontWeight.w600,
          ),
        );

  Widget ticketCard(Json ticket) {
    final lines = (ticket['lines'] as List).cast<Json>();
    final legacy = lines.first['batchId'] == null;
    final canFinish = lines.every((line) => line['next'] != false);
    return Card(
      key: ValueKey("${ticket['id']}-${ticket['stationId']}"),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              "#${ticket['id']}  ·  ${ticket['seat']}  ·  ${age(ticket['createdAt'])}",
              style: heading,
            ),
            if (ticket['station'] != null)
              Text(ticket['station'], style: const TextStyle(fontSize: 17)),
            note(ticket),
            for (final line in lines) ...[
              const Divider(),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      "${line['qty']} × ${line['title']}",
                      style: heading,
                    ),
                  ),
                  if (!legacy && line['next'] == true) done(ticket, line),
                  if (line['next'] == false) const Text('Waiting turn'),
                ],
              ),
            ],
            const SizedBox(height: 12),
            if (legacy || canFinish)
              FilledButton(
                onPressed: busy || stale ? null : () => refresh(ticket),
                child: Padding(
                  padding: const EdgeInsets.all(10),
                  child: Text(legacy ? 'Mark ready' : 'Mark station prepared'),
                ),
              )
            else
              const Text(
                'An earlier order has priority. See By item for the next table.',
              ),
          ],
        ),
      ),
    );
  }

  Widget groupCard(List<_Portion> group) {
    final first = group.first;
    final count = group.fold<int>(0, (sum, p) => sum + (p.line['qty'] as int));
    return Card(
      key: ValueKey("${first.ticket['stationId']}-${first.line['dishId']}"),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text("${first.ticket['station']} · $count remaining"),
            Text(
              "${first.line['title']}",
              style: const TextStyle(
                fontWeight: FontWeight.bold,
                fontSize: 24,
                color: ink,
              ),
            ),
            const SizedBox(height: 8),
            for (final (i, p) in group.indexed)
              Container(
                color: i == 0 ? const Color(0xffdcf4e8) : null,
                padding: const EdgeInsets.all(10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      "${i == 0 ? 'Next · ' : ''}${p.ticket['seat']} · #${p.ticket['id']} · ×${p.line['qty']}",
                      style: TextStyle(
                        fontSize: 17,
                        fontWeight: i == 0
                            ? FontWeight.bold
                            : FontWeight.normal,
                      ),
                    ),
                    Text(age(p.line['placedAt'] ?? p.ticket['createdAt'])),
                    note(p.ticket),
                    if (i == 0) ...[
                      const SizedBox(height: 6),
                      done(p.ticket, p.line, showTable: true),
                    ],
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final orders = (board['orders'] as List).cast<Json>();
    final groups = <(int, int), List<_Portion>>{};
    for (final ticket in orders) {
      for (final line in (ticket['lines'] as List).cast<Json>()) {
        if (line['batchId'] == null) continue;
        final key = (ticket['stationId'] as int, line['dishId'] as int);
        (groups[key] ??= []).add((ticket: ticket, line: line));
      }
    }
    final dishes = groups.values.toList();
    for (final g in dishes) {
      g.sort((a, b) => (a.line['rank'] as int).compareTo(b.line['rank']));
    }
    dishes.sort(
      (a, b) => (a.first.line['rank'] as int).compareTo(b.first.line['rank']),
    );
    final byItem = grouped && dishes.isNotEmpty;
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorSchemeSeed: ink,
        scaffoldBackgroundColor: const Color(0xfff6f5ef),
      ),
      home: Scaffold(
        appBar: AppBar(
          title: Text(board['station']),
          actions: [
            IconButton(
              tooltip: 'Refresh',
              onPressed: busy ? null : () => refresh(),
              icon: const Icon(Icons.refresh),
            ),
            IconButton(
              tooltip: 'Disconnect',
              onPressed: busy ? null : widget.api.signOut,
              icon: const Icon(Icons.logout),
            ),
          ],
        ),
        body: SafeArea(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 10, 16, 6),
                child: Text(
                  "${board['outlet']}  ·  ${board['device']}  ·  ${orders.length} pending",
                ),
              ),
              if (dishes.isNotEmpty || orders.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 14),
                  child: SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment(value: false, label: Text('Tickets')),
                      ButtonSegment(value: true, label: Text('By item')),
                    ],
                    selected: {grouped},
                    onSelectionChanged: (v) =>
                        setState(() => grouped = v.single),
                  ),
                ),
              if (stale || notice != null)
                Container(
                  color: stale
                      ? const Color(0xffffe1ac)
                      : const Color(0xffdcf4e8),
                  padding: const EdgeInsets.all(10),
                  child: Text(
                    stale
                        ? 'Connection lost. Showing the last queue. Reconnecting…'
                        : notice!,
                  ),
                ),
              Expanded(
                child: orders.isEmpty
                    ? Center(
                        child: Text(
                          stale ? 'Waiting for connection' : 'All caught up',
                          style: const TextStyle(fontSize: 24),
                        ),
                      )
                    : ListView.builder(
                        key: ValueKey(byItem),
                        padding: const EdgeInsets.all(10),
                        itemCount: byItem ? dishes.length : orders.length,
                        itemBuilder: (_, i) => byItem
                            ? groupCard(dishes[i])
                            : ticketCard(orders[i]),
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

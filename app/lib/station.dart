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

class _StationScreenState extends State<StationScreen> {
  late Json board = widget.initial;
  late final Timer timer;
  bool busy = false;
  bool stale = false;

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

  Future<void> refresh([int? id, int? stationId, int? version]) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final result = await widget.api.call(
        id == null
            ? null
            : {'id': id, 'stationId': ?stationId, 'version': ?version},
        '/station',
      );
      if (!mounted) return;
      board = result;
      stale = false;
    } catch (e) {
      if (!mounted) return;
      if (e is Rejected && (e.status == 401 || e.status == 403)) {
        timer.cancel();
        widget.disconnect(
          'Station access removed. Ask the manager for a new key.',
        );
        return;
      }
      if (id != null && e is Rejected && (e.status == 404 || e.status == 409)) {
        // A manager may have rerouted the line while this screen was open.
        busy = false;
        await refresh();
        return;
      }
      stale = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final orders = (board['orders'] as List).cast<Json>();
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorSchemeSeed: const Color(0xff103d37),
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
        body: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: Text(
                "${board['outlet']}  ·  ${board['device']}  ·  ${orders.length} pending",
              ),
            ),
            if (stale)
              const ColoredBox(
                color: Color(0xffffe1ac),
                child: Padding(
                  padding: EdgeInsets.all(16),
                  child: Text(
                    'Connection lost. Showing the last queue. Reconnecting…',
                  ),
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
                      padding: const EdgeInsets.all(12),
                      itemCount: orders.length,
                      itemBuilder: (context, index) {
                        final ticket = orders[index];
                        final age = DateTime.now()
                            .difference(DateTime.parse(ticket['createdAt']))
                            .inMinutes;
                        return Card(
                          key: ValueKey(
                            "${ticket['id']}-${ticket['stationId']}",
                          ),
                          child: Padding(
                            padding: const EdgeInsets.all(18),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Text(
                                  "#${ticket['id']}  ·  ${ticket['seat']}  ·  ${age < 0 ? 0 : age} min",
                                  style: const TextStyle(
                                    fontSize: 18,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                                if (ticket['station'] != null)
                                  Text(
                                    ticket['station'],
                                    style: const TextStyle(
                                      fontSize: 20,
                                      fontWeight: FontWeight.bold,
                                      color: Color(0xff12604f),
                                    ),
                                  ),
                                const Divider(),
                                for (final line in ticket['lines'])
                                  Text(
                                    "${line['qty']} × ${line['title']}",
                                    style: const TextStyle(
                                      fontSize: 24,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                if ((ticket['note'] ?? '').isNotEmpty)
                                  Text(
                                    "Order note · ${ticket['note']}",
                                    style: const TextStyle(fontSize: 17),
                                  ),
                                const SizedBox(height: 16),
                                FilledButton(
                                  onPressed: busy || stale
                                      ? null
                                      : () => refresh(
                                          ticket['id'],
                                          ticket['stationId'],
                                          ticket['version'],
                                        ),
                                  child: const Padding(
                                    padding: EdgeInsets.all(12),
                                    child: Text('Mark ready'),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

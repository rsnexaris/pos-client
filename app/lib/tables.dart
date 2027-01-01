import 'package:material_ui/material_ui.dart';

import 'api.dart';

/// An empty number represents takeaway. Closing without confirming returns null.
Future<String?> pickTable(
  BuildContext context,
  List<Json> tables,
  List<Json> orders,
  String current, {
  Json? ticket,
  bool offline = false,
}) {
  String selected = current;
  final areas = tables.map((t) => t['area'] as String).toSet();
  String area =
      tables
          .where((t) => t['number'].toString() == current)
          .firstOrNull?['area'] ??
      areas.firstOrNull ??
      '';
  int occupied(String n) => orders
      .where(
        (o) =>
            o['seat'] == 'Table $n' &&
            (ticket == null || o['id'] != ticket['id']),
      )
      .length;
  return showDialog<String>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (context, update) {
        final visible = tables.where((t) => t['area'] == area).toList();
        final cells = {for (final t in visible) (t['row'], t['column']): t};
        int extent(String key) =>
            visible.fold<int>(1, (max, t) => t[key] > max ? t[key] : max);
        final valid =
            selected.isEmpty ||
            (tables.isEmpty
                ? RegExp(r'^[1-9]\d{0,2}$').hasMatch(selected)
                : tables.any((t) => t['number'].toString() == selected));
        return AlertDialog(
          insetPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 20,
          ),
          title: Text(
            ticket == null
                ? 'Choose table'
                : "Move #${ticket['id']} · ${ticket['seat']}",
          ),
          content: SizedBox(
            width: 620,
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (offline)
                    const Text('Offline · Availability may have changed.'),
                  if (tables.isEmpty)
                    TextFormField(
                      initialValue: current,
                      autofocus: true,
                      keyboardType: TextInputType.number,
                      decoration: InputDecoration(
                        labelText: 'Table number · blank for takeaway',
                        errorText: valid ? null : 'Enter 1 to 999',
                      ),
                      onChanged: (value) =>
                          update(() => selected = value.trim()),
                    )
                  else ...[
                    Wrap(
                      spacing: 8,
                      children: [
                        ChoiceChip(
                          label: const Text('Takeaway'),
                          selected: selected.isEmpty,
                          onSelected: (_) => update(() => selected = ''),
                        ),
                        for (final name in areas)
                          ChoiceChip(
                            label: Text(name),
                            selected: name == area,
                            onSelected: (_) => update(() => area = name),
                          ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: Column(
                        children: [
                          for (int r = 1; r <= extent('row'); r++)
                            Row(
                              children: [
                                for (int c = 1; c <= extent('column'); c++)
                                  if (cells[(r, c)] case final Json t)
                                    _TableTile(
                                      t,
                                      t['number'].toString() == selected,
                                      occupied(t['number'].toString()),
                                      () => update(
                                        () => selected = t['number'].toString(),
                                      ),
                                    )
                                  else
                                    const SizedBox(width: 116, height: 90),
                              ],
                            ),
                        ],
                      ),
                    ),
                  ],
                  if (occupied(selected) > 0)
                    const Text(
                      'Already occupied. Tickets will stay separate.',
                      style: TextStyle(color: Color(0xff884200)),
                    ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: !valid || (ticket != null && current == selected)
                  ? null
                  : () => Navigator.pop(ctx, selected),
              child: Text(
                "${ticket == null ? 'Use' : 'Move to'} ${selected.isEmpty ? 'takeaway' : 'Table $selected'}",
              ),
            ),
          ],
        );
      },
    ),
  );
}

class _TableTile extends StatelessWidget {
  const _TableTile(this.table, this.selected, this.open, this.select);
  final Json table;
  final bool selected;
  final int open;
  final VoidCallback select;
  @override
  Widget build(BuildContext context) => ConstrainedBox(
    // Preserve grid columns while allowing wrapped labels to grow the row.
    constraints: const BoxConstraints(
      minWidth: 116,
      maxWidth: 116,
      minHeight: 90,
    ),
    child: Padding(
      padding: const EdgeInsets.all(4),
      child: TextButton(
        style: TextButton.styleFrom(
          padding: const EdgeInsets.all(4),
          backgroundColor: selected
              ? const Color(0xff103d37)
              : open > 0
              ? const Color(0xffffebc6)
              : const Color(0xffe2f2ea),
          foregroundColor: selected ? Colors.white : const Color(0xff103d37),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
        ),
        onPressed: select,
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(
              "Table ${table['number']}",
              style: const TextStyle(fontWeight: FontWeight.bold),
            ),
            Text("${table['seats']} seats"),
            Text(open == 0 ? 'Free' : '$open open'),
          ],
        ),
      ),
    ),
  );
}

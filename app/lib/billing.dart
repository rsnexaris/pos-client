import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'receipt.dart';

String money(int n) =>
    '₹${n ~/ 100}${n % 100 == 0 ? '' : '.${(n % 100).toString().padLeft(2, '0')}'}';

Future<String?> paymentMode(BuildContext context, Json order) {
  String selected = 'Cash';
  return showDialog<String>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (context, update) => AlertDialog(
        title: Text("Payment for #${order['id']}"),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              money(order['total']),
              style: Theme.of(context).textTheme.headlineMedium,
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              children: [
                for (final mode in ['Cash', 'UPI', 'Card'])
                  ChoiceChip(
                    label: Text(mode),
                    selected: mode == selected,
                    onSelected: (_) => update(() => selected = mode),
                  ),
              ],
            ),
            const SizedBox(height: 12),
            const Text('Confirm only after receiving payment.'),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, selected),
            child: Text('Confirm $selected'),
          ),
        ],
      ),
    ),
  );
}

class TicketEditor extends StatefulWidget {
  const TicketEditor(this.order, this.menu, {super.key});
  final Json order;
  final List<Json> menu;
  @override
  State<TicketEditor> createState() => _EditorState();
}

class _EditorState extends State<TicketEditor> {
  late final lines = {
    for (final d in List<Json>.from(widget.order['lines']))
      d['id'] as int: Json.from(d),
  };
  late String note = widget.order['note'] ?? '';
  String search = '';
  void change(Json d, int delta) => setState(() {
    final id = d['id'] as int;
    final qty = (lines[id]?['qty'] ?? 0) + delta;
    if (qty == 0) {
      lines.remove(id);
    } else if (qty <= 99) {
      lines[id] = {...d, 'qty': qty};
    }
  });
  @override
  Widget build(BuildContext context) {
    final total = lines.values.fold<int>(
      0,
      (sum, l) => sum + (l['price'] * l['qty']) as int,
    );

    return AlertDialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 20),
      title: Text("Edit #${widget.order['id']} · ${money(total)}"),
      content: SizedBox(
        width: 480,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (widget.order['stage'] == 'Preparing')
                const Text(
                  'Cooking has started. Tell the kitchen about any changes.',
                ),
              TextFormField(
                initialValue: note,
                maxLength: 180,
                decoration: const InputDecoration(labelText: 'Kitchen note'),
                onChanged: (v) => note = v.trim(),
              ),
              for (final d in lines.values)
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        "${d['title']}\n${money(d['price'] * d['qty'])}",
                      ),
                    ),
                    IconButton(
                      tooltip: 'Remove one',
                      onPressed: () => change(d, -1),
                      icon: Icon(
                        d['qty'] == 1 ? Icons.delete_outline : Icons.remove,
                      ),
                    ),
                    Text("${d['qty']}"),
                    IconButton(
                      tooltip: 'Add one',
                      onPressed: d['qty'] >= 99 ? null : () => change(d, 1),
                      icon: const Icon(Icons.add),
                    ),
                  ],
                ),
              TextField(
                decoration: const InputDecoration(
                  prefixIcon: Icon(Icons.search),
                  hintText: 'Find items to add',
                ),
                onChanged: (v) =>
                    setState(() => search = v.trim().toLowerCase()),
              ),
              if (search.isNotEmpty)
                for (final d in widget.menu.where(
                  (d) =>
                      d['title'].toString().toLowerCase().contains(search) &&
                      !lines.containsKey(d['id']),
                ))
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(d['title']),
                    subtitle: Text(money(d['price'])),
                    trailing: const Icon(Icons.add),
                    onTap: () => change(d, 1),
                  ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: lines.isEmpty || lines.length > 50 || total > 100000000
              ? null
              : () => Navigator.pop(context, {
                  for (final k in ['version', 'documentId', 'stage'])
                    k: widget.order[k],
                  'seat': widget.order['seat'],
                  'note': note,
                  'items': [
                    for (final d in lines.values)
                      {
                        for (final k in [
                          'id',
                          'price',
                          'qty',
                          'title',
                          'station',
                        ])
                          k: d[k],
                      },
                  ],
                }),
          child: const Text('Save changes'),
        ),
      ],
    );
  }
}

class BillActions extends StatelessWidget {
  const BillActions(this.outlet, this.order, {super.key});
  final String outlet;
  final Json order;
  Future<void> send(BuildContext context, bool share) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final image = await renderBill(outlet, order, money);
      if (!context.mounted) return;
      await const MethodChannel('restaurant/bills')
          .invokeMethod<void>(share ? 'share' : 'print', {
            'name': "Bill-${order['id']}",
            'width': billWidth,
            'data': share ? billPdf(image) : image,
          });
    } catch (e) {
      if (messenger.mounted) {
        messenger.showSnackBar(
          SnackBar(
            content: Text(
              e is PlatformException && e.message != null
                  ? e.message!
                  : share
                  ? 'Could not share. Check WhatsApp is installed.'
                  : 'Could not print. Check the printer and driver.',
            ),
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 6,
    children: [
      TextButton.icon(
        onPressed: () => send(context, false),
        icon: const Icon(Icons.print_outlined),
        label: const Text('Print bill'),
      ),
      TextButton.icon(
        onPressed: () => send(context, true),
        icon: const Icon(Icons.share_outlined),
        label: Text(Platform.isWindows ? 'Share PDF' : 'WhatsApp PDF'),
      ),
    ],
  );
}

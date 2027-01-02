import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'tax.dart';
import 'catalog.dart';
import 'receipt.dart';

export 'catalog.dart' show money;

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
              receiptMoney(order['total']),
              style: Theme.of(context).textTheme.headlineMedium,
            ),
            if ((order['gstBps'] ?? 0) > 0)
              Text(
                "Subtotal ${receiptMoney(order['subtotal'])}\nCGST ${receiptMoney(order['cgst'])} · SGST ${receiptMoney(order['sgst'])}",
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
  bool get repeat => const ['Ready', 'Served'].contains(widget.order['stage']);

  Future<void> addItems() async {
    final selected = await Navigator.of(context).push<Map<int, int>>(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (_) =>
            AddItemsPage(order: widget.order, menu: widget.menu, lines: lines),
      ),
    );
    if (!mounted || selected == null) return;
    for (final d in widget.menu) {
      final qty = selected[d['id']] ?? 0;
      if (qty > 0) change(lines[d['id']] ?? d, qty);
    }
  }

  int remaining(Json d) => (d['qty'] as int) - (d['prepared'] as int? ?? 0);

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
    final subtotal = lines.values.fold<int>(
      0,
      (sum, l) => sum + (l['price'] * l['qty']) as int,
    );

    final total = billTotal(subtotal, widget.order['gstBps'] ?? 0);
    return AlertDialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 20),
      title: Text("Edit #${widget.order['id']} · ${money(total)}"),
      content: SizedBox(
        width: 480,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: addItems,
                  icon: const Icon(Icons.add),
                  label: const Text('Add items'),
                ),
              ),
              if (repeat)
                const Text('Only extra portions will go to the kitchen.'),
              if (widget.order['stage'] == 'Preparing')
                const Text(
                  'Prepared portions stay on the bill. Tell the kitchen about changes.',
                ),
              TextFormField(
                initialValue: note,
                maxLength: 180,
                decoration: const InputDecoration(labelText: 'Kitchen note'),
                onChanged: (v) => note = v.trim(),
              ),
              for (final d in lines.values) ...[
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        "${d['title']}\n${money(d['price'] * d['qty'])}"
                        "${d['prepared'] == null ? '' : "\n${d['prepared']} prepared"}",
                      ),
                    ),
                    IconButton(
                      tooltip: 'Remove one',
                      onPressed: remaining(d) > 0 ? () => change(d, -1) : null,
                      icon: Icon(
                        remaining(d) == 0
                            ? Icons.lock_outline
                            : d['qty'] == 1
                            ? Icons.delete_outline
                            : Icons.remove,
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
                if (remaining(d) > 0)
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton(
                      onPressed: () => change(d, -remaining(d)),
                      child: Text("Unavailable · Remove ${remaining(d)}"),
                    ),
                  ),
              ],
              if (lines.isEmpty)
                const Text("Add a replacement or cancel this ticket."),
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
          onPressed:
              lines.length > 50 ||
                  total > 100000000 ||
                  (repeat && !lines.values.any((d) => remaining(d) > 0))
              ? null
              : () async {
                  if (lines.isEmpty) {
                    final confirmed = await showDialog<bool>(
                      context: context,
                      builder: (dialog) => AlertDialog(
                        title: Text("Cancel ticket #${widget.order['id']}?"),
                        content: const Text(
                          "All items are unavailable. Remove this order from the kitchen and close it without payment?",
                        ),
                        actions: [
                          TextButton(
                            onPressed: () => Navigator.pop(dialog, false),
                            child: const Text('Keep editing'),
                          ),
                          FilledButton(
                            onPressed: () => Navigator.pop(dialog, true),
                            child: const Text('Confirm cancellation'),
                          ),
                        ],
                      ),
                    );
                    if (confirmed != true || !context.mounted) return;
                  }
                  Navigator.pop(context, {
                    if (lines.isEmpty) 'cancelUnavailable': true,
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
                  });
                },
          child: Text(lines.isEmpty ? 'Cancel ticket' : 'Save changes'),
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
      final image = await renderBill(outlet, order);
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

class PaidBillLookup extends StatefulWidget {
  const PaidBillLookup(this.api, this.outlet, {super.key});
  final PosApi api;
  final String outlet;

  @override
  State<PaidBillLookup> createState() => _PaidBillLookupState();
}

class _PaidBillLookupState extends State<PaidBillLookup> {
  String number = '';
  bool loading = false;
  Json? bill;
  String? error;

  Future<void> findBill() async {
    final id = int.tryParse(number.trim());
    if (loading) return;
    if (id == null || id < 1) {
      setState(() => error = 'Enter a valid ticket number.');
      return;
    }
    setState(() {
      loading = true;
      error = null;
      bill = null;
    });
    try {
      final result = await widget.api.call(null, '/receipts/$id');
      if (mounted) setState(() => bill = result);
    } catch (e) {
      if (mounted) {
        setState(
          () => error = e is Rejected && e.status == 404
              ? 'No paid ticket #$id at this outlet.'
              : 'Could not load the bill. Check your connection and sign-in.',
        );
      }
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Find paid bill'),
    scrollable: true,
    content: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        TextField(
          autofocus: true,
          enabled: !loading,
          keyboardType: TextInputType.number,
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            labelText: 'Ticket number',
            errorText: error,
            errorMaxLines: 3,
          ),
          onSubmitted: (_) => findBill(),
          onChanged: (value) => setState(() {
            number = value;
            bill = null;
            error = null;
          }),
        ),
        if (bill case final b?) ...[
          const SizedBox(height: 16),
          Text(
            "#${b['id']} · ${b['seat']} · ${b['method']} · ${receiptMoney(b['total'])}",
          ),
          BillActions(widget.outlet, b),
        ],
      ],
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Close'),
      ),
      FilledButton(
        onPressed: loading ? null : findBill,
        child: Text(loading ? 'Searching…' : 'Search'),
      ),
    ],
  );
}

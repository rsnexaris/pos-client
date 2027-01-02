import 'package:material_ui/material_ui.dart';

import 'api.dart';

String money(int n) =>
    '₹${n ~/ 100}${n % 100 == 0 ? '' : '.${(n % 100).toString().padLeft(2, '0')}'}';

class DishCatalog extends StatelessWidget {
  const DishCatalog({
    super.key,
    required this.menu,
    required this.search,
    required this.category,
    required this.onCategory,
    required this.quantity,
    required this.canAdd,
    required this.onAdd,
    this.onRemove,
    this.header,
  });
  final List<Json> menu;
  final TextEditingController search;
  final String category;
  final ValueChanged<String> onCategory;
  final int Function(Json) quantity;
  final bool Function(Json) canAdd;
  final ValueChanged<Json> onAdd;
  final ValueChanged<Json>? onRemove;
  final Widget? header;

  @override
  Widget build(BuildContext context) {
    final categories = {
      'All',
      ...menu.map((d) => d['category']).whereType<String>(),
    };
    final ink = Theme.of(context).colorScheme.primary;
    final editing = onRemove != null;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14),
      child: Column(
        children: [
          if (header != null)
            Align(alignment: Alignment.centerLeft, child: header),
          TextField(
            controller: search,
            decoration: InputDecoration(
              prefixIcon: const Icon(Icons.search),
              hintText: editing
                  ? 'Search dishes or categories'
                  : 'Search dishes',
              filled: true,
              fillColor: Colors.white,
              border: const OutlineInputBorder(),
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
                      onSelected: (_) => onCategory(c),
                    ),
                  ),
              ],
            ),
          ),
          Expanded(
            child: ValueListenableBuilder<TextEditingValue>(
              valueListenable: search,
              builder: (context, value, _) {
                final query = value.text.toLowerCase().trim();
                final visible = menu
                    .where(
                      (d) =>
                          (category == 'All' || category == d['category']) &&
                          (d['title'].toString().toLowerCase().contains(
                                query,
                              ) ||
                              (editing &&
                                  (d['category'] ?? '')
                                      .toString()
                                      .toLowerCase()
                                      .contains(query))),
                    )
                    .toList();
                if (visible.isEmpty) {
                  return const Center(child: Text('No matching dishes'));
                }
                final scale = MediaQuery.textScalerOf(context);
                return GridView.builder(
                  key: ValueKey((category, query)),
                  keyboardDismissBehavior:
                      ScrollViewKeyboardDismissBehavior.onDrag,
                  gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(
                    maxCrossAxisExtent: 240,
                    mainAxisExtent:
                        (editing ? 174.0 : 150.0) +
                        (scale.scale(17) - 17).clamp(0, double.infinity) * 5,
                    crossAxisSpacing: 10,
                    mainAxisSpacing: 10,
                  ),
                  itemCount: visible.length,
                  itemBuilder: (context, i) {
                    final dish = visible[i], qty = quantity(dish);
                    final enabled = canAdd(dish);
                    final card = Material(
                      color: qty == 0 ? Colors.white : const Color(0xffd5eee2),
                      borderRadius: BorderRadius.circular(18),
                      clipBehavior: Clip.antiAlias,
                      child: InkWell(
                        onTap: enabled ? () => onAdd(dish) : null,
                        child: Padding(
                          padding: const EdgeInsets.all(12),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      dish['category'] ?? dish['station'] ?? '',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(color: ink),
                                    ),
                                  ),
                                  if (qty > 0) Text('×$qty'),
                                ],
                              ),
                              const SizedBox(height: 6),
                              Text(
                                dish['title'],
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
                                  Expanded(
                                    child: FittedBox(
                                      fit: BoxFit.scaleDown,
                                      alignment: Alignment.centerLeft,
                                      child: Text(money(dish['price'])),
                                    ),
                                  ),
                                  if (editing && qty > 0)
                                    IconButton(
                                      tooltip: "Remove ${dish['title']}",
                                      onPressed: () => onRemove!(dish),
                                      icon: Icon(
                                        Icons.remove_circle_outline,
                                        color: ink,
                                      ),
                                    ),
                                  Icon(
                                    Icons.add_circle,
                                    color: enabled ? ink : Colors.grey,
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                    );
                    return editing
                        ? Tooltip(message: "Add ${dish['title']}", child: card)
                        : card;
                  },
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class AddItemsPage extends StatefulWidget {
  const AddItemsPage({
    super.key,
    required this.order,
    required this.menu,
    required this.lines,
  });
  final Json order;
  final List<Json> menu;
  final Map<int, Json> lines;
  @override
  State<AddItemsPage> createState() => _AddItemsPageState();
}

class _AddItemsPageState extends State<AddItemsPage> {
  final search = TextEditingController();
  final selected = <int, int>{};
  String category = 'All';
  @override
  void dispose() {
    search.dispose();
    super.dispose();
  }

  int quantity(Json dish) => selected[dish['id']] ?? 0;

  bool canAdd(Json dish) {
    final existing = widget.lines[dish['id']];
    return (existing?['qty'] ?? 0) + quantity(dish) < 99 &&
        (existing == null ||
            (existing['price'] == dish['price'] &&
                existing['station'] == dish['station'] &&
                existing['title'] == dish['title']));
  }

  void change(Json dish, int delta) => setState(() {
    selected[dish['id']] = quantity(dish) + delta;
  });

  @override
  Widget build(BuildContext context) {
    final count = selected.values.fold<int>(0, (a, b) => a + b);
    final total = widget.menu.fold<int>(
      0,
      (sum, d) => sum + quantity(d) * (d['price'] as int),
    );
    return Scaffold(
      appBar: AppBar(
        leading: CloseButton(onPressed: () => Navigator.pop(context)),
        title: Text(
          "Add items · #${widget.order['id']} · ${widget.order['seat']}",
          overflow: TextOverflow.ellipsis,
        ),
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: DishCatalog(
                menu: widget.menu,
                search: search,
                category: category,
                onCategory: (value) => setState(() => category = value),
                quantity: quantity,
                canAdd: canAdd,
                onAdd: (d) => change(d, 1),
                onRemove: (d) => change(d, -1),
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(14),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      money(total),
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                  ),
                  FilledButton(
                    onPressed: count == 0
                        ? null
                        : () => Navigator.pop(context, selected),
                    child: Text('Add to ticket ($count)'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

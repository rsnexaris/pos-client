import "package:material_ui/material_ui.dart";

import 'dart:convert';

import 'package:restaurant_pos/receipt.dart';
import 'package:restaurant_pos/tax.dart';
import 'package:restaurant_pos/billing.dart';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart';
import 'package:http/testing.dart';
import 'package:restaurant_pos/api.dart';
import 'package:restaurant_pos/tables.dart';
import 'package:restaurant_pos/main.dart';
import 'package:restaurant_pos/connect.dart';

void main() {
  test('Receipt amounts use per-component rounding and Indian grouping', () {
    expect(componentTax(103000, 250), 2575);
    expect(receiptMoney(billTotal(103000, 250)), '₹1,081.50');
    expect(receiptMoney(billTotal(12345600, 0)), '₹1,23,456.00');
    expect(billTotal(1020, 250), 1072);
  });

  testWidgets('Add new dishes and repeat a served dish on one bill', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 740);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    const dosa = {
      'id': 2,
      'price': 2500,
      'title': 'Dosa',
      'station': 'Griddle',
      'category': 'Breakfast',
    };
    const coffee = {
      'id': 3,
      'price': 1500,
      'title': 'Coffee',
      'station': 'Bar',
      'category': 'Drinks',
    };
    Json? result;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                result = await showDialog<Json>(
                  context: context,
                  builder: (_) => TicketEditor(
                    {
                      'id': 7,
                      'stage': 'Served',
                      'seat': 'Table 4',
                      'version': 1,
                      'documentId': 't',
                      'lines': [
                        {
                          ...dosa,
                          'qty': 1,
                          'prepared': 1,
                          'stationReady': true,
                        },
                      ],
                    },
                    [dosa, coffee],
                  ),
                );
              },
              child: const Text('Edit'),
            ),
          ),
        ),
      ),
    );
    Future<void> tap(Finder f) async {
      await tester.ensureVisible(f);
      await tester.pumpAndSettle();
      await tester.tap(f);
      await tester.pumpAndSettle();
    }

    await tap(find.text('Edit'));
    await tap(find.text('Add items'));
    expect(tester.getSize(find.byType(Scaffold).last), const Size(360, 740));
    await tap(find.widgetWithText(ChoiceChip, 'Breakfast'));
    expect(find.byTooltip('Add Coffee'), findsNothing);
    await tap(find.byTooltip('Add Dosa'));
    await tap(find.widgetWithText(ChoiceChip, 'Drinks'));
    expect(find.byTooltip('Add Dosa'), findsNothing);
    await tap(find.byTooltip('Add Coffee'));
    await tap(find.byTooltip('Remove Coffee'));
    expect(find.text('Add to ticket (1)'), findsOneWidget);
    await tap(find.widgetWithText(ChoiceChip, 'All'));
    await tester.enterText(find.byType(TextField).last, 'coff');
    await tester.pumpAndSettle();
    expect(find.byTooltip('Add Dosa'), findsNothing);
    await tap(find.byTooltip('Add Coffee'));
    await tap(find.byTooltip('Add Coffee'));
    await tap(find.text('Add to ticket (3)'));
    expect(find.textContaining('1 prepared'), findsOneWidget);
    tester.view.physicalSize = const Size(1280, 800);
    await tester.pumpAndSettle();
    await tap(find.text('Add items'));
    expect(tester.getSize(find.byType(Scaffold).last), const Size(1280, 800));
    await tap(find.byTooltip('Add Dosa'));
    await tap(find.byType(CloseButton));
    await tap(find.text('Save changes'));
    expect(result!['stage'], 'Served');
    expect(result!['items'].map((d) => [d['id'], d['qty']]), [
      [2, 2],
      [3, 2],
    ]);
  });
  for (final prepared in [0, 1]) {
    testWidgets('Unavailable portions with $prepared prepared', (tester) async {
      tester.view.physicalSize = const Size(360, 740);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      Json? result;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () async {
                  result = await showDialog<Json>(
                    context: context,
                    builder: (_) => TicketEditor({
                      'id': 7,
                      'stage': 'Preparing',
                      'seat': 'Table 4',
                      'version': 1,
                      'documentId': 't',
                      'lines': [
                        {
                          'id': 2,
                          'qty': 3,
                          'price': 2500,
                          'title': 'Dosa',
                          'station': 'Griddle',
                          if (prepared > 0) 'prepared': prepared,
                        },
                      ],
                    }, []),
                  );
                },
                child: const Text('Edit'),
              ),
            ),
          ),
        ),
      );
      Future<void> tap(String label) async {
        await tester.tap(find.text(label));
        await tester.pumpAndSettle();
      }

      await tap('Edit');
      await tap('Unavailable · Remove ${3 - prepared}');
      if (prepared == 0) {
        await tap('Cancel ticket');
        await tap('Keep editing');
        expect(result, isNull);
        await tap('Cancel ticket');
        await tap('Confirm cancellation');
        expect(result!['cancelUnavailable'], true);
        expect(result!['items'], isEmpty);
      } else {
        expect(find.textContaining('1 prepared'), findsOneWidget);
        await tester.tap(find.byTooltip('Remove one'));
        await tester.pumpAndSettle();
        expect(find.textContaining('1 prepared'), findsOneWidget);
        await tap('Save changes');
        expect(result!['items'].single['qty'], 1);
      }
    });
  }
  testWidgets(
    'Assigned kiosk groups dishes and prepares the earliest table first',
    (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      int prepared = 0;
      await runWithClient(
        () async {
          await tester.pumpWidget(
            Connect(
              true,
              (_, _) => throw StateError('Expected kitchen display'),
            ),
          );
          await tester.enterText(
            find.byType(EditableText).at(1),
            'Kitchen screen',
          );
          await tester.enterText(find.byType(EditableText).last, 'demo-key');
          Future<void> tap(String label) async {
            await tester.tap(find.text(label));
            await tester.pumpAndSettle();
          }

          await tap('Connect');
          expect(find.text('Tickets'), findsOneWidget);
          expect(find.text('2 × Masala dosa'), findsOneWidget);
          expect(find.text('Self service'), findsNothing);
          await tap('By item');
          expect(find.text('Dosa · 3 remaining'), findsOneWidget);
          expect(find.text('Order note · No butter'), findsOneWidget);
          expect(find.text('Done 1 · Table 7 · #21'), findsNothing);
          await tap('Done 1 · Table 4 · #20');
          expect(find.text('Dosa · 2 remaining'), findsOneWidget);
          await tap('Done 1 · Table 4 · #20');
          expect(find.text('Dosa · 1 remaining'), findsOneWidget);
          await tap('Done 1 · Table 7 · #21');
          expect(find.text('All caught up'), findsOneWidget);
          expect(prepared, 3);
          await tester.pumpWidget(const SizedBox());
        },
        () => MockClient((req) async {
          if (req.url.path.endsWith('/login')) {
            return Response(
              '{"persona":"Kiosk","kitchenDisplay":true,"token":"pos_test"}',
              200,
            );
          }
          expect(req.url.path, '/api/pos/station');
          if (req.method == 'POST') {
            final first = prepared < 2;
            expect(jsonDecode(req.body), {
              'id': first ? 20 : 21,
              'stationId': 9,
              'version': 0,
              'batchId': first ? 11 : 12,
              'done': first ? prepared : 0,
            });
            prepared++;
          }
          return Response(
            jsonEncode({
              'station': 'Dosa',
              'outlet': 'Veg',
              'device': 'Kitchen screen',
              'orders': [
                for (final first in [true, false])
                  if (prepared < (first ? 2 : 3))
                    {
                      'id': first ? 20 : 21,
                      'stationId': 9,
                      'station': 'Dosa',
                      'version': 0,
                      'seat': first ? 'Table 4' : 'Table 7',
                      'note': first ? 'No butter' : '',
                      'createdAt': DateTime.now().toIso8601String(),
                      'lines': [
                        {
                          'title': 'Masala dosa',
                          'dishId': 3,
                          'rank': first ? 0 : 1,
                          'batchId': first ? 11 : 12,
                          'next': first || prepared == 2,
                          'done': first ? prepared : 0,
                          'qty': first ? 2 - prepared : 1,
                        },
                      ],
                    },
              ],
            }),
            200,
          );
        }),
      );
    },
  );
  for (final dedicated in [false, true]) {
    testWidgets('Kiosk credentials open self-service (dedicated=$dedicated)', (
      tester,
    ) async {
      var submitted = false;
      await runWithClient(
        () async {
          await tester.pumpWidget(
            Connect(dedicated, (api, kiosk) => Restaurant(api, kiosk: kiosk)),
          );
          await tester.enterText(find.byType(EditableText).at(1), 'Lobby');
          await tester.enterText(find.byType(EditableText).last, 'demo-key');
          await tester.tap(find.text('Connect'));
          await tester.pumpAndSettle();
          expect(find.text('Self service'), findsOneWidget);
          expect(find.textContaining('Tickets ('), findsNothing);
          expect(find.textContaining('Choose table'), findsNothing);
          expect(find.byTooltip('Sign out'), findsNothing);
          await tester.tap(find.text('Tea'));
          await tester.pumpAndSettle();
          await tester.tap(find.textContaining('Review order'));
          await tester.pumpAndSettle();
          await tester.tap(find.textContaining('Place order'));
          await tester.pumpAndSettle();
          expect(submitted, isTrue);
          expect(find.text('Token #7'), findsOneWidget);
          await tester.pumpWidget(const SizedBox());
        },
        () => MockClient((r) async {
          if (r.url.path == '/api/pos/login') {
            return Response('{"persona":"Kiosk","token":"pos_lobby"}', 200);
          }
          expect(r.headers['Authorization'], 'Bearer pos_lobby');
          expect(r.url.path, '/api/pos');
          if (r.method == 'POST') {
            expect(jsonDecode(r.body)['seat'], 'Takeaway');
            submitted = true;
            return Response('{"id":7,"total":1500}', 200);
          }
          return Response(
            '{"persona":"Kiosk","menu":[{"id":1,"title":"Tea","category":"Drinks","price":1500}]}',
            200,
          );
        }),
      );
    });
  }
  testWidgets(
    'Dedicated kiosk rejects cashier credentials and revokes the token',
    (tester) async {
      var revoked = false;
      await runWithClient(
        () async {
          await tester.pumpWidget(
            Connect(true, (_, _) => throw StateError('Unexpected POS')),
          );
          await tester.enterText(find.byType(EditableText).at(1), 'Counter');
          await tester.enterText(find.byType(EditableText).last, 'demo-key');
          await tester.tap(find.text('Connect'));
          await tester.pumpAndSettle();
          expect(revoked, isTrue);
          expect(find.textContaining('requires a Kiosk user'), findsOneWidget);
        },
        () => MockClient((r) async {
          if (r.url.path.endsWith('/login')) {
            return Response('{"persona":"Cashier","token":"pos_test"}', 200);
          }
          expect(r.url.path, '/api/pos/logout');
          revoked = true;
          return Response('{}', 200);
        }),
      );
    },
  );

  for (final role in ['Captain', 'Cashier']) {
    testWidgets('$role can print and share running, recent and older bills', (
      tester,
    ) async {
      final paid = {
        'id': 8,
        'stage': 'Paid',
        'seat': 'Table 1',
        'method': 'UPI',
        'total': 1500,
        'lines': [
          {'title': 'Coffee', 'price': 1500, 'qty': 1},
        ],
      };
      final client = MockClient((r) async {
        expect(r.method, 'GET');
        if (r.url.path == '/api/pos/receipts/42') {
          return Response(jsonEncode({...paid, 'id': 42}), 200);
        }
        return Response(
          jsonEncode({
            'persona': role,
            'menu': [],
            'receipts': [paid],
            'orders': [
              {...paid, 'stage': 'Served', 'id': 9},
            ],
          }),
          200,
        );
      });
      await tester.pumpWidget(
        Restaurant(PosApi('http://localhost', 'test', client)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Tickets (1)'));
      await tester.pumpAndSettle();
      expect(
        find.text('Collect payment'),
        role == 'Cashier' ? findsOneWidget : findsNothing,
      );
      expect(
        find.textContaining('Cash today'),
        role == 'Cashier' ? findsOneWidget : findsNothing,
      );
      await tester.tap(find.text('Recent paid bills'));
      await tester.pumpAndSettle();
      expect(find.text('Print bill'), findsNWidgets(2));
      expect(find.byIcon(Icons.share_outlined), findsNWidgets(2));
      await tester.tap(find.text('Find by ticket number'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '42');
      await tester.tap(find.text('Search'));
      await tester.pumpAndSettle();
      expect(find.textContaining('#42 · Table 1'), findsOneWidget);
      expect(
        find.descendant(
          of: find.byType(PaidBillLookup),
          matching: find.byIcon(Icons.share_outlined),
        ),
        findsOneWidget,
      );
      await tester.pumpWidget(const SizedBox());
    });
  }

  for (final role in ['StoreAdmin', 'BusinessOwner', 'Captain', 'Cashier']) {
    testWidgets('$role sees only permitted ticket actions', (tester) async {
      Json? edit;
      final client = MockClient((r) async {
        if (r.method == 'POST') {
          expect(r.url.path, '/api/pos/7/edit');
          edit = jsonDecode(r.body);
          return Response('{}', 200);
        }
        return Response(
          jsonEncode({
            'persona': role,
            'menu': [],
            'daily': [
              {'name': 'Main outlet', 'bills': 3, 'sales': 4000},
            ],
            'orders': [
              {
                'id': 7,
                'documentId': 'doc7',
                'version': 0,
                'stage': 'Queued',
                'editable': true,
                'total': 1500,
                'seat': 'Table 1',
                'lines': [
                  {
                    'id': 2,
                    'title': 'Coffee',
                    'price': 1500,
                    'qty': 1,
                    'station': 'Drinks',
                  },
                ],
              },
            ],
          }),
          200,
        );
      });
      await tester.pumpWidget(
        Restaurant(PosApi('http://localhost', 'test', client)),
      );
      await tester.pumpAndSettle();
      if (role == 'StoreAdmin' || role == 'BusinessOwner') {
        expect(find.text('Daily sales'), findsOneWidget);
        expect(find.text('3 paid'), findsOneWidget);
        expect(find.text('Menu'), findsNothing);
        expect(find.textContaining('Tickets ('), findsNothing);
        expect(find.text('Move table'), findsNothing);
        expect(find.text('Edit ticket'), findsNothing);
      } else {
        await tester.tap(find.text('Tickets (1)'));
        await tester.pumpAndSettle();
        expect(find.text('Move table'), findsOneWidget);
        expect(find.text('Print bill'), findsOneWidget);
        expect(find.byIcon(Icons.share_outlined), findsOneWidget);
        expect(
          find.text('Start cooking'),
          role == 'Captain' ? findsNothing : findsOneWidget,
        );
        await tester.tap(find.text('Edit ticket'));
        await tester.pumpAndSettle();
        await tester.tap(find.byTooltip('Add one'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Save changes'));
        await tester.pumpAndSettle();
        expect(edit!['items'].single['qty'], 2);
      }
      await tester.pumpWidget(const SizedBox());
    });
  }
  testWidgets('Choose an outlet table and move a ready order', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    Json? moved;
    final client = MockClient((req) async {
      if (req.method == 'POST') {
        expect(req.url.path, '/api/pos/9/table');
        moved = jsonDecode(req.body);
        return Response('{}', 200);
      }
      return Response(
        jsonEncode({
          'menu': [],
          'tables': [
            {'number': 4, 'area': 'Hall', 'seats': 4, 'row': 1, 'column': 1},
            {'number': 7, 'area': 'Patio', 'seats': 2, 'row': 1, 'column': 1},
          ],
          'orders': [
            {
              'id': 9,
              'version': 2,
              'documentId': 'ticket',
              'stage': 'Ready',
              'lines': [],
              'seat': moved?['seat'] ?? 'Table 4',
              'total': 1000,
            },
          ],
        }),
        200,
      );
    });
    await tester.pumpWidget(
      Restaurant(PosApi('http://localhost', 'test', client)),
    );
    await tester.pumpAndSettle();
    Future<void> tap(String label) async {
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
    }

    await tap('Choose table · Takeaway');
    expect(find.text('1 open'), findsOneWidget);
    await tap('Patio');
    await tap('Table 7');
    await tap('Use Table 7');
    expect(find.text('Table 7 · Patio · Change'), findsOneWidget);
    await tap('Tickets (1)');
    await tap('Move table');
    await tap('Patio');
    await tap('Table 7');
    await tap('Move to Table 7');
    expect(moved, {'seat': 'Table 7', 'version': 2, 'documentId': 'ticket'});
    expect(find.textContaining('Table 7   ·   Ready'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets(
    'Ticket editor preserves the version and recalculates quantities',
    (tester) async {
      Json? result;
      final item = {
        'id': 5,
        'title': 'Tea',
        'qty': 1,
        'price': 1500,
        'station': 'Beverages',
      };
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                result = await showDialog<Json>(
                  context: context,
                  builder: (_) => TicketEditor(
                    {
                      'version': 2,
                      'id': 27,
                      'documentId': 'abc',
                      'seat': 'Table 4',
                      'note': '',
                      'stage': 'Queued',
                      'lines': [item],
                    },
                    [item],
                  ),
                );
              },
              child: const Text('Edit'),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Edit'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Add one'));
      await tester.pumpAndSettle();
      expect(find.text('Edit #27 · ₹30'), findsOneWidget);
      await tester.tap(find.text('Save changes'));
      await tester.pumpAndSettle();
      expect(result!['version'], 2);
      expect(result!['items'].single['qty'], 2);
      expect(result!['seat'], 'Table 4');
    },
  );
  testWidgets('Digital payments require confirmation', (tester) async {
    String? paid;
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              paid = await paymentMode(context, {'id': 1, 'total': 5700});
            },
            child: const Text('Pay'),
          ),
        ),
      ),
    );
    for (final method in ['UPI', 'Card']) {
      paid = null;
      for (final label in ['Pay', method, 'Confirm $method']) {
        expect(paid, isNull);
        await tester.tap(find.text(label));
        await tester.pumpAndSettle();
      }
      expect(paid, method);
    }
  });
  testWidgets('Rendered receipt has valid PDF offsets and compressed image', (
    tester,
  ) async {
    final gray = await tester.runAsync(
      () => renderBill('Aisiri Veg', {
        'id': 42,
        'seat': 'Table 4',
        'stage': 'Paid',
        'method': 'UPI',
        'total': 9900,
        'lines': [
          {'title': 'Dosa', 'price': 9900, 'qty': 1},
        ],
      }),
    );
    expect(gray!.contains(0), isTrue);
    final pdf = latin1.decode(billPdf(gray));
    expect(pdf, startsWith('%PDF-1.4'));
    final xref = int.parse(pdf.split('startxref\n').last.split('\n').first);
    final rows = pdf.substring(xref).split('\n');
    expect(rows.first, 'xref');
    for (int i = 1; i <= 5; i++) {
      expect(
        pdf.substring(int.parse(rows[i + 2].substring(0, 10))),
        startsWith('$i 0 obj'),
      );
    }
  });

  testWidgets(
    'Captain login, partial pickup alert, acknowledgement and logout',
    (tester) async {
      var ready = false, picked = false, loggedOut = false;
      await runWithClient(
        () async {
          await tester.pumpWidget(
            Connect(false, (api, kiosk) => Restaurant(api, kiosk: kiosk)),
          );
          await tester.enterText(find.byType(EditableText).at(1), 'Ravi');
          await tester.enterText(find.byType(EditableText).last, 'passkey123');
          await tester.tap(find.text('Connect'));
          await tester.pumpAndSettle();
          expect(find.text('Captain'), findsOneWidget);
          ready = true;
          await tester.pump(const Duration(seconds: 3));
          await tester.pumpAndSettle();
          await tester.tap(find.textContaining('Dosa ready'));
          await tester.pumpAndSettle();
          expect(find.text('2 × Benne Dosa'), findsOneWidget);
          expect(find.textContaining('Cash today'), findsNothing);
          expect(find.text('Mark ready'), findsNothing);
          await tester.tap(find.text('Picked up'));
          await tester.pumpAndSettle();
          expect(picked, isTrue);
          expect(find.textContaining('Dosa ready'), findsNothing);
          await tester.tap(find.byTooltip('Sign out'));
          await tester.pumpAndSettle();
          expect(loggedOut, isTrue);
          expect(find.text('Connect'), findsOneWidget);
        },
        () => MockClient((req) async {
          if (req.url.path.endsWith('/login')) {
            expect(jsonDecode(req.body), {
              'name': 'Ravi',
              'passkey': 'passkey123',
            });
            expect(req.headers['Authorization'], isNull);
            return Response('{"token":"pos_test","persona":"Captain"}', 200);
          }
          expect(req.headers['Authorization'], 'Bearer pos_test');
          if (req.url.path.endsWith('/pickup')) {
            expect(jsonDecode(req.body), {'ticket': 42, 'stationId': 9});
            picked = true;
          }
          if (req.url.path.endsWith('/logout')) loggedOut = true;
          return Response(
            jsonEncode({
              'persona': 'Captain',
              'menu': [],
              'outletName': 'Aisir Veg',
              'orders': [
                {
                  'id': 42,
                  'seat': 'Table 7',
                  'stage': 'Preparing',
                  'total': 5000,
                  'lines': [],
                },
              ],
              'alerts': [
                if (ready && !picked)
                  {
                    'key': '42-9',
                    'ticket': 42,
                    'stationId': 9,
                    'station': 'Dosa',
                    'seat': 'Table 7',
                    'items': [
                      {'qty': 2, 'title': 'Benne Dosa'},
                    ],
                  },
              ],
            }),
            200,
          );
        }),
      );
    },
  );

  testWidgets('Main counter completes one station of a mixed ticket', (
    tester,
  ) async {
    final orders = [
      for (final station in ['Dosa', 'Bar'])
        <String, dynamic>{
          'id': 23,
          'station': station,
          'stationId': station == 'Dosa' ? 11 : 12,
          'seat': 'Table 3',
          'createdAt': DateTime.now().toIso8601String(),
          'lines': [
            {'qty': 1, 'title': station == 'Dosa' ? 'Benne Dosa' : 'Tea'},
          ],
        },
    ];
    await runWithClient(
      () async {
        await tester.pumpWidget(
          Connect(false, (_, _) => throw StateError('Unexpected POS')),
        );
        await tester.enterText(
          find.byType(EditableText).last,
          'kds_1234567890abcdef12345678',
        );
        await tester.tap(find.text('Connect'));
        await tester.pumpAndSettle();
        expect(find.text('Main counter'), findsOneWidget);
        expect(find.text('Dosa'), findsOneWidget);
        expect(find.text('Bar'), findsOneWidget);
        await tester.tap(find.text('Mark ready').first);
        await tester.pumpAndSettle();
        expect(find.text('Dosa'), findsNothing);
        expect(find.text('1 × Tea'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
      },
      () => MockClient((req) async {
        if (req.method == 'POST') {
          expect(jsonDecode(req.body), {'id': 23, 'stationId': 11});
          orders.removeAt(0);
        }
        return Response(
          jsonEncode({
            'station': 'Main counter',
            'defaultCounter': true,
            'outlet': 'Aisir Veg',
            'device': 'Kitchen',
            'orders': orders,
          }),
          200,
        );
      }),
    );
  });

  testWidgets('Station key opens only its queue and marks the ticket ready', (
    tester,
  ) async {
    var ready = false;
    await runWithClient(
      () async {
        await tester.pumpWidget(
          Connect(false, (_, _) => throw StateError('Unexpected POS')),
        );
        await tester.enterText(
          find.byType(EditableText).last,
          'kds_1234567890abcdef12345678',
        );
        await tester.tap(find.text('Connect'));
        await tester.pumpAndSettle();
        expect(find.text('2 × Filter Coffee'), findsOneWidget);
        await tester.tap(find.text('Mark ready'));
        await tester.pumpAndSettle();
        expect(ready, isTrue);
        expect(find.text('All caught up'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
      },
      () => MockClient((req) async {
        expect(req.url.path, '/api/pos/station');
        if (req.method == 'POST') {
          expect(jsonDecode(req.body), {'id': 12});
          ready = true;
        }
        return Response(
          jsonEncode({
            'station': 'Tea',
            'device': 'Tablet',
            'outlet': 'Aisir Veg',
            'orders': ready
                ? []
                : [
                    {
                      'id': 12,
                      'createdAt': DateTime.now().toIso8601String(),
                      'seat': 'Table 7',
                      'note': '',
                      'lines': [
                        {'qty': 2, 'title': 'Filter Coffee'},
                      ],
                    },
                  ],
          }),
          200,
        );
      }),
    );
  });

  for (final platform in [
    TargetPlatform.iOS,
    TargetPlatform.android,
    TargetPlatform.windows,
  ]) {
    testWidgets('Device key submits with Done on $platform', (tester) async {
      const host = 'https://billing.dataphion.com';
      var calls = 0;
      await runWithClient(
        () async {
          await tester.pumpWidget(
            Connect(false, (api, _) => const SizedBox(key: Key('connected'))),
          );
          expect(find.text(host), findsOneWidget);
          final field = find.byType(EditableText).last;
          await tester.enterText(field, 'STAFF_KEY=abcd');
          await tester.testTextInput.receiveAction(TextInputAction.done);
          await tester.pumpAndSettle();
          expect(find.textContaining('only the device key'), findsOneWidget);
          expect(calls, 0);
          await tester.enterText(field, ' abcd ');
          await tester.testTextInput.receiveAction(TextInputAction.done);
          await tester.pumpAndSettle();
          expect(find.textContaining('key rejected'), findsOneWidget);
          await tester.tap(find.text('Connect'));
          await tester.pumpAndSettle();
          expect(find.textContaining('needs a staff key'), findsOneWidget);
          await tester.tap(find.text('Connect'));
          await tester.pumpAndSettle();
          expect(find.textContaining('Cannot reach'), findsOneWidget);
          await tester.enterText(field, 'abcd');
          await tester.testTextInput.receiveAction(TextInputAction.done);
          await tester.pumpAndSettle();
          expect(find.byKey(const Key('connected')), findsOneWidget);
          expect(calls, 4);
        },
        () => MockClient((req) async {
          expect(req.url.toString(), '$host/api/pos');
          expect(req.headers['Authorization'], 'Bearer abcd');
          calls++;
          if (calls == 1) return Response('', 401);
          if (calls == 2) return Response('{"menu":[]}', 200);
          if (calls == 3) throw ClientException('offline');
          return Response('{"menu":[],"orders":[]}', 200);
        }),
      );
    }, variant: TargetPlatformVariant.only(platform));
  }
  testWidgets('Table tiles grow for larger text and three-digit numbers', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    String? choice;
    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(1.4)),
          child: child!,
        ),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                choice = await pickTable(
                  context,
                  [
                    {
                      'number': 999,
                      'seats': 12,
                      'area': 'Hall',
                      'row': 1,
                      'column': 1,
                    },
                    {
                      'number': 2,
                      'seats': 4,
                      'area': 'Hall',
                      'row': 1,
                      'column': 2,
                    },
                  ],
                  [
                    {'id': 3, 'seat': 'Table 999'},
                  ],
                  '',
                );
              },
              child: const Text('Choose'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Choose'));
    await tester.pumpAndSettle();
    expect(find.text('12 seats'), findsOneWidget);
    expect(find.text('1 open'), findsOneWidget);
    await tester.tap(find.text('Table 999'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Use Table 999'));
    await tester.pumpAndSettle();
    expect(choice, '999');
  });

  testWidgets('Phone sends the table selected before ordering', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    Json? submitted;
    final client = MockClient((req) async {
      if (req.method == 'POST') {
        submitted = jsonDecode(req.body);
        return Response('{"id":8,"total":1500}', 200);
      }
      return Response(
        jsonEncode({
          'menu': [
            {'id': 1, 'title': 'Tea', 'category': 'Hot drinks', 'price': 1500},
          ],
          'tables': [
            {'number': 12, 'seats': 4, 'area': 'Hall', 'row': 1, 'column': 1},
          ],
          'orders': [],
        }),
        200,
      );
    });
    await tester.pumpWidget(
      Restaurant(PosApi('http://localhost', 'test', client)),
    );
    await tester.pumpAndSettle();
    for (final label in [
      'Choose table · Takeaway',
      'Table 12',
      'Use Table 12',
      'Tea',
      'Review order',
      'Send to kitchen',
    ]) {
      await tester.tap(find.textContaining(label).last);
      await tester.pumpAndSettle();
    }
    expect(submitted?['seat'], 'Table 12');
    expect(find.text('Choose table · Takeaway'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
  for (final kiosk in [false, true]) {
    testWidgets(kiosk ? 'Windows takeaway' : 'phone table order', (
      tester,
    ) async {
      tester.view.physicalSize = kiosk
          ? const Size(1280, 800)
          : const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      Json? submitted;
      final client = MockClient((r) async {
        if (r.method == 'POST') {
          submitted = jsonDecode(r.body);
          return Response('{"id":7,"total":13000}', 200);
        }
        return Response(
          '{"outletName":"Aisir Veg","menu":[{"id":1,"title":"Neer Dosa","category":"Coastal","price":6500}]}',
          200,
        );
      });
      await tester.pumpWidget(
        Restaurant(PosApi('http://localhost', 'test', client), kiosk: kiosk),
      );
      await tester.pumpAndSettle();
      expect(find.text('Aisir Veg'), findsOneWidget);
      await tester.tap(find.text('Neer Dosa'));
      await tester.pumpAndSettle();
      if (!kiosk) {
        await tester.tap(find.textContaining('Review order'));
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(EditableText).first, '4');
      }
      await tester.tap(find.byTooltip('Increase'));
      await tester.pumpAndSettle();
      await tester.tap(
        find.textContaining(kiosk ? 'Place order' : 'Send to kitchen'),
      );
      await tester.pumpAndSettle();
      expect(submitted?['seat'], kiosk ? 'Takeaway' : 'Table 4');
      expect(submitted?['items'][0]['qty'], 2);
      if (kiosk) expect(find.text('Token #7'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  }
  testWidgets('Ambiguous response keeps the same order key', (tester) async {
    final posts = <String>[];
    final client = MockClient((r) async {
      if (r.method == 'POST') {
        posts.add(r.body);
        if (posts.length == 1) throw ClientException('connection lost');
        return Response('{"id":8,"total":6500}', 200);
      }
      return Response(
        '{"menu":[{"id":1,"title":"Neer Dosa","category":"Coastal","price":6500}]}',
        200,
      );
    });
    await tester.pumpWidget(
      Restaurant(PosApi('http://localhost', 'test', client)),
    );
    await tester.pumpAndSettle();
    for (final label in [
      'Neer Dosa',
      'Review order',
      'Send to kitchen',
      'Retry order',
    ]) {
      await tester.tap(find.textContaining(label));
      await tester.pumpAndSettle();
    }
    expect(posts.length, 2);
    expect(posts.first, posts.last);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('Cash requires explicit confirmation', (tester) async {
    Json? paid;
    final client = MockClient((r) async {
      if (r.method == 'POST') {
        paid = jsonDecode(r.body);
        return Response('{"stage":"Paid"}', 200);
      }
      return Response(
        jsonEncode({
          'menu': [],
          'orders': paid == null
              ? [
                  {
                    'id': 4,
                    'seat': 'Takeaway',
                    'stage': 'Served',
                    'lines': [],
                    'total': 9900,
                  },
                ]
              : [],
          'cash': paid == null ? 0 : 9900,
          'count': paid == null ? 0 : 1,
        }),
        200,
      );
    });
    await tester.pumpWidget(
      Restaurant(PosApi('http://localhost', 'test', client)),
    );
    await tester.pumpAndSettle();
    for (final label in [
      'Tickets (1)',
      'Collect payment',
      'Cancel',
      'Collect payment',
      'Confirm Cash',
    ]) {
      expect(paid, isNull);
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
    expect(paid, {'stage': 'Served', 'method': 'Cash', 'amount': 9900});
    expect(find.text('No open tickets'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}

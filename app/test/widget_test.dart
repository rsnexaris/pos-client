import "package:material_ui/material_ui.dart";

import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart';
import 'package:http/testing.dart';
import 'package:restaurant_pos/api.dart';
import 'package:restaurant_pos/main.dart';
import 'package:restaurant_pos/connect.dart';

void main() {
  testWidgets(
    'Captain login, partial pickup alert, acknowledgement and logout',
    (tester) async {
      var ready = false, picked = false, loggedOut = false;
      await runWithClient(
        () async {
          await tester.pumpWidget(Connect(false, (api) => Restaurant(api)));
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
          Connect(false, (_) => throw StateError('Unexpected POS')),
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
          Connect(false, (_) => throw StateError('Unexpected POS')),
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
            Connect(false, (api) => const SizedBox(key: Key('connected'))),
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
      'Collect cash',
      'Cancel',
      'Collect cash',
      'Confirm cash',
    ]) {
      expect(paid, isNull);
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
    expect(paid, {'stage': 'Served', 'cash': 9900});
    expect(find.text('No open tickets'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}

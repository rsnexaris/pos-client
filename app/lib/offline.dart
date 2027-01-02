import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:sqflite_common/sqlite_api.dart';

import 'api.dart';
import 'tax.dart';

String _digest(String s) => sha256.convert(utf8.encode(s)).toString();
String _id() {
  final random = Random.secure();
  return List.generate(
    16,
    (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();
}

String _day(int ms) => DateTime.fromMillisecondsSinceEpoch(
  ms,
  isUtc: true,
).add(const Duration(minutes: 330)).toIso8601String().substring(0, 10);
int _now() => DateTime.now().millisecondsSinceEpoch;
Json _decode(Object? s) => jsonDecode(s as String) as Json;
const _stages = ['Queued', 'Preparing', 'Ready', 'Served', 'Paid'];

/// Local materialized views and immutable wire messages. A write and its
/// outbox record always commit together, with no network wait in a transaction.
class OfflinePos extends PosApi {
  final Database db;
  final String scope, credential, outlet;
  bool offline = false, locked = false;
  String? warning;
  Future<void>? _running;

  OfflinePos._(PosApi remote, this.db, this.scope, this.credential, this.outlet)
    : super(remote.url, remote.key, remote.client);

  static Future<OfflinePos> open(
    PosApi remote,
    DatabaseFactory factory,
    String path,
  ) async {
    final db = await factory.openDatabase(
      path,
      options: OpenDatabaseOptions(
        version: 1,
        onConfigure: (db) async {
          await db.execute('PRAGMA foreign_keys=ON');
          await db.execute('PRAGMA synchronous=FULL');
        },
        onCreate: (db, _) async {
          await db.execute(
            'CREATE TABLE profiles(scope TEXT PRIMARY KEY, credential TEXT UNIQUE, outlet TEXT NOT NULL, snapshot TEXT NOT NULL, draft TEXT)',
          );
          await db.execute(
            'CREATE TABLE tickets(scope TEXT REFERENCES profiles(scope), ref TEXT, remote INTEGER, snapshot TEXT NOT NULL, problem TEXT, PRIMARY KEY(scope,ref), UNIQUE(scope,remote))',
          );
          await db.execute(
            'CREATE TABLE outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, ref TEXT, event TEXT NOT NULL UNIQUE, occurred INTEGER NOT NULL, body TEXT NOT NULL, FOREIGN KEY(scope,ref) REFERENCES tickets(scope,ref))',
          );
          await db.execute('CREATE INDEX queued ON outbox(scope,ref,seq)');
        },
      ),
    );
    final credential = _digest(jsonEncode([remote.url, 'staff', remote.key]));
    try {
      Json? live;
      try {
        live = await remote.call();
      } catch (e) {
        if (e is Rejected &&
            e.status < 500 &&
            e.status != 408 &&
            e.status != 429) {
          if (e.status == 401 || e.status == 403) {
            await db.update(
              'profiles',
              {'credential': null},
              where: 'credential=?',
              whereArgs: [credential],
            );
          }
          rethrow;
        }
        if (remote.key.startsWith('pos_')) rethrow;
        final profiles = await db.query(
          'profiles',
          where: 'credential=?',
          whereArgs: [credential],
        );
        if (profiles.isEmpty) rethrow;
        final p = profiles.single;
        return OfflinePos._(
          remote,
          db,
          p['scope'] as String,
          credential,
          p['outlet'] as String,
        )..offline = true;
      }
      if (live['orders'] is! List) {
        await db.update(
          'profiles',
          {'credential': null},
          where: 'credential=?',
          whereArgs: [credential],
        );
        throw StateError('Wrong role');
      }
      if (live['syncVersion'] != 1) throw StateError('Upgrade');
      final outlet = live['outlet'] as String;
      final scope = _digest(
        jsonEncode([
          remote.url,
          'staff',
          outlet,
          if (live['userId'] != null) ...[live['userId'], live['persona']],
        ]),
      );
      final api = OfflinePos._(remote, db, scope, credential, outlet);
      await db.transaction((tx) async {
        await tx.update(
          'profiles',
          {'credential': null},
          where: 'credential=? AND scope<>?',
          whereArgs: [credential, scope],
        );
        await tx.insert('profiles', {
          'scope': scope,
          'credential': credential,
          'outlet': outlet,
          'snapshot': '{}',
        }, conflictAlgorithm: ConflictAlgorithm.ignore);
        await tx.update(
          'profiles',
          {'credential': credential},
          where: 'scope=?',
          whereArgs: [scope],
        );
        // A response may have been lost. Replay before merging a server copy
        // of the same order to avoid showing two collectable tickets.
        if ((await tx.query(
          'outbox',
          where: 'scope=?',
          whereArgs: [scope],
          limit: 1,
        )).isEmpty) {
          await api._merge(tx, live!);
        }
      });
      return api;
    } catch (_) {
      await db.close();
      rethrow;
    }
  }

  Future<void> _merge(Transaction tx, Json data) async {
    if (data['orders'] is! List ||
        data['menu'] is! List ||
        data['outlet'] != outlet ||
        data['syncVersion'] != 1) {
      throw StateError('Server changed');
    }
    final summary = {...data}..remove('orders');
    // The day is sufficient for a cached cash tally. Avoid rewriting the
    // whole menu on each poll just because the server clock advanced.
    summary['cashDay'] = _day(summary.remove('serverTime') as int);
    final encoded = jsonEncode(summary);
    await tx.update(
      'profiles',
      {'snapshot': encoded},
      where: 'scope=? AND snapshot<>?',
      whereArgs: [scope, encoded],
    );
    final pending = (await tx.rawQuery(
      'SELECT DISTINCT ref FROM outbox WHERE scope=?',
      [scope],
    )).map((r) => r['ref']).toSet();
    final rows = await tx.query(
      'tickets',
      where: 'scope=?',
      whereArgs: [scope],
    );
    final refs = {for (final r in rows) r['remote']: r};
    final ids = <int>{};
    for (final o in List<Json>.from(data['orders'])) {
      final id = o['id'] as int;
      ids.add(id);
      final existing = refs[id];
      final ref = existing?['ref'] ?? 'S$id';
      if (pending.contains(ref) || existing?['snapshot'] == jsonEncode(o)) {
        continue;
      }
      await tx.insert('tickets', {
        'scope': scope,
        'ref': ref,
        'remote': id,
        'snapshot': jsonEncode(o),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
    }
    for (final r in rows) {
      if (!pending.contains(r['ref']) && !ids.contains(r['remote'])) {
        await tx.delete(
          'tickets',
          where: 'scope=? AND ref=?',
          whereArgs: [scope, r['ref']],
        );
      }
    }
  }

  Future<void> draft(Json value) => db.transaction((tx) async {
    await tx.update(
      'profiles',
      {'draft': jsonEncode(value)},
      where: 'scope=?',
      whereArgs: [scope],
    );
  });

  Future<Json> _view(Transaction tx) async {
    final p = (await tx.query(
      'profiles',
      where: 'scope=?',
      whereArgs: [scope],
    )).single;
    final data = _decode(p['snapshot']);
    final local = await tx.rawQuery(
      '''SELECT t.*, count(o.seq) AS pending, max(o.occurred) AS last_event
      FROM tickets t LEFT JOIN outbox o ON t.scope=o.scope AND t.ref=o.ref
      WHERE t.scope=? GROUP BY t.ref ORDER BY t.rowid''',
      [scope],
    );
    final orders = <Json>[], issues = <Json>[], pendingPaid = <Json>[];
    int pending = 0, unconfirmedCash = 0;
    final today = _day(_now());
    if (data['cashDay'] != today) {
      data['cash'] = 0;
      data['count'] = 0;
    }
    for (final r in local) {
      final o = _decode(r['snapshot']);
      final n = r['pending'] as int;
      pending += n;
      o['ref'] = r['ref'];
      o['pending'] = n;
      o['problem'] = r['problem'];
      if (r['problem'] != null) issues.add(o);
      if (o['stage'] == 'Paid') {
        if (n > 0 && r['problem'] == null) pendingPaid.add(o);
        if (n > 0 &&
            (o['method'] ?? 'Cash') == 'Cash' &&
            _day(r['last_event'] as int) == today) {
          unconfirmedCash += o['total'] as int;
        }
      } else {
        orders.add(o);
      }
    }
    return {
      ...data,
      'orders': orders,
      'issues': issues,
      'pendingPaid': pendingPaid,
      'pending': pending,
      'localCash': unconfirmedCash,
      'draft': p['draft'] == null ? null : _decode(p['draft']),
    };
  }

  @override
  Future<Json> call([Json? body, String suffix = '']) async {
    if (locked) throw Rejected(401);
    if (body == null && suffix.startsWith('/receipts/')) {
      return super.call(null, suffix);
    }
    if (body == null) return db.transaction(_view);
    // Edits require a live revision check against the kitchen board.
    if (suffix.endsWith('/edit') || suffix.endsWith('/table')) {
      await _running;
      if (locked || offline) throw Rejected(409);
      final result = await super.call(body, suffix);
      await sync();
      return result;
    }
    return db.transaction((tx) async {
      final at = _now();
      final create = suffix.isEmpty;
      final ref = create ? body['key'] as String : suffix.substring(1);
      final key = create ? ref : _id();
      late Json order;
      final payload = {...body};
      if (create) {
        final p = (await tx.query(
          'profiles',
          columns: ['snapshot'],
          where: 'scope=?',
          whereArgs: [scope],
        )).single;
        final menu = {
          for (final d in List<Json>.from(_decode(p['snapshot'])['menu']))
            d['id']: d,
        };
        final items = List<Json>.from(body['items']);
        if (items.isEmpty ||
            items.length > 50 ||
            items.any(
              (i) => i['qty'] is! int || i['qty'] < 1 || i['qty'] > 99,
            )) {
          throw Rejected(400);
        }
        final lines = items.map((item) {
          final d = menu[item['id']];
          if (d == null || d['price'] != item['price']) throw Rejected(409);
          return {...d, 'qty': item['qty']};
        }).toList();
        payload['items'] = [
          for (final l in lines)
            {
              'id': l['id'],
              'qty': l['qty'],
              'price': l['price'],
              'title': l['title'],
              'station': l['station'],
            },
        ];
        final subtotal = lines.fold<int>(
          0,
          (s, l) => s + (l['price'] * l['qty']) as int,
        );
        final gstBps = _decode(p['snapshot'])['gstBps'] as int? ?? 0;
        final total = billTotal(subtotal, gstBps);
        if (total > 100000000) throw Rejected(400);
        order = {
          'id': 'L-${ref.substring(0, 8)}',
          'stage': 'Queued',
          'subtotal': subtotal,
          'gstBps': gstBps,
          'cgst': componentTax(subtotal, gstBps),
          'sgst': componentTax(subtotal, gstBps),
          'total': total,
          'seat': body['seat'],
          'note': body['note'],
          'lines': lines,
          'createdAt': DateTime.fromMillisecondsSinceEpoch(
            at,
            isUtc: true,
          ).toIso8601String(),
        };
        await tx.insert('tickets', {
          'scope': scope,
          'ref': ref,
          'snapshot': jsonEncode(order),
        });
        await tx.update(
          'profiles',
          {'draft': null},
          where: 'scope=?',
          whereArgs: [scope],
        );
      } else {
        final rows = await tx.query(
          'tickets',
          where: 'scope=? AND ref=?',
          whereArgs: [scope, ref],
        );
        if (rows.isEmpty || rows.single['problem'] != null) throw Rejected(409);
        order = _decode(rows.single['snapshot']);
        final index = _stages.indexOf(body['stage']);
        if (index < 0 ||
            index >= 4 ||
            order['stage'] != body['stage'] ||
            (order['version'] ?? 0) != (body['version'] ?? 0) ||
            (index == 3 &&
                (order['total'] != (body['amount'] ?? body['cash']) ||
                    !const [
                      'Cash',
                      'UPI',
                      'Card',
                    ].contains(body['method'] ?? 'Cash')))) {
          throw Rejected(409);
        }
        if (order['documentId'] != null) {
          payload['documentId'] = order['documentId'];
        }
        if (index == 3) {
          order['method'] = body['method'] ?? 'Cash';
          order['paidAt'] = DateTime.fromMillisecondsSinceEpoch(
            at,
            isUtc: true,
          ).toIso8601String();
        }
        order['stage'] = _stages[index + 1];
        await tx.update(
          'tickets',
          {'snapshot': jsonEncode(order)},
          where: 'scope=? AND ref=?',
          whereArgs: [scope, ref],
        );
      }
      await tx.insert('outbox', {
        'scope': scope,
        'ref': ref,
        'event': key,
        'occurred': at,
        'body': jsonEncode(payload),
      });
      return order;
    });
  }

  Future<void> retry(String ref) async {
    await db.update(
      'tickets',
      {'problem': null},
      where: 'scope=? AND ref=?',
      whereArgs: [scope, ref],
    );
  }

  Future<void> sync() =>
      _running ??= _sync().whenComplete(() => _running = null);

  Future<void> _sync() async {
    if (locked) return;
    try {
      final queue = await db.rawQuery(
        '''SELECT o.ref,min(o.seq) AS first_event FROM outbox o JOIN tickets t
        ON o.ref=t.ref AND o.scope=t.scope WHERE o.scope=? AND t.problem IS NULL GROUP BY o.ref ORDER BY first_event''',
        [scope],
      );
      for (final group in queue) {
        final ref = group['ref'] as String;
        final args = [scope, ref];
        final rows = await db.rawQuery('''SELECT o.*,t.remote FROM outbox o JOIN tickets t ON o.ref=t.ref AND o.scope=t.scope
          WHERE o.scope=? AND o.ref=? ORDER BY o.seq''', args);
        if (rows.isEmpty) continue;
        final events = [
          for (final r in rows)
            {
              'key': r['event'],
              'at': r['occurred'],
              'body': _decode(r['body']),
            },
        ];
        Json answer;
        try {
          answer = await super.call({
            'outlet': outlet,
            'ticketId': rows.first['remote'],
            'events': events,
          }, '/sync');
        } on Rejected catch (e) {
          if (![400, 409, 422].contains(e.status)) rethrow;
          await db.update(
            'tickets',
            {
              'problem': e.status == 409
                  ? 'Menu, ticket or payment changed. Check with the counter.'
                  : 'Review order details and device time.',
            },
            where: 'scope=? AND ref=?',
            whereArgs: args,
          );
          continue;
        }
        if (answer['id'] is! int ||
            answer['documentId'] is! String ||
            jsonEncode(answer['ack']) !=
                jsonEncode(events.map((e) => e['key']).toList())) {
          throw const FormatException();
        }
        await db.transaction((tx) async {
          final row = (await tx.query(
            'tickets',
            where: 'scope=? AND ref=?',
            whereArgs: args,
          )).single;
          final order = _decode(row['snapshot']);
          if (answer['total'] != order['total'] ||
              (row['remote'] != null && row['remote'] != answer['id'])) {
            throw const FormatException();
          }
          // The acknowledgement may arrive just before a second outage.
          // Keep today's confirmed amount usable even if the GET fails.
          if ((events.last['body'] as Json)['stage'] == 'Served' &&
              answer['stage'] == 'Paid' &&
              _day(rows.last['occurred'] as int) == _day(_now())) {
            final profile = (await tx.query(
              'profiles',
              where: 'scope=?',
              whereArgs: [scope],
            )).single;
            final summary = _decode(profile['snapshot']);
            final today = _day(_now());
            final current = summary['cashDay'] == today;
            summary['cash'] =
                (current ? summary['cash'] : 0) +
                (((events.last['body'] as Json)['method'] ?? 'Cash') == 'Cash'
                    ? answer['total']
                    : 0);
            summary['count'] = (current ? summary['count'] : 0) + 1;
            summary['cashDay'] = today;
            await tx.update(
              'profiles',
              {'snapshot': jsonEncode(summary)},
              where: 'scope=?',
              whereArgs: [scope],
            );
          }
          if (order['stage'] != 'Paid' &&
              _stages.indexOf(answer['stage']) >
                  _stages.indexOf(order['stage'])) {
            order['stage'] = answer['stage'];
          }
          order['id'] = answer['id'];
          order['documentId'] = answer['documentId'];
          await tx.update(
            'tickets',
            {'remote': answer['id'], 'snapshot': jsonEncode(order)},
            where: 'scope=? AND ref=?',
            whereArgs: args,
          );
          // A newer action may have committed while the HTTP request ran.
          await tx.delete(
            'outbox',
            where: 'scope=? AND ref=? AND seq<=?',
            whereArgs: [...args, rows.last['seq']],
          );
        });
      }
      final data = await super.call();
      if (data['outlet'] != outlet || data['orders'] is! List) {
        throw Rejected(403);
      }
      await db.transaction((tx) => _merge(tx, data));
      offline = false;
      warning = null;
    } on Rejected catch (e) {
      if (e.status == 401 || e.status == 403) {
        locked = true;
        await db.update(
          'profiles',
          {'credential': null},
          where: 'credential=?',
          whereArgs: [credential],
        );
        warning =
            'Access changed. Reopen and sign in online. Pending data is saved.';
      } else {
        offline = true;
        warning = e.status == 404 ? 'Restart Strapi to enable sync.' : null;
      }
    } on DatabaseException {
      warning = 'Local storage error. Check device space and retry.';
    } catch (_) {
      offline = true;
    }
  }
}

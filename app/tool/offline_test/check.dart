import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

// The standalone SQLite harness uses the app sources without a Flutter engine.
// ignore: avoid_relative_lib_imports
import '../../lib/api.dart';
// ignore: avoid_relative_lib_imports
import '../../lib/offline.dart';

void check(bool value, String message) {
  if (!value) throw StateError(message);
}

Future<void> main() async {
  final dir = Directory.systemTemp.createTempSync('mobile-store-');
  final process = await Process.start('node', [
    'test/mobile-bridge.js',
  ], workingDirectory: '../../../backend');
  final replies = StreamIterator(
    process.stdout
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .where((l) => l.startsWith('REPLY ')),
  );
  process.stderr.transform(utf8.decoder).listen(stderr.write);
  Future<Json> send(Json data) async {
    process.stdin.writeln(jsonEncode(data));
    if (!await replies.moveNext().timeout(const Duration(seconds: 25))) {
      throw StateError("Backend stopped");
    }
    return jsonDecode(replies.current.substring(6)) as Json;
  }

  bool online = true, drop = false, deny = false, failRead = false;
  Completer<void>? paused, release;
  final client = MockClient((r) async {
    if (!online) throw http.ClientException('offline');
    if (failRead && r.method == 'GET') {
      throw http.ClientException('second outage');
    }
    if (deny) return http.Response('', 401);
    final result = await send({
      'method': r.method,
      'url': r.url.path,
      'key': r.headers['Authorization'],
      'body': r.body,
    });
    if (r.method == 'POST' && paused != null) {
      paused!.complete();
      await release!.future;
      paused = null;
    }
    if (drop && r.method == 'POST') {
      drop = false;
      throw http.ClientException('lost response');
    }
    return http.Response.bytes(utf8.encode(result['body']), result['status']);
  });
  Future<OfflinePos> login([String key = 'staff']) => OfflinePos.open(
    PosApi('http://localhost:1337', key, client),
    databaseFactoryFfiNoIsolate,
    '${dir.path}/phone.db',
  );
  Future<void> mustFail(String key) async {
    try {
      final api = await login(key);
      await api.db.close();
    } on http.ClientException {
      return;
    } on Rejected {
      return;
    }
    throw StateError('Unexpected local login');
  }

  try {
    online = false;
    await mustFail('staff');
    online = true;
    var pos = await login();
    final d = (await pos.call())['menu'].first;
    final price = d['price'] as int;
    Json order(String key) => {
      'key': key,
      'seat': 'Table 4',
      'note': 'Less spice',
      'items': [
        {'id': d['id'], 'qty': 2, 'price': price},
      ],
    };
    await pos.draft({
      'items': [
        {...d, 'qty': 2},
      ],
      'table': '4',
      'note': 'Less spice',
    });
    await pos.db.close();
    online = false;
    await mustFail('wrong');
    pos = await login();
    check(
      pos.offline && (await pos.call())['draft']['note'] == 'Less spice',
      'offline draft',
    );
    final a = 'a' * 32, b = 'b' * 32, c = 'c' * 32;
    await pos.call(order(a));
    for (final stage in ['Queued', 'Preparing', 'Ready', 'Served']) {
      await pos.call({
        'stage': stage,
        if (stage == 'Served') 'cash': price * 2,
      }, '/$a');
    }
    await pos.call(order(b));
    await pos.sync();
    await pos.db.close();
    pos = await login();
    final cached = await pos.call();
    check(
      cached['pending'] == 6 &&
          cached['pendingPaid'].length == 1 &&
          cached['draft'] == null &&
          cached['localCash'] == price * 2 &&
          cached['orders'].length == 1,
      'reopen queued cash',
    );
    await pos.db.close();
    online = true;
    final veg = await login('veg');
    check(
      (await veg.call())['pending'] == 0 &&
          (await veg.call())['outlet'] == 'aisirveg',
      'outlet isolation',
    );
    await veg.db.close();
    pos = await login();
    drop = true;
    await pos.sync();
    check(
      pos.offline && (await pos.call())['pending'] == 6,
      'lost reply retains queue',
    );
    await pos.db.close();
    pos = await login();
    failRead = true;
    await Future.wait([pos.sync(), pos.sync()]);
    final partial = await pos.call();
    check(
      pos.offline && partial['cash'] == price * 2 && partial['pending'] == 0,
      'payment acknowledged but refresh lost',
    );
    failRead = false;
    await pos.sync();
    final synced = await pos.call();
    check(
      synced['pending'] == 0 &&
          synced['cash'] == price * 2 &&
          synced['orders'].single['id'] is int,
      'replay',
    );
    check((await send({'check': true}))['payments'] == 1, 'cash exactly once');
    await pos.call({'stage': 'Queued'}, '/$b');
    await pos.sync();
    check(
      (await pos.call())['orders'].single['stage'] == 'Preparing',
      'server reference',
    );
    await pos.call(order(c));
    paused = Completer();
    release = Completer();
    final saving = pos.sync();
    await paused!.future.timeout(const Duration(seconds: 8));
    await pos.call({'stage': 'Queued'}, '/$c');
    release.complete();
    await saving;
    check((await pos.call())['pending'] == 1, 'concurrent update retained');
    await pos.sync();
    check((await pos.call())['pending'] == 0, 'concurrent update applied');
    final stale = 'd' * 32;
    await pos.call(order(stale));
    await send({'change': d['id'], 'price': price + 100});
    await pos.call({'stage': 'Preparing'}, '/$b');
    await pos.sync();
    final conflicts = await pos.call();
    check(
      conflicts['issues'].length == 1 && conflicts['pending'] == 1,
      'conflict isolation',
    );
    await send({'change': d['id'], 'price': price});
    await pos.retry(stale);
    await pos.sync();
    check((await pos.call())['pending'] == 0, 'retry');
    final fromBoard = (await pos.call())['orders'].firstWhere(
      (o) => o['ref'] == stale,
    );
    await pos.call({'stage': 'Queued'}, '/$stale');
    final action = await send({
      'method': 'POST',
      'url': '/api/pos/${fromBoard['id']}',
      'key': 'Bearer staff',
      'body': jsonEncode({'stage': 'Queued'}),
    });
    check(action['status'] == 200, 'another counter advances');
    await pos.sync();
    check((await pos.call())['pending'] == 0, 'no kitchen regression');
    final counts = await send({'check': true});
    check(counts['tickets'] == 4 && counts['payments'] == 1, 'exact counts');
    deny = true;
    await pos.sync();
    check(pos.locked, 'revocation');
    await pos.db.close();
    online = false;
    await mustFail('staff');
    online = true;
    deny = false;
    Future<String> token(String name) async {
      final session = await PosApi(
        'http://localhost:1337',
        '',
        client,
      ).call({'name': name, 'passkey': 'cashier-test'}, '/login');
      return session['token'] as String;
    }

    final first = await token('Cashier A');
    final named = await login(first);
    await named.draft({'note': 'Cashier A draft'});
    await named.signOut();
    await named.db.close();
    await mustFail(first);
    final other = await login(await token('Cashier B'));
    check((await other.call())['draft'] == null, 'Same-outlet user isolation');
    await other.db.close();
    final returning = await login(await token('Cashier A'));
    check(
      (await returning.call())['draft']['note'] == 'Cashier A draft',
      'Recover own draft across sessions',
    );
    await returning.db.close();
    stdout.writeln(
      'PASS: offline restart, draft, cash, retry, outlet isolation, in-flight edits, conflicts, revocation, named logout and user isolation.',
    );
  } finally {
    client.close();
    await process.stdin.close();
    await process.exitCode;
    await replies.cancel();
    dir.deleteSync(recursive: true);
  }
}

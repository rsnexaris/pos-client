import 'dart:async';
import 'dart:io';

import 'package:sqflite/sqflite.dart'
    show databaseFactory, getDatabasesPath, DatabaseException;

import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'offline.dart';
import 'station.dart';

class Connect extends StatefulWidget {
  final bool kiosk;
  final Widget Function(PosApi, bool kiosk) connected;
  const Connect(this.kiosk, this.connected, {super.key});
  @override
  State<Connect> createState() => _ConnectState();
}

class _ConnectState extends State<Connect> {
  final nameInput = TextEditingController();
  final keyInput = TextEditingController();
  static const defaultServer = String.fromEnvironment(
    'POS_URL',
    defaultValue: 'https://billing.dataphion.com',
  );

  final url = TextEditingController(text: defaultServer);
  bool waiting = false;
  String? error;
  PosApi? api;
  Json? station;
  bool selfService = false;
  @override
  void dispose() {
    nameInput.dispose();
    keyInput.dispose();
    url.dispose();
    super.dispose();
  }

  Future<void> connect() async {
    if (waiting || api != null) return;
    final name = nameInput.text.trim();
    final key = name.isEmpty ? keyInput.text.trim() : keyInput.text;
    if (name.isNotEmpty && key.isEmpty) {
      setState(() => error = 'Enter your passkey.');
      return;
    }
    if (name.isEmpty &&
        (key.isEmpty ||
            key.startsWith('pos_') ||
            key.contains(RegExp(r'\s')) ||
            RegExp(r'^(AISIR_)?(STAFF|KIOSK)_KEY(=|$)').hasMatch(key))) {
      setState(
        () => error =
            'Enter only the device key value, or enter your name and passkey.',
      );
      return;
    }
    final uri = Uri.tryParse(url.text.trim());
    if (uri == null ||
        uri.host.isEmpty ||
        uri.port < 1 ||
        uri.port > 65535 ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment ||
        !['', '/'].contains(uri.path) ||
        !(uri.scheme == 'https' ||
            uri.scheme == 'http' &&
                ['localhost', '127.0.0.1', '10.0.2.2'].contains(uri.host))) {
      setState(
        () => error = 'Use an HTTPS origin or local development address.',
      );
      return;
    }
    setState(() {
      waiting = true;
      error = null;
    });
    PosApi candidate = PosApi(
      uri.origin,
      name.isEmpty ? key : '',
      http.Client(),
    );
    try {
      String? persona;
      if (name.isNotEmpty) {
        final auth = await candidate.call({
          'name': name,
          'passkey': key,
        }, '/login');
        persona = auth['kitchenDisplay'] == true
            ? 'Kitchen'
            : auth['persona'] as String;
        candidate = PosApi(
          uri.origin,
          auth['token'] as String,
          candidate.client,
        );
        if (widget.kiosk && persona != 'Kiosk' && persona != 'Kitchen') {
          await candidate.signOut();
          throw StateError('Wrong role');
        }
      }
      if (persona == 'Kitchen' || (name.isEmpty && key.startsWith('kds_'))) {
        final board = await candidate.call(null, '/station');
        if (!mounted) {
          candidate.client.close();
          return;
        }
        if (board['station'] is! String || board['orders'] is! List) {
          throw const FormatException();
        }
        candidate.disconnect = disconnect;
        keyInput.clear();
        setState(() {
          api = candidate;
          station = board;
        });
        return;
      }
      if (!widget.kiosk &&
          (persona == null || persona == 'Cashier') &&
          (Platform.isAndroid || Platform.isIOS)) {
        final path = await getDatabasesPath();
        candidate = await OfflinePos.open(
          candidate,
          databaseFactory,
          '$path/restaurant-pos.db',
        );
      }
      final data = await candidate.call();
      if (!mounted) {
        candidate.client.close();
        if (candidate is OfflinePos) {
          await candidate.db.close();
        }
        return;
      }
      if (data['menu'] is! List) throw const FormatException();
      // A dedicated kiosk stays locked. A named Kiosk login on the
      // regular build must also use the restricted self-service screen.
      final kiosk = widget.kiosk || persona == 'Kiosk';
      if (data.containsKey('orders') == kiosk) {
        await candidate.signOut();
        throw StateError('Wrong role');
      }
      keyInput.clear();
      candidate.disconnect = disconnect;
      setState(() {
        selfService = kiosk;
        api = candidate;
      });
    } catch (e) {
      candidate.client.close();
      if (candidate is OfflinePos) {
        await candidate.db.close();
      }
      if (mounted) {
        setState(() {
          waiting = false;
          error = switch (e) {
            Rejected(status: 401) =>
              name.isEmpty
                  ? 'Device key rejected. Check with your manager.'
                  : 'Name or passkey rejected. Check with your manager.',
            Rejected(status: 429) => 'Too many attempts. Wait one minute.',
            Rejected(:final status) =>
              'Server returned HTTP $status. Check the Strapi address.',
            StateError(message: 'Upgrade') =>
              'Restart the updated Strapi server to enable offline sync.',
            DatabaseException() =>
              'Cannot open local data. Check device storage.',
            StateError(message: 'Wrong role') =>
              widget.kiosk
                  ? 'This kiosk requires a Kiosk user, Kitchen user or assigned device key.'
                  : 'This staff terminal needs a staff key.',
            FormatException() =>
              'Unexpected response. Check the Strapi address.',
            TimeoutException() || http.ClientException() =>
              'Cannot reach ${uri.origin}. Check that Strapi is running and the address matches this device.',
            _ => 'Connection failed. Check the server and try again.',
          };
        });
      }
    }
  }

  void disconnect(String? message) {
    if (!mounted) return;
    setState(() {
      api = null;
      station = null;
      selfService = false;
      waiting = false;
      error = message;
    });
  }

  @override
  Widget build(BuildContext context) {
    if (station != null) {
      return StationScreen(api!, station!, disconnect);
    }
    if (api != null) return widget.connected(api!, selfService);
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: const Color(0xff103d37)),
      home: Scaffold(
        body: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    'Restaurant POS',
                    style: TextStyle(fontWeight: FontWeight.w900, fontSize: 30),
                  ),
                  Text(
                    widget.kiosk
                        ? 'Connect self-service kiosk'
                        : 'Connect restaurant terminal',
                  ),
                  const SizedBox(height: 24),
                  TextField(
                    controller: url,
                    textInputAction: TextInputAction.next,
                    enabled: !waiting,
                    decoration: const InputDecoration(
                      labelText: 'Strapi server',
                    ),
                  ),
                  TextField(
                    controller: nameInput,
                    autocorrect: false,
                    enabled: !waiting,
                    textInputAction: TextInputAction.next,
                    decoration: const InputDecoration(
                      labelText: 'Name',
                      hintText: 'Leave blank for a device key',
                    ),
                  ),
                  TextField(
                    controller: keyInput,
                    textInputAction: TextInputAction.done,
                    onSubmitted: (_) => connect(),
                    enabled: !waiting,
                    obscureText: true,
                    enableSuggestions: false,
                    autocorrect: false,
                    decoration: const InputDecoration(
                      labelText: 'Passkey or device key',
                    ),
                  ),
                  if (!widget.kiosk)
                    const Text(
                      'Use your POS user name and passkey. For a shared device key, leave Name empty.',
                    ),
                  if (error != null) Text(error!),
                  const SizedBox(height: 24),
                  FilledButton(
                    onPressed: waiting ? null : connect,
                    child: Text(waiting ? 'Connecting…' : 'Connect'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

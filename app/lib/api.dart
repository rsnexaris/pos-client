import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

typedef Json = Map<String, dynamic>;

class PosApi {
  final String url;
  final String key;
  final http.Client client;
  void Function(String?)? disconnect;

  Future<void> signOut() async {
    if (key.startsWith('pos_')) {
      try {
        await _request({}, '/logout');
      } catch (_) {
        // The local session must still end when the server is unreachable.
      }
    }
    disconnect?.call(null);
  }

  PosApi(this.url, this.key, this.client);

  Future<Json> call([Json? body, String suffix = '']) => _request(body, suffix);

  Future<Json> _request(Json? body, String suffix) async {
    final uri = Uri.parse('$url/api/pos$suffix');
    final headers = {
      if (key.isNotEmpty) 'Authorization': 'Bearer $key',
      'Content-Type': 'application/json',
    };
    final response =
        await (body == null
                ? client.get(uri, headers: headers)
                : client.post(uri, headers: headers, body: jsonEncode(body)))
            .timeout(const Duration(seconds: 8));
    if (response.statusCode != 200) throw Rejected(response.statusCode);
    return jsonDecode(utf8.decode(response.bodyBytes)) as Json;
  }
}

class Rejected implements Exception {
  final int status;
  Rejected(this.status);
}

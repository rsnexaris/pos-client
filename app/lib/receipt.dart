import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'tax.dart';

// Rasterize once with Flutter's font fallback so the rupee sign and local
// scripts look the same in the PDF and on printer drivers without those fonts.
const billWidth = 576;
Future<Uint8List> renderBill(String outlet, Json order) async {
  final recorder = ui.PictureRecorder();
  final canvas = Canvas(recorder)
    ..drawColor(const Color(0xffffffff), BlendMode.src);
  double y = 18;
  void row(
    String text, {
    String? amount,
    bool bold = false,
    double size = 25,
    bool center = false,
  }) {
    TextPainter layout(String value, double width, TextAlign align) =>
        TextPainter(
          text: TextSpan(
            text: value,
            style: TextStyle(
              color: const Color(0xff000000),
              fontSize: size,
              fontWeight: bold ? FontWeight.bold : FontWeight.normal,
            ),
          ),
          textDirection: TextDirection.ltr,
          textAlign: align,
        )..layout(minWidth: width, maxWidth: width);
    final left = layout(
      text,
      amount == null ? 540 : 322,
      center ? TextAlign.center : TextAlign.left,
    );
    final right = amount == null ? null : layout(amount, 210, TextAlign.right);
    left.paint(canvas, Offset(18, y));
    right?.paint(canvas, Offset(348, y));
    y +=
        (right != null && right.height > left.height
            ? right.height
            : left.height) +
        7;
    left.dispose();
    right?.dispose();
  }

  void rule() {
    y += 6;
    final pen = Paint()..strokeWidth = 2;
    for (double x = 18; x < 558; x += 15) {
      canvas.drawLine(Offset(x, y), Offset(x + 9, y), pen);
    }
    y += 12;
  }

  final paid = order['stage'] == 'Paid';
  row(outlet, bold: true, size: 36, center: true);
  if (outlet == 'Coastal 24') {
    row('a unit of Smera Elite Eateries PVT LTD', center: true, size: 22);
    row('GSTIN: 29ABNCS7194Q1ZZ', center: true, size: 23);
  }
  rule();
  final time = DateTime.tryParse(order['paidAt'] ?? order['createdAt'] ?? '')
      ?.toUtc()
      .add(const Duration(minutes: 330));
  if (time != null) {
    row('Date', amount: time.toString().substring(0, 10));
    row('Time (IST)', amount: time.toString().substring(11, 19));
  }
  row(
    paid && order['payment'] != null ? 'Receipt No' : 'Ticket No',
    amount: "#${order['payment'] ?? order['id']}",
  );
  if (paid && order['payment'] != null) {
    row('Ticket No', amount: "#${order['id']}");
  }
  row('Order', amount: order['seat']);
  row('Payment', amount: paid ? (order['method'] ?? 'Paid') : 'Unpaid');
  if ((order['pending'] ?? 0) > 0) row('Pending sync', center: true);
  rule();
  for (final l in order['lines']) {
    row(
      "${l['qty']} × ${l['title']}",
      amount: receiptMoney(l['qty'] * l['price']),
    );
  }
  rule();
  row('SUBTOTAL', amount: receiptMoney(order['subtotal'] ?? order['total']));
  if ((order['gstBps'] ?? 0) > 0) {
    final rate = order['gstBps'] / 100;
    row('CGST ($rate%)', amount: receiptMoney(order['cgst']));
    row('SGST ($rate%)', amount: receiptMoney(order['sgst']));
  }
  row(
    paid ? 'TOTAL' : 'TOTAL DUE',
    amount: receiptMoney(order['total']),
    bold: true,
    size: 30,
  );
  rule();
  row('PLEASE VISIT US AGAIN. THANK YOU', center: true, size: 21);
  final picture = recorder.endRecording();
  final height = y.ceil() + 18;
  final image = await picture.toImage(billWidth, height);
  picture.dispose();
  final bytes = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
  image.dispose();
  final pixels = bytes!.buffer.asUint8List();
  final gray = Uint8List(height * billWidth);
  for (int i = 0; i < gray.length; i++) {
    gray[i] = pixels[i * 4];
  }
  return gray;
}

// A single roll-width page, with byte offsets measured after compression.
Uint8List billPdf(Uint8List gray) {
  final height = gray.length ~/ billWidth;
  final compressed = zlib.encode(gray);
  final doc = BytesBuilder();
  final offsets = <int>[];
  void write(String s) => doc.add(ascii.encode(s));
  void object(String content) {
    offsets.add(doc.length);
    write('${offsets.length} 0 obj\n$content\nendobj\n');
  }

  write('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  final h = height * 0.375;
  object(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 216 $h] /Resources << /XObject << /Bill 5 0 R >> >> /Contents 4 0 R >>',
  );
  final draw = 'q 216 0 0 $h 0 0 cm /Bill Do Q\n';
  object('<< /Length ${draw.length} >>\nstream\n${draw}endstream');
  offsets.add(doc.length);
  write(
    '5 0 obj\n<< /Type /XObject /Subtype /Image /Width $billWidth /Height $height /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n',
  );
  doc.add(compressed);
  write('\nendstream\nendobj\n');
  final xref = doc.length;
  write('xref\n0 6\n0000000000 65535 f \n');
  for (final offset in offsets) {
    write("${offset.toString().padLeft(10, '0')} 00000 n \n");
  }
  write('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n');
  return doc.takeBytes();
}

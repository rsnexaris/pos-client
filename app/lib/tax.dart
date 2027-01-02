// Round each component separately on the full subtotal in paise.
int componentTax(int subtotal, int bps) => (subtotal * bps + 5000) ~/ 10000;
int billTotal(int subtotal, int bps) =>
    subtotal + 2 * componentTax(subtotal, bps);

String receiptMoney(int paise) {
  final digits = (paise ~/ 100).toString();
  final grouped = StringBuffer('₹');
  for (var i = 0; i < digits.length; i++) {
    final left = digits.length - i;
    if (i > 0 && left >= 3 && left.isOdd) grouped.write(',');
    grouped.write(digits[i]);
  }
  return "$grouped.${(paise % 100).toString().padLeft(2, '0')}";
}

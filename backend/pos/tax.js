"use strict";

// Rates are per component in basis points. Round each on the entire bill in paise.
const rateFor = (code) => (code === "coastal24" ? 250 : 0);
function breakdown(subtotal, gstBps = 0) {
  const tax = Math.floor((subtotal * gstBps + 5000) / 10000);
  return {
    subtotal,
    gstBps: gstBps || 0,
    cgst: tax,
    sgst: tax,
    total: subtotal + 2 * tax,
  };
}
module.exports = { rateFor, breakdown };

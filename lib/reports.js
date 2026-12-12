
'use strict';

var inventory = require('./inventory');
var ledger = require('./ledger');
var invoice = require('./invoice');

function round2(value) {
  var num = Number(value);

  if (!Number.isFinite(num)) {
    return 0;
  }

  return Math.round(
    (num + (num >= 0 ? 1e-9 : -1e-9)) * 100
  ) / 100;
}

function toSafeNumber(value) {
  if (
    value === null ||
    value === undefined ||
    value === ''
  ) {
    return 0;
  }

  var num = Number(value);

  return Number.isFinite(num) ? num : 0;
}

function normalizeStatus(status) {
  if (typeof status === 'string' && status.trim()) {
    return status.trim().toLowerCase();
  }

  return 'completed';
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function safeDatabase(db) {
  if (
    !db ||
    typeof db !== 'object' ||
    Array.isArray(db)
  ) {
    return {};
  }

  return db;
}

function safeSummary(value) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value)
  )
    ? value
    : {};
}

function getErrorMessage(error, fallback) {
  if (
    error &&
    typeof error.message === 'string' &&
    error.message.trim()
  ) {
    return error.message;
  }

  return fallback;
}

function getInvoiceFigures(order) {
  if (
    !invoice ||
    typeof invoice.computeInvoiceFigures !== 'function'
  ) {
    throw new Error(
      'invoice.computeInvoiceFigures is not available.'
    );
  }

  var result = invoice.computeInvoiceFigures(order);

  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result)
  ) {
    throw new Error(
      'Invoice calculation returned invalid data.'
    );
  }

  var requiredFields = [
    'subtotal',
    'discount',
    'tax',
    'total'
  ];

  for (var i = 0; i < requiredFields.length; i++) {
    var field = requiredFields[i];
    var value = Number(result[field]);

    if (!Number.isFinite(value)) {
      throw new Error(
        'Invoice calculation returned an invalid ' + field + '.'
      );
    }
  }

  return result;
}

function getCustomers(db) {
  if (
    !ledger ||
    typeof ledger.listCustomers !== 'function'
  ) {
    return [];
  }

  try {
    return safeArray(ledger.listCustomers(db));
  } catch (error) {
    return [];
  }
}

function getInventorySummary(products) {
  var fallback = {
    totalSkus: products.length,
    outOfStock: 0,
    lowStock: 0
  };

  if (
    !inventory ||
    typeof inventory.summarize !== 'function'
  ) {
    return fallback;
  }

  try {
    var result = safeSummary(
      inventory.summarize(products)
    );

    return {
      totalSkus: Number.isFinite(Number(result.totalSkus))
        ? Math.max(0, Number(result.totalSkus))
        : fallback.totalSkus,

      outOfStock: Number.isFinite(Number(result.outOfStock))
        ? Math.max(0, Number(result.outOfStock))
        : fallback.outOfStock,

      lowStock: Number.isFinite(Number(result.lowStock))
        ? Math.max(0, Number(result.lowStock))
        : fallback.lowStock
    };
  } catch (error) {
    return fallback;
  }
}

exports.getDashboardSummary = function (db) {
  var safeDb = safeDatabase(db);
  var rawOrders = safeArray(safeDb.orders);

  var orders = rawOrders.filter(function (order) {
    return (
      order &&
      typeof order === 'object' &&
      !Array.isArray(order)
    );
  });

  var grossRevenue = 0;
  var totalTaxCollected = 0;
  var totalDiscountGiven = 0;

  var activeOrdersCount = 0;
  var pendingCount = 0;
  var cancelledCount = 0;

  for (var i = 0; i < orders.length; i++) {
    var order = orders[i];
    var status = normalizeStatus(order.status);

    if (status === 'cancelled') {
      cancelledCount++;
      continue;
    }

    activeOrdersCount++;

    if (status === 'pending') {
      pendingCount++;
    }

    grossRevenue += toSafeNumber(order.total);
    totalTaxCollected += toSafeNumber(order.tax);
    totalDiscountGiven += toSafeNumber(order.discount);
  }

  var customers = getCustomers(safeDb);
  var totalKhataReceivable = 0;

  for (var j = 0; j < customers.length; j++) {
    var customer = customers[j];

    if (
      !customer ||
      typeof customer !== 'object' ||
      Array.isArray(customer)
    ) {
      continue;
    }

    var balance = round2(
      toSafeNumber(customer.balance)
    );

    // Positive balance means money owed to the shop.
    if (balance > 0) {
      totalKhataReceivable += balance;
    }
  }

  var products = safeArray(safeDb.products);
  var invSummary = getInventorySummary(products);

  var reconciliation = exports.getGstReconciliation(safeDb);

  return {
    grossRevenue: round2(grossRevenue),
    totalTaxCollected: round2(totalTaxCollected),
    totalDiscountGiven: round2(totalDiscountGiven),

    totalOrders: orders.length,
    activeOrdersCount: activeOrdersCount,
    pendingCount: pendingCount,
    cancelledCount: cancelledCount,

    totalKhataReceivable: round2(totalKhataReceivable),

    inventory: invSummary,

    reconciliationMismatchCount: reconciliation.mismatchCount,
    reconciliationTotalDelta: reconciliation.totalDelta
  };
};

// Compares stored Order Ledger figures against
// Accountant Invoice figures.
exports.getGstReconciliation = function (db) {
  var safeDb = safeDatabase(db);
  var orders = safeArray(safeDb.orders);

  var rows = [];
  var mismatchCount = 0;
  var totalDelta = 0;

  for (var i = 0; i < orders.length; i++) {
    var order = orders[i];

    if (
      !order ||
      typeof order !== 'object' ||
      Array.isArray(order)
    ) {
      continue;
    }

    if (normalizeStatus(order.status) === 'cancelled') {
      continue;
    }

    var ledgerSubtotal = round2(
      toSafeNumber(order.subtotal)
    );

    var ledgerDiscount = round2(
      toSafeNumber(order.discount)
    );

    var ledgerTax = round2(
      toSafeNumber(order.tax)
    );

    var ledgerTotal = round2(
      toSafeNumber(order.total)
    );

    var invoiceFigures = null;
    var calculationError = '';

    try {
      invoiceFigures = getInvoiceFigures(order);
    } catch (error) {
      calculationError = getErrorMessage(
        error,
        'Unknown invoice calculation error.'
      );
    }

    var invoiceSubtotal = 0;
    var invoiceDiscount = 0;
    var invoiceTax = 0;
    var invoiceTotal = 0;

    if (invoiceFigures) {
      invoiceSubtotal = round2(
        toSafeNumber(invoiceFigures.subtotal)
      );

      invoiceDiscount = round2(
        toSafeNumber(invoiceFigures.discount)
      );

      invoiceTax = round2(
        toSafeNumber(invoiceFigures.tax)
      );

      invoiceTotal = round2(
        toSafeNumber(invoiceFigures.total)
      );
    }

    var subtotalDelta = round2(
      invoiceSubtotal - ledgerSubtotal
    );

    var discountDelta = round2(
      invoiceDiscount - ledgerDiscount
    );

    var taxDelta = round2(
      invoiceTax - ledgerTax
    );

    var delta = round2(
      invoiceTotal - ledgerTotal
    );

    var matched =
      !calculationError &&
      Math.abs(subtotalDelta) < 0.01 &&
      Math.abs(discountDelta) < 0.01 &&
      Math.abs(taxDelta) < 0.01 &&
      Math.abs(delta) < 0.01;

    if (!matched) {
      mismatchCount++;

      // Preserve the original metric:
      // cumulative absolute difference in invoice totals.
      totalDelta += Math.abs(delta);
    }

    rows.push({
      orderId: order.id,
      date: order.date || '',
      customer: order.customer || 'Walk-in',
      coupon: order.coupon || '',

      ledgerSubtotal: ledgerSubtotal,
      ledgerDiscount: ledgerDiscount,
      ledgerTax: ledgerTax,
      ledgerTotal: ledgerTotal,

      invoiceSubtotal: invoiceSubtotal,
      invoiceDiscount: invoiceDiscount,
      invoiceTax: invoiceTax,
      invoiceTotal: invoiceTotal,

      subtotalDelta: subtotalDelta,
      discountDelta: discountDelta,
      taxDelta: taxDelta,
      delta: delta,

      matched: matched,
      calculationError: calculationError
    });
  }

  return {
    totalChecked: rows.length,
    mismatchCount: mismatchCount,
    totalDelta: round2(totalDelta),
    rows: rows
  };
};

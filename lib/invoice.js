
'use strict';

var config = require('../config');

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function round2(value) {
  var num = Number(value);

  if (!Number.isFinite(num)) {
    throw new TypeError('Invalid monetary value.');
  }

  return Math.round((num + (num >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
}

function toPaise(value) {
  return Math.round(round2(value) * 100);
}

function fromPaise(value) {
  return value / 100;
}

function toNumber(value, fallback) {
  if (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && !value.trim())
  ) {
    return fallback;
  }

  var num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function money(value) {
  return round2(value).toFixed(2);
}

function normalizeRate(rawRate) {
  if (
    rawRate === null ||
    rawRate === undefined ||
    (typeof rawRate === 'string' && !rawRate.trim())
  ) {
    return null;
  }

  var rate = Number(rawRate);

  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    return null;
  }

  if (rate === 0) {
    return 0;
  }

  return rate >= 1 ? rate / 100 : rate;
}

function getDefaultRate(taxCfg) {
  var rawRate = taxCfg.defaultRate;

  if (
    rawRate === null ||
    rawRate === undefined ||
    (typeof rawRate === 'string' && !rawRate.trim())
  ) {
    return 0.18;
  }

  var rate = normalizeRate(rawRate);

  if (rate === null || rate > 1) {
    throw new RangeError('Invalid default GST rate in config.');
  }

  return rate;
}

function getTaxRate(item, taxCfg, defaultRate) {
  if (
    item.gstRate !== null &&
    item.gstRate !== undefined &&
    !(typeof item.gstRate === 'string' && !item.gstRate.trim())
  ) {
    var itemRate = normalizeRate(item.gstRate);

    if (itemRate === null) {
      throw new RangeError(
        'Invalid GST rate for item: ' + (item.name || 'Unnamed Item')
      );
    }

    return itemRate;
  }

  var hsnSlabs = taxCfg.hsnSlabs;

  if (
    item.hsn !== null &&
    item.hsn !== undefined &&
    hsnSlabs &&
    typeof hsnSlabs === 'object' &&
    !Array.isArray(hsnSlabs)
  ) {
    var hsnKey = String(item.hsn).trim();

    if (
      hsnKey &&
      Object.prototype.hasOwnProperty.call(hsnSlabs, hsnKey)
    ) {
      var hsnRate = normalizeRate(hsnSlabs[hsnKey]);

      if (hsnRate === null) {
        throw new RangeError(
          'Invalid GST rate for HSN: ' + hsnKey
        );
      }

      return hsnRate;
    }
  }

  return defaultRate;
}

function resolveCoupon(couponsCfg, rawCode) {
  if (
    rawCode === null ||
    rawCode === undefined ||
    rawCode === ''
  ) {
    return null;
  }

  if (typeof rawCode !== 'string') {
    throw new TypeError('Coupon code must be a string.');
  }

  var code = rawCode.trim();

  if (!code) {
    return null;
  }

  if (
    !couponsCfg ||
    typeof couponsCfg !== 'object' ||
    Array.isArray(couponsCfg)
  ) {
    return null;
  }

  var upperCode = code.toUpperCase();

  if (Object.prototype.hasOwnProperty.call(couponsCfg, code)) {
    return couponsCfg[code];
  }

  if (Object.prototype.hasOwnProperty.call(couponsCfg, upperCode)) {
    return couponsCfg[upperCode];
  }

  // Historical orders may contain coupons no longer configured.
  return null;
}

function calculateDiscount(subtotal, coupon) {
  if (!coupon) {
    return 0;
  }

  if (typeof coupon !== 'object' || Array.isArray(coupon)) {
    throw new TypeError('Invalid coupon configuration.');
  }

  var value = toNumber(coupon.value, NaN);

  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError('Invalid coupon value.');
  }

  var minOrder = toNumber(
    coupon.minOrder != null ? coupon.minOrder : coupon.minAmount,
    0
  );

  if (!Number.isFinite(minOrder) || minOrder < 0) {
    throw new RangeError('Invalid coupon minimum order.');
  }

  var maxDiscount = toNumber(
    coupon.maxDiscount != null ? coupon.maxDiscount : coupon.max,
    Infinity
  );

  if (maxDiscount < 0) {
    throw new RangeError('Invalid maximum coupon discount.');
  }

  if (subtotal < minOrder || value === 0) {
    return 0;
  }

  var type = String(coupon.type || 'fixed').trim().toLowerCase();
  var discount;

  if (type === 'percent' || type === 'percentage') {
    if (value > 100) {
      throw new RangeError('Coupon percentage cannot exceed 100.');
    }

    discount = round2(subtotal * value / 100);
  } else if (type === 'fixed' || type === 'flat') {
    discount = round2(value);
  } else {
    throw new Error('Unsupported coupon type: ' + type);
  }

  if (Number.isFinite(maxDiscount)) {
    discount = Math.min(discount, round2(maxDiscount));
  }

  return round2(Math.max(0, Math.min(discount, subtotal)));
}

// Allocates discount in integer paise without losing or creating a paisa.
function allocateTaxableAmounts(items, taxablePaise, subtotalPaise) {
  var allocations = [];
  var remainingPaise = taxablePaise;
  var lastPositiveIndex = -1;

  items.forEach(function (item, index) {
    if (item.linePaise > 0) {
      lastPositiveIndex = index;
    }
  });

  items.forEach(function (item, index) {
    var amountPaise = 0;

    if (item.linePaise > 0) {
      if (index === lastPositiveIndex) {
        amountPaise = remainingPaise;
      } else if (subtotalPaise > 0) {
        // Floor proportional allocations; the last line receives the remainder.
        amountPaise = Math.floor(
          item.linePaise * taxablePaise / subtotalPaise
        );

        amountPaise = Math.max(
          0,
          Math.min(amountPaise, item.linePaise, remainingPaise)
        );
      }
    }

    allocations.push(amountPaise);
    remainingPaise -= amountPaise;
  });

  if (remainingPaise !== 0) {
    throw new Error('Unable to allocate invoice discount accurately.');
  }

  return allocations;
}

// Calculate invoice figures.
exports.computeInvoiceFigures = function (order) {
  if (
    !order ||
    typeof order !== 'object' ||
    Array.isArray(order)
  ) {
    throw new TypeError('Invalid order.');
  }

  if (!Array.isArray(order.items) || order.items.length === 0) {
    throw new Error('Invoice must contain at least one item.');
  }

  var taxCfg = (
    config &&
    config.tax &&
    typeof config.tax === 'object'
  ) ? config.tax : {};

  var couponsCfg = (
    config &&
    config.coupons &&
    typeof config.coupons === 'object'
  ) ? config.coupons : {};

  var defaultRate = getDefaultRate(taxCfg);

  var rawItems = [];
  var subtotalPaise = 0;

  order.items.forEach(function (item) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      throw new TypeError('Invalid invoice item.');
    }

    var qty = toNumber(item.qty, NaN);
    var price = toNumber(item.price, NaN);

    if (!Number.isFinite(qty) || qty <= 0) {
      throw new RangeError(
        'Invalid quantity for item: ' + (item.name || 'Unnamed Item')
      );
    }

    if (!Number.isFinite(price) || price < 0) {
      throw new RangeError(
        'Invalid price for item: ' + (item.name || 'Unnamed Item')
      );
    }

    var rate = getTaxRate(item, taxCfg, defaultRate);
    var linePaise = toPaise(price * qty);

    if (!Number.isSafeInteger(linePaise) || linePaise < 0) {
      throw new RangeError('Invalid line amount.');
    }

    subtotalPaise += linePaise;

    if (!Number.isSafeInteger(subtotalPaise)) {
      throw new RangeError('Invoice subtotal is too large.');
    }

    rawItems.push({
      name: item.name || 'Unnamed Item',
      sku: item.sku || '-',
      hsn: item.hsn || '-',
      qty: qty,
      price: price,
      rate: rate,
      linePaise: linePaise
    });
  });

  var subtotal = fromPaise(subtotalPaise);

  var coupon = resolveCoupon(couponsCfg, order.coupon);
  var discount = calculateDiscount(subtotal, coupon);
  var discountPaise = toPaise(discount);

  discountPaise = Math.max(
    0,
    Math.min(discountPaise, subtotalPaise)
  );

  var taxablePaise = subtotalPaise - discountPaise;
  var taxableAmount = fromPaise(taxablePaise);

  var taxableAllocations = allocateTaxableAmounts(
    rawItems,
    taxablePaise,
    subtotalPaise
  );

  var taxPaise = 0;
  var lineRows = [];

  rawItems.forEach(function (item, index) {
    var taxableLinePaise = taxableAllocations[index];

    var lineTaxPaise = Math.round(
      taxableLinePaise * item.rate + 1e-7
    );

    taxPaise += lineTaxPaise;

    if (!Number.isSafeInteger(taxPaise)) {
      throw new RangeError('Invoice tax amount is too large.');
    }

    lineRows.push({
      name: item.name,
      sku: item.sku,
      hsn: item.hsn,
      qty: item.qty,
      price: round2(item.price),
      gstPercent: round2(item.rate * 100),
      line: fromPaise(item.linePaise),
      taxableLine: fromPaise(taxableLinePaise),
      lineTax: fromPaise(lineTaxPaise)
    });
  });

  var tax = fromPaise(taxPaise);

  // Assumes an intra-state supply.
  var cgstPaise = Math.floor(taxPaise / 2);
  var sgstPaise = taxPaise - cgstPaise;

  var totalPaise = taxablePaise + taxPaise;

  if (!Number.isSafeInteger(totalPaise)) {
    throw new RangeError('Invoice total is too large.');
  }

  return {
    subtotal: subtotal,
    discount: fromPaise(discountPaise),
    taxableAmount: taxableAmount,
    tax: tax,
    cgst: fromPaise(cgstPaise),
    sgst: fromPaise(sgstPaise),
    total: fromPaise(totalPaise),
    rows: lineRows
  };
};

// Generate printable HTML invoice.
exports.render = function (order) {
  if (
    !order ||
    typeof order !== 'object' ||
    Array.isArray(order)
  ) {
    throw new TypeError('Invalid order.');
  }

  var shop = (config && config.shop) || {};
  var calc = exports.computeInvoiceFigures(order);

  var rowsHtml = '';

  calc.rows.forEach(function (row, index) {
    rowsHtml +=
      '<tr>' +
        '<td>' + (index + 1) + '</td>' +
        '<td><strong>' + esc(row.name) + '</strong>' +
          '<div class="sub">SKU: ' + esc(row.sku) + '</div>' +
        '</td>' +
        '<td>' + esc(row.hsn) + '</td>' +
        '<td class="r">' + esc(row.qty) + '</td>' +
        '<td class="r">₹' + money(row.price) + '</td>' +
        '<td class="r">' + money(row.gstPercent) + '%</td>' +
        '<td class="r">₹' + money(row.lineTax) + '</td>' +
        '<td class="r"><strong>₹' + money(row.taxableLine) +
        '</strong></td>' +
      '</tr>';
  });

  var mismatchBanner = '';
  var hasRecordedTotal =
    order.total !== null &&
    order.total !== undefined &&
    !(typeof order.total === 'string' && !order.total.trim()) &&
    Number.isFinite(Number(order.total));

  if (hasRecordedTotal) {
    var recordedTotal = round2(Number(order.total));
    var ledgerDiff = round2(calc.total - recordedTotal);

    if (Math.abs(ledgerDiff) >= 0.01) {
      mismatchBanner =
        '<div class="warn-box">' +
          '<strong>Reconciliation Notice:</strong> ' +
          'Invoice total (₹' + money(calc.total) +
          ') differs from Order Ledger total (₹' +
          money(recordedTotal) + ') by ' +
          (ledgerDiff > 0 ? '+₹' : '-₹') +
          money(Math.abs(ledgerDiff)) + '.' +
        '</div>';
    }
  }

  var safeId = esc(order.id != null ? order.id : 'N/A');

  var status =
    typeof order.status === 'string' && order.status.trim()
      ? order.status.trim().toUpperCase()
      : 'COMPLETED';

  var paymentMode =
    typeof order.paymentMode === 'string' && order.paymentMode.trim()
      ? order.paymentMode.trim().toUpperCase()
      : 'CASH';

  var couponRow = '';

  if (calc.discount > 0) {
    couponRow =
      '<tr>' +
        '<td>Coupon Discount (' + esc(order.coupon || '') + ')</td>' +
        '<td class="r discount">-₹' +
        money(calc.discount) + '</td>' +
      '</tr>';
  }

  var jurisdiction = shop.jurisdiction || shop.city || '';

  return '<!doctype html>' +
    '<html lang="en">' +
    '<head>' +
      '<meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Tax Invoice #' + safeId + ' - ' +
      esc(shop.name || '') + '</title>' +
      '<style>' +
        'body{' +
          'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;' +
          'background:#f1f5f9;color:#0f172a;margin:0;padding:32px 16px' +
        '}' +
        '.sheet{' +
          'max-width:780px;margin:0 auto;background:#fff;' +
          'border:1px solid #cbd5e1;border-radius:8px;' +
          'padding:32px;box-shadow:0 4px 12px rgba(15,23,42,0.06)' +
        '}' +
        '.hdr{' +
          'display:flex;justify-content:space-between;' +
          'align-items:flex-start;border-bottom:2px solid #0f172a;' +
          'padding-bottom:18px;margin-bottom:20px;gap:16px' +
        '}' +
        '.shop-title{' +
          'font-size:22px;font-weight:700;margin:0 0 4px;color:#0f172a' +
        '}' +
        '.meta{' +
          'font-size:13px;color:#475569;line-height:1.5' +
        '}' +
        '.badge{' +
          'display:inline-block;padding:4px 10px;border-radius:4px;' +
          'font-size:11px;font-weight:700;background:#e2e8f0;color:#1e293b' +
        '}' +
        '.info-grid{' +
          'display:flex;justify-content:space-between;gap:16px;' +
          'flex-wrap:wrap;background:#f8fafc;border:1px solid #e2e8f0;' +
          'border-radius:6px;padding:14px 18px;margin-bottom:20px;font-size:13px' +
        '}' +
        'table{' +
          'width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px' +
        '}' +
        'th{' +
          'background:#f1f5f9;color:#334155;font-weight:600;' +
          'text-transform:uppercase;font-size:11px;letter-spacing:.03em;' +
          'padding:10px 8px;border-bottom:2px solid #cbd5e1;text-align:left' +
        '}' +
        'td{' +
          'padding:10px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top' +
        '}' +
        '.r{text-align:right}' +
        '.sub{font-size:11px;color:#64748b}' +
        '.discount{color:#16a34a}' +
        '.totals-wrap{display:flex;justify-content:flex-end}' +
        '.totals-table{width:320px;font-size:13px}' +
        '.totals-table td{padding:6px 8px;border-bottom:1px solid #f1f5f9}' +
        '.totals-table tr.grand td{' +
          'font-size:16px;font-weight:700;border-top:2px solid #0f172a;' +
          'border-bottom:none;padding-top:10px' +
        '}' +
        '.warn-box{' +
          'margin-top:20px;padding:12px 16px;background:#fef2f2;' +
          'border:1px solid #fecaca;border-left:4px solid #dc2626;' +
          'color:#991b1b;font-size:13px;border-radius:4px' +
        '}' +
        '.actions{' +
          'margin-top:24px;padding-top:16px;border-top:1px dashed #cbd5e1;' +
          'display:flex;justify-content:space-between;align-items:center;' +
          'font-size:12px;color:#64748b;gap:12px' +
        '}' +
        '.btn-print{' +
          'background:#0f172a;color:#fff;border:0;padding:8px 16px;' +
          'border-radius:5px;cursor:pointer;font-size:13px;font-weight:600' +
        '}' +
        '@media(max-width:600px){' +
          '.sheet{padding:16px;overflow-x:auto}' +
          '.hdr{flex-direction:column}' +
          '.info-grid{flex-direction:column}' +
          'table{min-width:650px}' +
          '.actions{flex-wrap:wrap}' +
        '}' +
        '@media print{' +
          'body{background:#fff;padding:0}' +
          '.sheet{border:0;box-shadow:none;padding:0}' +
          '.btn-print{display:none}' +
        '}' +
      '</style>' +
    '</head>' +
    '<body>' +
      '<div class="sheet">' +
        '<div class="hdr">' +
          '<div>' +
            '<h1 class="shop-title">' + esc(shop.name || '') + '</h1>' +
            '<div class="meta">' +
              esc(shop.address || '') +
              '<br>Phone: ' + esc(shop.phone || '') +
              '<br><strong>GSTIN: ' + esc(shop.gstin || '') + '</strong>' +
              ' &middot; State: ' + esc(shop.stateCode || '') +
            '</div>' +
          '</div>' +
          '<div style="text-align:right">' +
            '<span class="badge">Tax Invoice</span>' +
            '<h2 style="margin:8px 0 2px;font-size:18px">INV-' +
            safeId + '</h2>' +
            '<div class="meta">' +
              'Date: ' + esc(order.date || '') +
              '<br>Status: ' + esc(status) +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="info-grid">' +
          '<div><strong>Billed To:</strong><br>' +
            esc(order.customer || 'Walk-in Customer') + '</div>' +
          '<div><strong>Payment Mode:</strong><br>' +
            esc(paymentMode) + '</div>' +
          '<div><strong>Promo Applied:</strong><br>' +
            esc(order.coupon || 'None') + '</div>' +
        '</div>' +
        '<table>' +
          '<thead><tr>' +
            '<th>#</th>' +
            '<th>Item Description</th>' +
            '<th>HSN</th>' +
            '<th class="r">Qty</th>' +
            '<th class="r">Rate</th>' +
            '<th class="r">GST %</th>' +
            '<th class="r">GST Amt</th>' +
            '<th class="r">Taxable Amount</th>' +
          '</tr></thead>' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
        '<div class="totals-wrap">' +
          '<table class="totals-table">' +
            '<tr><td>Gross Subtotal</td>' +
              '<td class="r">₹' + money(calc.subtotal) + '</td></tr>' +
            couponRow +
            '<tr><td>Taxable Amount</td>' +
              '<td class="r">₹' + money(calc.taxableAmount) + '</td></tr>' +
            '<tr><td>CGST</td>' +
              '<td class="r">₹' + money(calc.cgst) + '</td></tr>' +
            '<tr><td>SGST</td>' +
              '<td class="r">₹' + money(calc.sgst) + '</td></tr>' +
            '<tr class="grand"><td>Invoice Total</td>' +
              '<td class="r">₹' + money(calc.total) + '</td></tr>' +
          '</table>' +
        '</div>' +
        mismatchBanner +
        '<div class="actions">' +
          '<span>Computer generated invoice' +
            (jurisdiction ? ' &middot; Subject to ' + esc(jurisdiction) + ' Jurisdiction' : '') +
          '</span>' +
          '<button class="btn-print" onclick="window.print()">' +
            'Print Invoice' +
          '</button>' +
        '</div>' +
      '</div>' +
    '</body>' +
    '</html>';
};

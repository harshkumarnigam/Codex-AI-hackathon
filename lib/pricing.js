
'use strict';

var tax = require('./tax');
var coupons = require('./coupons');

// Round monetary values to two decimal places.
function round2(value) {
  var num = Number(value);

  if (!Number.isFinite(num)) {
    return 0;
  }

  var sign = num < 0 ? -1 : 1;

  return sign * Math.round(
    Math.abs(num) * 100 + 1e-9
  ) / 100;
}

// Convert a value into a non-negative finite number.
function toSafeNonNegative(value) {
  var num = Number(value);

  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }

  return num;
}

// Convert rupees into integer paise.
function toCents(value) {
  var rounded = round2(value);
  var cents = Math.round(rounded * 100);

  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError('Monetary amount exceeds the safe calculation limit.');
  }

  return cents;
}

// Convert integer paise into rupees.
function fromCents(value) {
  return round2(value / 100);
}

function ensureSafeTotal(current, addition, message) {
  var result = current + addition;

  if (!Number.isSafeInteger(result) || result < 0) {
    throw new RangeError(message);
  }

  return result;
}

exports.round2 = round2;

// Calculate subtotal using integer paise.
exports.subtotal = function (items) {
  if (!Array.isArray(items)) {
    return 0;
  }

  var totalCents = 0;

  for (var i = 0; i < items.length; i++) {
    var item = items[i];

    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      continue;
    }

    var price = toSafeNonNegative(item.price);
    var qty = toSafeNonNegative(item.qty);

    var lineCents = toCents(price * qty);

    totalCents = ensureSafeTotal(
      totalCents,
      lineCents,
      'Subtotal exceeds the safe calculation limit.'
    );
  }

  return fromCents(totalCents);
};

// Calculate and validate a coupon discount.
exports.discount = function (subtotal, code) {
  var sub = round2(toSafeNonNegative(subtotal));

  if (
    sub <= 0 ||
    typeof code !== 'string' ||
    !code.trim()
  ) {
    return 0;
  }

  if (
    !coupons ||
    typeof coupons.calculateDiscount !== 'function'
  ) {
    return 0;
  }

  var rawDiscount = Number(
    coupons.calculateDiscount(sub, code.trim())
  );

  if (
    !Number.isFinite(rawDiscount) ||
    rawDiscount <= 0
  ) {
    return 0;
  }

  return round2(Math.min(rawDiscount, sub));
};

// Allocate cart-level discount proportionally in integer paise.
// No line can receive more discount than its gross amount.
// The final allocations must exactly equal the coupon discount.
function allocateDiscount(rawLines, discountCents, subtotalCents) {
  var allocations = [];
  var allocatedCents = 0;

  if (
    !Number.isSafeInteger(discountCents) ||
    !Number.isSafeInteger(subtotalCents) ||
    discountCents < 0 ||
    subtotalCents < 0 ||
    discountCents > subtotalCents
  ) {
    throw new RangeError('Invalid discount allocation amounts.');
  }

  if (discountCents === 0) {
    for (var zeroIndex = 0; zeroIndex < rawLines.length; zeroIndex++) {
      allocations.push(0);
    }

    return allocations;
  }

  if (subtotalCents === 0) {
    throw new Error('Cannot allocate a discount to a zero-value subtotal.');
  }

  var lastPositiveIndex = -1;

  for (var i = 0; i < rawLines.length; i++) {
    if (rawLines[i].grossCents > 0) {
      lastPositiveIndex = i;
    }
  }

  if (lastPositiveIndex === -1) {
    throw new Error('No positive-value invoice lines are available for discount allocation.');
  }

  for (var j = 0; j < rawLines.length; j++) {
    var grossCents = rawLines[j].grossCents;
    var remainingCents = discountCents - allocatedCents;
    var lineDiscountCents = 0;

    if (grossCents > 0 && remainingCents > 0) {
      if (j === lastPositiveIndex) {
        lineDiscountCents = Math.min(
          remainingCents,
          grossCents
        );
      } else {
        lineDiscountCents = Math.round(
          discountCents * grossCents / subtotalCents
        );

        lineDiscountCents = Math.max(
          0,
          Math.min(
            lineDiscountCents,
            grossCents,
            remainingCents
          )
        );
      }
    }

    allocations.push(lineDiscountCents);

    allocatedCents = ensureSafeTotal(
      allocatedCents,
      lineDiscountCents,
      'Discount allocation exceeds the safe calculation limit.'
    );
  }

  // Distribute any remaining paise across lines with available capacity.
  var residual = discountCents - allocatedCents;

  for (
    var k = rawLines.length - 1;
    k >= 0 && residual > 0;
    k--
  ) {
    var capacity = rawLines[k].grossCents - allocations[k];

    if (capacity > 0) {
      var addition = Math.min(capacity, residual);

      allocations[k] += addition;
      residual -= addition;
    }
  }

  if (residual !== 0) {
    throw new Error('Discount allocation could not be reconciled.');
  }

  return allocations;
}

// Resolve the GST rate.
// Contract: tax.getRateForItem() must return a decimal fraction,
// for example 0.05 for 5%, 0.12 for 12%, or 0.18 for 18%.
function getGstRate(item) {
  if (
    !tax ||
    typeof tax.getRateForItem !== 'function'
  ) {
    return 0;
  }

  var rate = Number(tax.getRateForItem(item));

  if (!Number.isFinite(rate) || rate < 0) {
    return 0;
  }

  return rate;
}

// Calculate invoice totals.
exports.computeTotals = function (items, code) {
  var validItems = Array.isArray(items)
    ? items.filter(function (item) {
        return (
          item &&
          typeof item === 'object' &&
          !Array.isArray(item)
        );
      })
    : [];

  var rawLines = [];
  var subtotalCents = 0;

  // Step 1: Calculate each line's gross amount.
  for (var i = 0; i < validItems.length; i++) {
    var item = validItems[i];

    var price = toSafeNonNegative(item.price);
    var qty = toSafeNonNegative(item.qty);

    var grossCents = toCents(price * qty);

    subtotalCents = ensureSafeTotal(
      subtotalCents,
      grossCents,
      'Invoice subtotal exceeds the safe calculation limit.'
    );

    rawLines.push({
      item: item,
      grossCents: grossCents
    });
  }

  var subtotal = fromCents(subtotalCents);

  // Step 2: Calculate coupon discount.
  var requestedDiscount = exports.discount(
    subtotal,
    code
  );

  var discountCents = Math.min(
    toCents(requestedDiscount),
    subtotalCents
  );

  // Step 3: Allocate discount across invoice lines.
  var discountAllocations = allocateDiscount(
    rawLines,
    discountCents,
    subtotalCents
  );

  var taxableCents = 0;
  var totalTaxCents = 0;
  var lineBreakdowns = [];

  // Step 4: Calculate taxable amount and GST per line.
  for (var j = 0; j < rawLines.length; j++) {
    var entry = rawLines[j];
    var currentItem = entry.item;

    var grossLineCents = entry.grossCents;
    var lineDiscountCents = discountAllocations[j];

    var lineTaxableCents = Math.max(
      0,
      grossLineCents - lineDiscountCents
    );

    taxableCents = ensureSafeTotal(
      taxableCents,
      lineTaxableCents,
      'Taxable amount exceeds the safe calculation limit.'
    );

    var rate = getGstRate(currentItem);

    // GST rate is expected as a decimal fraction from tax.js.
    var calculatedTaxCents = Math.round(
      lineTaxableCents * rate + 1e-7
    );

    if (
      !Number.isSafeInteger(calculatedTaxCents) ||
      calculatedTaxCents < 0
    ) {
      throw new RangeError('Invalid GST calculation.');
    }

    totalTaxCents = ensureSafeTotal(
      totalTaxCents,
      calculatedTaxCents,
      'Total GST exceeds the safe calculation limit.'
    );

    var gross = fromCents(grossLineCents);
    var lineDiscount = fromCents(lineDiscountCents);
    var lineTaxable = fromCents(lineTaxableCents);
    var lineTax = fromCents(calculatedTaxCents);

    lineBreakdowns.push({
      id: currentItem.id,
      name: currentItem.name || 'Unnamed Item',
      hsn: currentItem.hsn || '',
      gstPercent: round2(rate * 100),
      gross: gross,
      discount: lineDiscount,
      taxable: lineTaxable,
      tax: lineTax,
      net: fromCents(lineTaxableCents + calculatedTaxCents)
    });
  }

  // Step 5: Verify discount and taxable reconciliation.
  var allocatedDiscountCents = 0;

  for (var a = 0; a < discountAllocations.length; a++) {
    allocatedDiscountCents = ensureSafeTotal(
      allocatedDiscountCents,
      discountAllocations[a],
      'Discount reconciliation exceeds the safe calculation limit.'
    );
  }

  if (allocatedDiscountCents !== discountCents) {
    throw new Error('Allocated discount does not match the invoice discount.');
  }

  if (taxableCents !== subtotalCents - discountCents) {
    throw new Error('Invoice taxable amount does not match subtotal minus discount.');
  }

  // Step 6: Calculate total tax.
  var totalTax = fromCents(totalTaxCents);
  var cgstCents = Math.floor(totalTaxCents / 2);
  var sgstCents = totalTaxCents - cgstCents;

  var cgst = fromCents(cgstCents);
  var sgst = fromCents(sgstCents);

  // Use the tax module's split only if it is valid and reconciles.
  if (
    tax &&
    typeof tax.splitCgstSgst === 'function'
  ) {
    var split = tax.splitCgstSgst(totalTax);

    if (
      split &&
      Number.isFinite(Number(split.cgst)) &&
      Number.isFinite(Number(split.sgst)) &&
      Number(split.cgst) >= 0 &&
      Number(split.sgst) >= 0
    ) {
      var splitCgstCents = toCents(Number(split.cgst));
      var splitSgstCents = toCents(Number(split.sgst));

      if (
        splitCgstCents + splitSgstCents === totalTaxCents
      ) {
        cgstCents = splitCgstCents;
        sgstCents = splitSgstCents;

        cgst = fromCents(cgstCents);
        sgst = fromCents(sgstCents);
      }
    }
  }

  // Step 7: Calculate final invoice amount.
  var totalCents = ensureSafeTotal(
    taxableCents,
    totalTaxCents,
    'Invoice total exceeds the safe calculation limit.'
  );

  return {
    subtotal: subtotal,
    discount: fromCents(discountCents),
    taxable: fromCents(taxableCents),
    tax: totalTax,
    cgst: cgst,
    sgst: sgst,
    total: fromCents(totalCents),
    lines: lineBreakdowns
  };
};


'use strict';

var config = require('../config');

var DEFAULT_GST_RATE = 0.18;
var MAX_GST_PERCENT = 100;

function round2(value) {
  var num = Number(value);

  if (!Number.isFinite(num)) {
    return 0;
  }

  return Math.round(
    (num + (num >= 0 ? 1e-9 : -1e-9)) * 100
  ) / 100;
}

function toPaise(value) {
  var rounded = round2(value);

  return Math.round(
    rounded * 100 + (rounded >= 0 ? 1e-7 : -1e-7)
  );
}

function fromPaise(paise) {
  return round2(paise / 100);
}

// Normalizes GST rates into decimal multipliers.
// Supported examples:
// 18     -> 0.18
// 5      -> 0.05
// 0.18   -> 0.18
// "18%"  -> 0.18
// "0.18" -> 0.18
function normalizeRateValue(rawRate) {
  if (
    rawRate === null ||
    rawRate === undefined ||
    typeof rawRate === 'boolean'
  ) {
    return null;
  }

  var cleaned = rawRate;

  if (typeof cleaned === 'string') {
    cleaned = cleaned.trim();

    if (!cleaned) {
      return null;
    }

    if (cleaned.charAt(cleaned.length - 1) === '%') {
      cleaned = cleaned.slice(0, -1).trim();

      if (!cleaned) {
        return null;
      }

      var percentage = Number(cleaned);

      if (
        !Number.isFinite(percentage) ||
        percentage < 0 ||
        percentage > MAX_GST_PERCENT
      ) {
        return null;
      }

      return percentage / 100;
    }
  }

  var rate = Number(cleaned);

  if (
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate > MAX_GST_PERCENT
  ) {
    return null;
  }

  return rate >= 1 ? rate / 100 : rate;
}

function getTaxConfig() {
  if (
    !config ||
    typeof config !== 'object' ||
    !config.tax ||
    typeof config.tax !== 'object' ||
    Array.isArray(config.tax)
  ) {
    return {};
  }

  return config.tax;
}

function getDefaultRate() {
  var taxCfg = getTaxConfig();
  var rate = normalizeRateValue(taxCfg.defaultRate);

  return rate === null ? DEFAULT_GST_RATE : rate;
}

function getHsnRate(item) {
  if (
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item) ||
    item.hsn === null ||
    item.hsn === undefined
  ) {
    return null;
  }

  var hsnKey = String(item.hsn).trim();

  if (!hsnKey) {
    return null;
  }

  var hsnSlabs = getTaxConfig().hsnSlabs;

  if (
    !hsnSlabs ||
    typeof hsnSlabs !== 'object' ||
    Array.isArray(hsnSlabs) ||
    !Object.prototype.hasOwnProperty.call(hsnSlabs, hsnKey)
  ) {
    return null;
  }

  return normalizeRateValue(hsnSlabs[hsnKey]);
}

exports.round2 = round2;

// Resolves GST rate as a decimal multiplier.
exports.getRateForItem = function (item) {
  var defaultRate = getDefaultRate();

  if (
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item)
  ) {
    return defaultRate;
  }

  // Explicit item GST rate has priority over HSN configuration.
  if (
    item.gstRate !== null &&
    item.gstRate !== undefined &&
    !(typeof item.gstRate === 'string' && !item.gstRate.trim())
  ) {
    var itemRate = normalizeRateValue(item.gstRate);

    if (itemRate !== null) {
      return itemRate;
    }
  }

  // Fall back to the configured HSN slab.
  var hsnRate = getHsnRate(item);

  if (hsnRate !== null) {
    return hsnRate;
  }

  return defaultRate;
};

// Returns GST percentage, e.g. 18 instead of 0.18.
exports.getSlabPercent = function (item) {
  return round2(exports.getRateForItem(item) * 100);
};

// Splits intra-state GST into CGST and SGST.
// Integer paise arithmetic preserves the exact total.
exports.splitCgstSgst = function (taxAmount) {
  var totalTax = round2(taxAmount);

  if (totalTax <= 0) {
    return {
      cgst: 0,
      sgst: 0
    };
  }

  var taxPaise = toPaise(totalTax);

  var cgstPaise = Math.floor(taxPaise / 2);
  var sgstPaise = taxPaise - cgstPaise;

  return {
    cgst: fromPaise(cgstPaise),
    sgst: fromPaise(sgstPaise)
  };
};

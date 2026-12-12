
'use strict';

var crypto = require('crypto');
var express = require('express');
var config = require('../config');
var store = require('../lib/store');
var reports = require('../lib/reports');
var pricing = require('../lib/pricing');
var coupons = require('../lib/coupons');

var router = express.Router();

var MAX_PREVIEW_ITEMS = 200;
var MAX_QUANTITY = 1000000;
var MAX_MONEY = Number.MAX_SAFE_INTEGER;

/**
 * Check whether a value is a plain object.
 */
function isPlainObject(value) {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value);
}

/**
 * Read and validate the database.
 */
function readDatabase() {
  var db = store.read();

  if (!isPlainObject(db)) {
    throw new Error('Invalid database returned by store');
  }

  return db;
}

/**
 * Convert a supported numeric value into a finite number.
 */
function toFiniteNumber(value) {
  if (
    typeof value !== 'number' &&
    typeof value !== 'string'
  ) {
    return null;
  }

  if (typeof value === 'string' && !value.trim()) {
    return null;
  }

  var number = Number(value);

  if (!Number.isFinite(number)) {
    return null;
  }

  return number;
}

/**
 * Safely convert optional text.
 */
function safeText(value, fallback) {
  if (value === null || value === undefined) {
    return fallback;
  }

  var result = String(value).trim();

  return result || fallback;
}

/**
 * Compare product IDs without depending on their original type.
 */
function idsMatch(first, second) {
  if (
    first === null ||
    first === undefined ||
    second === null ||
    second === undefined
  ) {
    return false;
  }

  return String(first).trim() === String(second).trim();
}

/**
 * Find a product in the database.
 */
function findProduct(products, id) {
  for (var i = 0; i < products.length; i++) {
    var product = products[i];

    if (!isPlainObject(product)) {
      continue;
    }

    if (idsMatch(product.id, id)) {
      return product;
    }
  }

  return null;
}

/**
 * Validate a cart quantity.
 *
 * This allows fractional quantities because some products
 * may be sold by weight or measured units.
 */
function parseQuantity(value) {
  var quantity = toFiniteNumber(value);

  if (
    quantity === null ||
    quantity <= 0 ||
    quantity > MAX_QUANTITY
  ) {
    return null;
  }

  return quantity;
}

/**
 * Validate a product selling price.
 */
function parsePrice(value) {
  var price = toFiniteNumber(value);

  if (
    price === null ||
    price < 0 ||
    price > MAX_MONEY
  ) {
    return null;
  }

  return price;
}

/**
 * Validate the admin key using constant-time comparison.
 */
function isValidAdminKey(providedKey, expectedKey) {
  if (
    typeof providedKey !== 'string' ||
    typeof expectedKey !== 'string' ||
    !providedKey ||
    !expectedKey
  ) {
    return false;
  }

  var providedBuffer = Buffer.from(providedKey, 'utf8');
  var expectedBuffer = Buffer.from(expectedKey, 'utf8');

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(
    providedBuffer,
    expectedBuffer
  );
}

/**
 * Check whether the required pricing functions exist.
 */
function validatePricingModule() {
  if (
    !pricing ||
    typeof pricing.subtotal !== 'function' ||
    typeof pricing.computeTotals !== 'function'
  ) {
    throw new Error('Pricing module is not configured correctly');
  }
}

/**
 * GET /reports/dashboard
 */
router.get('/reports/dashboard', function (req, res, next) {
  try {
    var db = readDatabase();

    if (
      !reports ||
      typeof reports.getDashboardSummary !== 'function'
    ) {
      throw new Error('Dashboard reports module is not configured');
    }

    var summary = reports.getDashboardSummary(db);

    var auditLog = Array.isArray(db.auditLog)
      ? db.auditLog.slice(0, 12)
      : [];

    return res.json({
      shop: config && config.shop ? config.shop : {},
      summary: summary,
      recentAudit: auditLog
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /reports/gst-reconciliation
 */
router.get('/reports/gst-reconciliation', function (req, res, next) {
  try {
    var db = readDatabase();

    if (
      !reports ||
      typeof reports.getGstReconciliation !== 'function'
    ) {
      throw new Error('GST reconciliation module is not configured');
    }

    var result = reports.getGstReconciliation(db);

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /pricing/preview
 *
 * Calculates cart totals without saving an order
 * or modifying inventory.
 */
router.post('/pricing/preview', function (req, res, next) {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        error: 'Invalid request payload'
      });
    }

    var db = readDatabase();

    if (!Array.isArray(db.products)) {
      throw new Error('Invalid products collection in database');
    }

    validatePricingModule();

    var body = req.body;

    if (!Array.isArray(body.items)) {
      return res.status(400).json({
        error: 'Items must be an array'
      });
    }

    if (body.items.length === 0) {
      return res.status(400).json({
        error: 'Cart must contain at least one item'
      });
    }

    if (body.items.length > MAX_PREVIEW_ITEMS) {
      return res.status(400).json({
        error: 'Cart contains too many items'
      });
    }

    if (
      body.coupon !== undefined &&
      body.coupon !== null &&
      typeof body.coupon !== 'string'
    ) {
      return res.status(400).json({
        error: 'Invalid coupon code'
      });
    }

    var rawItems = body.items;
    var byKey = Object.create(null);
    var orderedKeys = [];

    for (var i = 0; i < rawItems.length; i++) {
      var entry = rawItems[i];

      if (!isPlainObject(entry)) {
        return res.status(400).json({
          error: 'Invalid cart item at position ' + (i + 1)
        });
      }

      var rawId = entry.id !== undefined && entry.id !== null
        ? entry.id
        : entry.productId;

      if (
        rawId === null ||
        rawId === undefined ||
        String(rawId).trim() === ''
      ) {
        return res.status(400).json({
          error: 'Missing product ID at position ' + (i + 1)
        });
      }

      var quantity = parseQuantity(entry.qty);

      if (quantity === null) {
        return res.status(400).json({
          error: 'Invalid quantity at position ' + (i + 1)
        });
      }

      var product = findProduct(db.products, rawId);

      if (!product) {
        return res.status(400).json({
          error: 'Product not found at position ' + (i + 1)
        });
      }

      var price = parsePrice(product.price);

      if (price === null) {
        return res.status(400).json({
          error: 'Invalid price for product ' +
            safeText(product.name, String(product.id))
        });
      }

      var key = String(product.id);

      if (!byKey[key]) {
        var item = {
          id: product.id,
          sku: safeText(product.sku, ''),
          name: safeText(product.name, 'Unnamed Product'),
          hsn: safeText(product.hsn, ''),
          price: price,
          qty: quantity
        };

        if (
          product.gstRate !== null &&
          product.gstRate !== undefined &&
          product.gstRate !== ''
        ) {
          item.gstRate = product.gstRate;
        } else if (
          product.gstPercent !== null &&
          product.gstPercent !== undefined &&
          product.gstPercent !== ''
        ) {
          item.gstRate = product.gstPercent;
        }

        byKey[key] = item;
        orderedKeys.push(key);
      } else {
        var combinedQuantity = byKey[key].qty + quantity;

        if (
          !Number.isFinite(combinedQuantity) ||
          combinedQuantity > MAX_QUANTITY
        ) {
          return res.status(400).json({
            error: 'Combined quantity is too large'
          });
        }

        byKey[key].qty = combinedQuantity;
      }
    }

    var resolved = orderedKeys.map(function (key) {
      return byKey[key];
    });

    var subtotal = pricing.subtotal(resolved);

    if (
      typeof subtotal !== 'number' ||
      !Number.isFinite(subtotal) ||
      subtotal < 0 ||
      subtotal > MAX_MONEY
    ) {
      throw new Error('Pricing module returned an invalid subtotal');
    }

    var rawCouponInput = body.coupon || '';

    var code;

    if (
      coupons &&
      typeof coupons.normalizeCode === 'function'
    ) {
      code = coupons.normalizeCode(rawCouponInput);
    } else {
      code = rawCouponInput.trim().toUpperCase();
    }

    if (typeof code !== 'string') {
      throw new Error('Invalid coupon normalization result');
    }

    var couponStatus = {
      valid: false,
      error: ''
    };

    if (code) {
      if (
        !coupons ||
        typeof coupons.validate !== 'function'
      ) {
        throw new Error('Coupon validation is not configured');
      }

      var validated = coupons.validate(code, subtotal);

      if (!isPlainObject(validated)) {
        throw new Error('Coupon module returned an invalid result');
      }

      couponStatus = validated;
    }

    var applicableCoupon = couponStatus.valid
      ? code
      : '';

    var totals = pricing.computeTotals(
      resolved,
      applicableCoupon
    );

    if (!isPlainObject(totals)) {
      throw new Error('Pricing module returned invalid totals');
    }

    return res.json({
      totals: totals,
      couponStatus: couponStatus
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/export
 *
 * Exports the database after validating the admin key.
 */
router.get('/admin/export', function (req, res, next) {
  try {
    var providedKey = (
      req.query &&
      typeof req.query.key === 'string'
    )
      ? req.query.key
      : '';

    var expectedKey = (
      config &&
      typeof config.adminKey === 'string'
    )
      ? config.adminKey
      : '';

    if (!isValidAdminKey(providedKey, expectedKey)) {
      return res.sendStatus(403);
    }

    var db = readDatabase();

    return res.json(db);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;

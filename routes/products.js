
'use strict';

var express = require('express');
var store = require('../lib/store');
var inventory = require('../lib/inventory');
var tax = require('../lib/tax');
var coupons = require('../lib/coupons');

var router = express.Router();

function toSafeNumber(value, fallback) {
  if (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && !value.trim())
  ) {
    return fallback;
  }

  if (
    typeof value !== 'number' &&
    typeof value !== 'string'
  ) {
    return fallback;
  }

  var num = Number(
    typeof value === 'string' ? value.trim() : value
  );

  return Number.isFinite(num) ? num : fallback;
}

function toSafeText(value, fallback) {
  if (value === null || value === undefined) {
    return fallback;
  }

  var text = String(value).trim();

  return text || fallback;
}

function isPlainObject(value) {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value);
}

// --------------------------------------------------
// GET /products
// List products with category and search filters.
// --------------------------------------------------

router.get('/products', function (req, res, next) {
  try {
    var db = store.read();

    if (!isPlainObject(db)) {
      return res.status(500).json({
        error: 'Invalid database'
      });
    }

    var query = req.query || {};

    if (
      query.category !== undefined &&
      typeof query.category !== 'string'
    ) {
      return res.status(400).json({
        error: 'Invalid category parameter'
      });
    }

    if (
      query.search !== undefined &&
      typeof query.search !== 'string'
    ) {
      return res.status(400).json({
        error: 'Invalid search parameter'
      });
    }

    var category = toSafeText(query.category, '');
    var search = toSafeText(query.search, '').toLowerCase();

    var rawProducts = Array.isArray(db.products)
      ? db.products
      : [];

    var list = rawProducts
      .filter(function (product) {
        return isPlainObject(product);
      })
      .map(function (product) {
        var stock = toSafeNumber(product.stock, 0);
        var reserved = toSafeNumber(product.reserved, 0);

        // Avoid negative or impossible inventory values.
        if (stock < 0) {
          stock = 0;
        }

        if (reserved < 0) {
          reserved = 0;
        }

        var fallbackSellable = Math.max(
          0,
          stock - reserved
        );

        var sellable = fallbackSellable;

        if (
          inventory &&
          typeof inventory.getSellableStock === 'function'
        ) {
          sellable = toSafeNumber(
            inventory.getSellableStock(product),
            fallbackSellable
          );

          sellable = Math.max(0, sellable);
        }

        var gstPercent = 0;

        if (
          tax &&
          typeof tax.getSlabPercent === 'function'
        ) {
          gstPercent = toSafeNumber(
            tax.getSlabPercent(product),
            0
          );
        }

        var price = toSafeNumber(product.price, 0);

        if (price < 0) {
          price = 0;
        }

        var reorderLevel = toSafeNumber(
          product.reorderLevel,
          10
        );

        if (reorderLevel < 0) {
          reorderLevel = 10;
        }

        return {
          id: product.id,

          sku: toSafeText(
            product.sku,
            'SKU-' + product.id
          ),

          name: toSafeText(
            product.name,
            'Unnamed Product'
          ),

          category: toSafeText(
            product.category,
            'General'
          ),

          unit: toSafeText(
            product.unit,
            'unit'
          ),

          hsn: toSafeText(
            product.hsn,
            ''
          ),

          gstPercent: gstPercent,
          gstRate: gstPercent,

          price: price,
          stock: stock,
          reserved: reserved,
          sellable: sellable,
          reorderLevel: reorderLevel
        };
      });

    // Category filtering.
    if (category && category.toLowerCase() !== 'all') {
      var targetCategory = category.toLowerCase();

      list = list.filter(function (product) {
        return product.category.toLowerCase() === targetCategory;
      });
    }

    // Search by name, SKU, or HSN.
    if (search) {
      list = list.filter(function (product) {
        return product.name.toLowerCase().indexOf(search) !== -1 ||
          product.sku.toLowerCase().indexOf(search) !== -1 ||
          product.hsn.toLowerCase().indexOf(search) !== -1;
      });
    }

    return res.json(list);
  } catch (err) {
    return next(err);
  }
});

// --------------------------------------------------
// GET /coupons
// List active coupons.
// --------------------------------------------------

router.get('/coupons', function (req, res, next) {
  try {
    if (!coupons || typeof coupons.listActive !== 'function') {
      throw new Error('Coupon module is not configured correctly');
    }

    var activeCoupons = coupons.listActive();

    if (!Array.isArray(activeCoupons)) {
      throw new Error('Invalid coupon list returned by coupons module');
    }

    return res.json(activeCoupons);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;

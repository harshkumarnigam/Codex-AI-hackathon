
'use strict';

var express = require('express');
var store = require('../lib/store');
var inventory = require('../lib/inventory');
var pricing = require('../lib/pricing');
var coupons = require('../lib/coupons');
var orders = require('../lib/orders');
var ledger = require('../lib/ledger');

var router = express.Router();

var ALLOWED_PAYMENT_MODES = ['cash', 'upi', 'khata'];
var ALLOWED_ORDER_STATUSES = ['completed', 'pending'];
var MAX_REASON_LENGTH = 500;

function isPlainObject(value) {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value);
}

function isValidDatabase(db) {
  return isPlainObject(db);
}

function parseQuantity(value) {
  if (typeof value === 'string') {
    value = value.trim();

    if (!/^\d+$/.test(value)) {
      return null;
    }

    value = Number(value);
  }

  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    return null;
  }

  return value;
}

function parseCustomerId(value) {
  if (value === undefined || value === null || value === '') {
    return {
      valid: true,
      value: null
    };
  }

  if (
    typeof value !== 'string' &&
    typeof value !== 'number'
  ) {
    return {
      valid: false,
      value: null
    };
  }

  var id = String(value).trim();

  if (!id) {
    return {
      valid: true,
      value: null
    };
  }

  return {
    valid: true,
    value: id
  };
}

function isValidMoney(value) {
  var amount = Number(value);

  return Number.isFinite(amount) && amount >= 0;
}

function getString(value, fallback) {
  return typeof value === 'string'
    ? value.trim()
    : fallback;
}

// --------------------------------------------------
// GET /orders
// List orders.
// --------------------------------------------------

router.get('/orders', function (req, res, next) {
  try {
    var db = store.read();

    if (!isValidDatabase(db)) {
      return res.status(500).json({
        error: 'Invalid database'
      });
    }

    var query = req.query || {};

    var filters = {
      status: getString(query.status, 'all') || 'all',
      search: getString(query.search, ''),
      from: getString(query.from, ''),
      to: getString(query.to, '')
    };

    var result = orders.list(db, filters);

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// --------------------------------------------------
// GET /orders/:id
// Get one order.
// --------------------------------------------------

router.get('/orders/:id', function (req, res, next) {
  try {
    var orderId = req.params && req.params.id != null
      ? String(req.params.id).trim()
      : '';

    if (!orderId) {
      return res.status(400).json({
        error: 'Order ID is required'
      });
    }

    var db = store.read();

    if (!isValidDatabase(db)) {
      return res.status(500).json({
        error: 'Invalid database'
      });
    }

    var order = orders.get(db, orderId);

    if (!order) {
      return res.status(404).json({
        error: 'Order not found'
      });
    }

    return res.json(order);
  } catch (err) {
    return next(err);
  }
});

// --------------------------------------------------
// POST /orders
// Create a new order.
// --------------------------------------------------

router.post('/orders', function (req, res, next) {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        error: 'Invalid request payload'
      });
    }

    var body = req.body;

    if (!Array.isArray(body.items) || body.items.length === 0) {
      return res.status(400).json({
        error: 'Pick at least one item to place an order'
      });
    }

    // Validate payment mode.
    var paymentMode = 'cash';

    if (
      body.paymentMode !== undefined &&
      body.paymentMode !== null &&
      body.paymentMode !== ''
    ) {
      if (typeof body.paymentMode !== 'string') {
        return res.status(400).json({
          error: 'Invalid payment mode'
        });
      }

      paymentMode = body.paymentMode.trim().toLowerCase();

      if (ALLOWED_PAYMENT_MODES.indexOf(paymentMode) === -1) {
        return res.status(400).json({
          error: 'Unsupported payment mode. Allowed: ' +
            ALLOWED_PAYMENT_MODES.join(', ')
        });
      }
    }

    // Validate order status.
    var orderStatus = 'completed';

    if (
      body.status !== undefined &&
      body.status !== null &&
      body.status !== ''
    ) {
      if (typeof body.status !== 'string') {
        return res.status(400).json({
          error: 'Invalid fulfillment status'
        });
      }

      orderStatus = body.status.trim().toLowerCase();

      if (ALLOWED_ORDER_STATUSES.indexOf(orderStatus) === -1) {
        return res.status(400).json({
          error: 'Invalid fulfillment status. Allowed: ' +
            ALLOWED_ORDER_STATUSES.join(', ')
        });
      }
    }

    // Read and validate database.
    var db = store.read();

    if (!isValidDatabase(db)) {
      return res.status(500).json({
        error: 'Invalid database'
      });
    }

    if (!Array.isArray(db.products)) {
      throw new Error('Invalid product inventory');
    }

    // Consolidate duplicate product IDs.
    var aggregatedByKey = Object.create(null);
    var orderedKeys = [];

    for (var i = 0; i < body.items.length; i++) {
      var rawItem = body.items[i];

      if (!isPlainObject(rawItem)) {
        return res.status(400).json({
          error: 'Invalid item entry at index ' + i
        });
      }

      var rawItemId = rawItem.id != null
        ? rawItem.id
        : rawItem.productId;

      if (
        rawItemId === undefined ||
        rawItemId === null ||
        String(rawItemId).trim() === ''
      ) {
        return res.status(400).json({
          error: 'Missing product ID at item index ' + i
        });
      }

      if (
        typeof rawItemId !== 'string' &&
        typeof rawItemId !== 'number'
      ) {
        return res.status(400).json({
          error: 'Invalid product ID at item index ' + i
        });
      }

      var quantity = parseQuantity(rawItem.qty);

      if (quantity === null) {
        return res.status(400).json({
          error: 'Invalid quantity at item index ' + i
        });
      }

      var product = inventory.find(db.products, rawItemId);

      if (!product) {
        return res.status(400).json({
          error: 'Unknown product ID ' + rawItemId
        });
      }

      var productPrice = Number(product.price);

      if (!Number.isFinite(productPrice) || productPrice < 0) {
        throw new Error(
          'Invalid price for product ' + product.id
        );
      }

      var key = String(product.id);

      if (!aggregatedByKey[key]) {
        var resolvedGstRate =
          product.gstRate !== undefined &&
          product.gstRate !== null &&
          product.gstRate !== ''
            ? product.gstRate
            : (
                product.gstPercent !== undefined &&
                product.gstPercent !== null
                  ? product.gstPercent
                  : undefined
              );

        var lineItem = {
          id: product.id,
          productId: product.id,
          sku: product.sku || '',
          name: product.name || 'Unnamed Item',
          hsn: product.hsn || '',
          price: productPrice,
          qty: quantity
        };

        if (resolvedGstRate !== undefined) {
          lineItem.gstRate = resolvedGstRate;
        }

        aggregatedByKey[key] = lineItem;
        orderedKeys.push(key);
      } else {
        var newQuantity =
          aggregatedByKey[key].qty + quantity;

        if (!Number.isSafeInteger(newQuantity)) {
          return res.status(400).json({
            error: 'Total quantity is too large for product ' +
              (product.name || product.id)
          });
        }

        aggregatedByKey[key].qty = newQuantity;
      }
    }

    var items = orderedKeys.map(function (key) {
      return aggregatedByKey[key];
    });

    // Check stock.
    var stock = inventory.check(db.products, items);

    if (!stock || !stock.ok) {
      return res.status(409).json({
        error: stock && stock.msg
          ? stock.msg
          : 'Insufficient stock to fulfill order'
      });
    }

    // Calculate subtotal.
    var subtotal = pricing.subtotal(items);

    if (!isValidMoney(subtotal)) {
      throw new Error('Invalid subtotal returned by pricing module');
    }

    // Normalize and validate coupon.
    var rawCoupon = '';

    if (
      body.coupon !== undefined &&
      body.coupon !== null &&
      body.coupon !== ''
    ) {
      if (typeof body.coupon !== 'string') {
        return res.status(400).json({
          error: 'Coupon code must be a string'
        });
      }

      if (
        !coupons ||
        typeof coupons.normalizeCode !== 'function' ||
        typeof coupons.validate !== 'function'
      ) {
        throw new Error('Coupon module is not configured correctly');
      }

      rawCoupon = coupons.normalizeCode(body.coupon);

      if (rawCoupon) {
        var couponResult = coupons.validate(
          rawCoupon,
          subtotal
        );

        if (!couponResult || !couponResult.valid) {
          return res.status(400).json({
            error: couponResult && couponResult.error
              ? couponResult.error
              : 'Invalid coupon code'
          });
        }
      }
    }

    // Calculate final totals.
    var totals = pricing.computeTotals(items, rawCoupon);

    if (
      !isPlainObject(totals) ||
      !isValidMoney(totals.subtotal) ||
      !isValidMoney(totals.discount) ||
      !isValidMoney(totals.tax) ||
      !isValidMoney(totals.total)
    ) {
      throw new Error('Invalid totals returned by pricing module');
    }

    if (Number(totals.discount) > Number(totals.subtotal)) {
      throw new Error('Discount cannot exceed subtotal');
    }

    // Validate customer name.
    if (
      body.customer !== undefined &&
      body.customer !== null &&
      typeof body.customer !== 'string'
    ) {
      return res.status(400).json({
        error: 'Invalid customer name'
      });
    }

    var customerName =
      getString(body.customer, '') || 'Walk-in';

    // Validate customer ID.
    var customerIdResult = parseCustomerId(body.customerId);

    if (!customerIdResult.valid) {
      return res.status(400).json({
        error: 'Invalid customer ID'
      });
    }

    var customerId = customerIdResult.value;
    var hasCustomerId = customerId !== null;

    if (hasCustomerId) {
      var customer = ledger.findCustomer(db, customerId);

      if (!customer) {
        return res.status(404).json({
          error: 'Selected customer account not found'
        });
      }

      customerId = customer.id;
      customerName = customer.name || customerName;
    }

    // Khata orders require a registered customer.
    if (paymentMode === 'khata') {
      if (!hasCustomerId) {
        return res.status(400).json({
          error: 'Select a registered Khata customer account for credit billing'
        });
      }

      var khataResult = ledger.chargeOrderToKhata(
        db,
        customerId,
        totals.total
      );

      if (!khataResult || !khataResult.ok) {
        return res.status(409).json({
          error: khataResult && khataResult.error
            ? khataResult.error
            : 'Khata credit check failed'
        });
      }
    }

    // Reserve inventory.
    inventory.reserve(db.products, items);

    // Create order.
    var order = orders.add(db, {
      customer: customerName,
      customerId: customerId,
      paymentMode: paymentMode,
      status: orderStatus,
      items: items,
      coupon: rawCoupon,
      subtotal: totals.subtotal,
      discount: totals.discount,
      tax: totals.tax,
      total: totals.total
    });

    if (
      !order ||
      order.id === undefined ||
      order.id === null
    ) {
      throw new Error('Order creation failed');
    }

    var orderTotal = Number(order.total);

    if (!Number.isFinite(orderTotal)) {
      throw new Error('Invalid order total returned by orders module');
    }

    // Audit and persist.
    store.appendAudit(
      db,
      'ORDER_CREATED',
      'Order #' + order.id +
        ' (' + customerName + ') ₹' +
        orderTotal.toFixed(2)
    );

    store.write(db);

    return res.status(201).json(order);
  } catch (err) {
    return next(err);
  }
});

// --------------------------------------------------
// POST /orders/:id/cancel
// Cancel an existing order.
// --------------------------------------------------

router.post('/orders/:id/cancel', function (req, res, next) {
  try {
    var orderId = req.params && req.params.id != null
      ? String(req.params.id).trim()
      : '';

    if (!orderId) {
      return res.status(400).json({
        error: 'Order ID is required'
      });
    }

    var body = isPlainObject(req.body)
      ? req.body
      : {};

    var reason = 'Cancelled from order desk';

    if (body.reason !== undefined && body.reason !== null) {
      if (typeof body.reason !== 'string') {
        return res.status(400).json({
          error: 'Cancellation reason must be text'
        });
      }

      reason = body.reason.trim() || reason;

      if (reason.length > MAX_REASON_LENGTH) {
        return res.status(400).json({
          error: 'Cancellation reason cannot exceed ' +
            MAX_REASON_LENGTH + ' characters'
        });
      }
    }

    var db = store.read();

    if (!isValidDatabase(db)) {
      return res.status(500).json({
        error: 'Invalid database'
      });
    }

    var result = orders.cancel(
      db,
      orderId,
      reason
    );

    if (!result || !result.ok) {
      var errorMessage = result && result.error
        ? result.error
        : 'Failed to cancel order';

      var statusCode = /not found/i.test(errorMessage)
        ? 404
        : 409;

      return res.status(statusCode).json({
        error: errorMessage
      });
    }

    if (!result.order) {
      throw new Error('Invalid cancellation result from orders module');
    }

    store.appendAudit(
      db,
      'ORDER_CANCELLED',
      'Order #' + result.order.id + ' cancelled'
    );

    store.write(db);

    return res.json(result.order);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;

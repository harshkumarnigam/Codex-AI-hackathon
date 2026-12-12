
'use strict';

var dates = require('./dates');
var inventory = require('./inventory');
var ledger = require('./ledger');

function isValidDb(db) {
  return !!db && typeof db === 'object' && !Array.isArray(db);
}

function isBlank(value) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '')
  );
}

function toMoney(value, defaultValue) {
  if (isBlank(value)) {
    return defaultValue === undefined ? 0 : defaultValue;
  }

  if (typeof value === 'boolean') {
    throw new TypeError('Invalid monetary amount');
  }

  var num = Number(
    typeof value === 'string' ? value.trim() : value
  );

  if (!Number.isFinite(num) || num < 0) {
    throw new TypeError('Invalid monetary amount');
  }

  var paise = Math.round((num + 1e-9) * 100);

  if (!Number.isSafeInteger(paise)) {
    throw new TypeError('Monetary amount is too large');
  }

  return paise / 100;
}

function getNextOrderId(db) {
  var nextId = Number(db.nextOrderId);
  var maxId = 0;

  if (Array.isArray(db.orders)) {
    for (var i = 0; i < db.orders.length; i++) {
      var existing = db.orders[i];

      if (!existing || typeof existing !== 'object') {
        continue;
      }

      var id = Number(existing.id);

      if (Number.isSafeInteger(id) && id > maxId) {
        maxId = id;
      }
    }
  }

  if (
    !Number.isSafeInteger(nextId) ||
    nextId <= maxId ||
    nextId < 1
  ) {
    nextId = maxId + 1;
  }

  if (
    !Number.isSafeInteger(nextId) ||
    nextId < 1 ||
    nextId >= Number.MAX_SAFE_INTEGER
  ) {
    throw new Error('Order ID limit reached');
  }

  return nextId;
}

function normalizeDate(value) {
  if (!value) {
    return '';
  }

  try {
    var key = dates.normalizeDateKey(value);
    return key ? String(key) : '';
  } catch (error) {
    return '';
  }
}

function getItemLookupKey(item) {
  if (!item || typeof item !== 'object') {
    return null;
  }

  if (!isBlank(item.productId)) {
    return {
      field: 'id',
      value: String(item.productId).trim()
    };
  }

  if (!isBlank(item.id)) {
    return {
      field: 'id',
      value: String(item.id).trim()
    };
  }

  if (!isBlank(item.sku)) {
    return {
      field: 'sku',
      value: String(item.sku).trim()
    };
  }

  return null;
}

function findProductForItem(products, item) {
  if (!Array.isArray(products)) {
    return null;
  }

  var lookup = getItemLookupKey(item);

  if (!lookup) {
    return null;
  }

  for (var i = 0; i < products.length; i++) {
    var product = products[i];

    if (!product || typeof product !== 'object') {
      continue;
    }

    if (
      lookup.field === 'id' &&
      !isBlank(product.id) &&
      String(product.id).trim() === lookup.value
    ) {
      return product;
    }

    if (
      lookup.field === 'sku' &&
      !isBlank(product.sku) &&
      String(product.sku).trim() === lookup.value
    ) {
      return product;
    }
  }

  return null;
}

function getItemQuantity(item) {
  if (
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item) ||
    isBlank(item.qty) ||
    typeof item.qty === 'boolean'
  ) {
    throw new Error('Invalid item quantity in order');
  }

  var qty = Number(item.qty);

  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Invalid item quantity in order');
  }

  return qty;
}

// Combine quantities for repeated product IDs or SKUs.
function getCombinedItemQuantities(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Order has no valid inventory items');
  }

  var groups = [];

  for (var i = 0; i < items.length; i++) {
    var item = items[i];

    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      throw new Error('Invalid item in order');
    }

    var lookup = getItemLookupKey(item);

    if (!lookup) {
      throw new Error(
        'Order item is missing product identifier; inventory release cannot be verified'
      );
    }

    var qty = getItemQuantity(item);
    var group = null;

    for (var j = 0; j < groups.length; j++) {
      if (
        groups[j].lookup.field === lookup.field &&
        groups[j].lookup.value === lookup.value
      ) {
        group = groups[j];
        break;
      }
    }

    if (group) {
      group.qty += qty;

      if (!Number.isFinite(group.qty)) {
        throw new Error('Combined product quantity is too large');
      }
    } else {
      groups.push({
        lookup: lookup,
        qty: qty
      });
    }
  }

  return groups;
}

function getReserved(product) {
  var value = isBlank(product.reserved)
    ? 0
    : Number(product.reserved);

  if (!Number.isFinite(value) || value < 0) {
    throw new Error('Invalid reserved inventory quantity');
  }

  return value;
}

function getStock(product) {
  var value = isBlank(product.stock)
    ? 0
    : Number(product.stock);

  if (!Number.isFinite(value) || value < 0) {
    throw new Error('Invalid product stock quantity');
  }

  return value;
}

// Prepare and validate inventory changes without mutating the real DB.
function prepareInventoryRelease(db, order) {
  if (!Array.isArray(db.products)) {
    throw new Error('Products list is missing');
  }

  var groups = getCombinedItemQuantities(order.items);

  var stagedProducts = db.products.map(function (product) {
    return product && typeof product === 'object'
      ? Object.assign({}, product)
      : product;
  });

  var expected = [];

  // Validate all products before calling inventory.release.
  for (var i = 0; i < groups.length; i++) {
    var group = groups[i];

    var stagedProduct = findProductForItem(
      stagedProducts,
      group.lookup.field === 'id'
        ? { productId: group.lookup.value }
        : { sku: group.lookup.value }
    );

    if (!stagedProduct) {
      throw new Error(
        'Product not found for inventory release: ' +
        group.lookup.value
      );
    }

    var originalProduct = findProductForItem(
      db.products,
      group.lookup.field === 'id'
        ? { productId: group.lookup.value }
        : { sku: group.lookup.value }
    );

    if (!originalProduct) {
      throw new Error(
        'Original product not found: ' + group.lookup.value
      );
    }

    var beforeReserved = getReserved(originalProduct);
    var beforeStock = getStock(originalProduct);

    if (beforeReserved < group.qty) {
      throw new Error(
        'Insufficient reserved quantity for product: ' +
        group.lookup.value
      );
    }

    expected.push({
      lookup: group.lookup,
      stock: beforeStock,
      reserved: beforeReserved - group.qty
    });
  }

  // Apply release to the staged copy.
  inventory.release(stagedProducts, order.items);

  // Verify that the expected reservations were released.
  for (var j = 0; j < expected.length; j++) {
    var expectedProduct = expected[j];

    var actualProduct = findProductForItem(
      stagedProducts,
      expectedProduct.lookup.field === 'id'
        ? { productId: expectedProduct.lookup.value }
        : { sku: expectedProduct.lookup.value }
    );

    if (!actualProduct) {
      throw new Error(
        'Product disappeared during inventory release: ' +
        expectedProduct.lookup.value
      );
    }

    var actualStock = getStock(actualProduct);
    var actualReserved = getReserved(actualProduct);

    if (
      Math.abs(actualReserved - expectedProduct.reserved) > 0.000001
    ) {
      throw new Error(
        'Inventory release did not correctly update reserved quantity for product: ' +
        expectedProduct.lookup.value
      );
    }

    // This module assumes releasing a reservation does not change stock.
    if (Math.abs(actualStock - expectedProduct.stock) > 0.000001) {
      throw new Error(
        'Inventory release unexpectedly changed stock for product: ' +
        expectedProduct.lookup.value
      );
    }
  }

  return stagedProducts;
}

// Commit staged inventory changes while retaining existing product objects.
function commitInventory(db, stagedProducts) {
  if (
    !Array.isArray(db.products) ||
    !Array.isArray(stagedProducts) ||
    db.products.length !== stagedProducts.length
  ) {
    throw new Error('Inventory changed during cancellation');
  }

  for (var i = 0; i < db.products.length; i++) {
    var original = db.products[i];
    var staged = stagedProducts[i];

    if (
      !original ||
      !staged ||
      typeof original !== 'object' ||
      typeof staged !== 'object'
    ) {
      continue;
    }

    Object.keys(staged).forEach(function (key) {
      original[key] = staged[key];
    });
  }
}

// Stage a Khata reversal on a copy of the customer data.
function prepareKhataReversal(db, order, orderTotal) {
  if (!Array.isArray(db.customers)) {
    return {
      ok: false,
      error: 'Customer list is missing'
    };
  }

  var stagedCustomers = db.customers.map(function (customer) {
    return customer && typeof customer === 'object'
      ? Object.assign({}, customer)
      : customer;
  });

  var stagedDb = Object.assign({}, db, {
    customers: stagedCustomers
  });

  var result = ledger.reverseOrderDebit(
    stagedDb,
    order.customerId,
    orderTotal
  );

  if (!result || result.ok !== true) {
    return {
      ok: false,
      error:
        result && result.error
          ? result.error
          : 'Failed to reverse Khata debit'
    };
  }

  var originalCustomer = null;
  var stagedCustomer = null;

  for (var i = 0; i < db.customers.length; i++) {
    var customer = db.customers[i];

    if (
      customer &&
      customer.id !== null &&
      customer.id !== undefined &&
      String(customer.id).trim() ===
        String(order.customerId).trim()
    ) {
      originalCustomer = customer;
      stagedCustomer = stagedCustomers[i];
      break;
    }
  }

  if (!originalCustomer || !stagedCustomer) {
    return {
      ok: false,
      error: 'Customer account not found for Khata reversal'
    };
  }

  return {
    ok: true,
    originalCustomer: originalCustomer,
    stagedCustomer: stagedCustomer
  };
}

// Add a new order.
exports.add = function (db, orderData) {
  if (!isValidDb(db)) {
    throw new TypeError('Invalid database');
  }

  if (
    !orderData ||
    typeof orderData !== 'object' ||
    Array.isArray(orderData)
  ) {
    throw new TypeError('Invalid order data');
  }

  if (
    orderData.items !== undefined &&
    !Array.isArray(orderData.items)
  ) {
    throw new TypeError('Order items must be an array');
  }

  var rawItems = orderData.items || [];

  var clonedItems = rawItems.map(function (item) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      throw new TypeError('Invalid order item');
    }

    return Object.assign({}, item);
  });

  // Validate all monetary fields before changing the database.
  var subtotal = toMoney(orderData.subtotal);
  var discount = toMoney(orderData.discount);
  var tax = toMoney(orderData.tax);
  var total = toMoney(orderData.total);

  var orderId = getNextOrderId(db);

  var customerName =
    typeof orderData.customer === 'string' &&
    orderData.customer.trim()
      ? orderData.customer.trim()
      : 'Walk-in';

  var paymentMode =
    typeof orderData.paymentMode === 'string' &&
    orderData.paymentMode.trim()
      ? orderData.paymentMode.trim().toLowerCase()
      : 'cash';

  var status =
    typeof orderData.status === 'string' &&
    orderData.status.trim()
      ? orderData.status.trim().toLowerCase()
      : 'completed';

  var coupon =
    typeof orderData.coupon === 'string'
      ? orderData.coupon.trim()
      : '';

  var orderDate = orderData.date || dates.today();

  var order = {
    id: orderId,
    date: orderDate,
    customer: customerName,
    customerId: isBlank(orderData.customerId)
      ? null
      : orderData.customerId,
    paymentMode: paymentMode,
    status: status,
    items: clonedItems,
    coupon: coupon,
    subtotal: subtotal,
    discount: discount,
    tax: tax,
    total: total
  };

  // Commit after all validation succeeds.
  var orders = Array.isArray(db.orders)
    ? db.orders
    : [];

  orders.push(order);

  db.orders = orders;
  db.nextOrderId = orderId + 1;

  return order;
};

// Get an order by ID.
exports.get = function (db, id) {
  if (
    !isValidDb(db) ||
    !Array.isArray(db.orders) ||
    isBlank(id)
  ) {
    return null;
  }

  var target = String(id).trim();

  for (var i = 0; i < db.orders.length; i++) {
    var order = db.orders[i];

    if (
      order &&
      !isBlank(order.id) &&
      String(order.id).trim() === target
    ) {
      return order;
    }
  }

  return null;
};

// Cancel an order.
exports.cancel = function (db, id, reason) {
  if (!isValidDb(db) || !Array.isArray(db.orders)) {
    return {
      ok: false,
      error: 'Invalid database or orders list'
    };
  }

  var order = exports.get(db, id);

  if (!order) {
    return {
      ok: false,
      error: 'Order not found'
    };
  }

  if (
    String(order.status || '')
      .trim()
      .toLowerCase() === 'cancelled'
  ) {
    return {
      ok: false,
      error: 'Order #' + order.id + ' is already cancelled'
    };
  }

  var stagedProducts;

  try {
    stagedProducts = prepareInventoryRelease(db, order);
  } catch (error) {
    return {
      ok: false,
      error: 'Inventory cancellation failed: ' + error.message
    };
  }

  var paymentMode = String(order.paymentMode || '')
    .trim()
    .toLowerCase();

  var stagedReversal = null;

  if (
    paymentMode === 'khata' &&
    !isBlank(order.customerId)
  ) {
    var orderTotal;

    try {
      orderTotal = toMoney(order.total);
    } catch (error) {
      return {
        ok: false,
        error: 'Invalid order total; Khata debit cannot be reversed'
      };
    }

    if (orderTotal > 0) {
      stagedReversal = prepareKhataReversal(
        db,
        order,
        orderTotal
      );

      if (!stagedReversal || stagedReversal.ok !== true) {
        return {
          ok: false,
          error:
            stagedReversal && stagedReversal.error
              ? stagedReversal.error
              : 'Failed to reverse Khata debit'
        };
      }
    }
  }

  var cancelledAt;
  var cancelReason =
    typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Cancelled by operator';

  try {
    cancelledAt = dates.today();
  } catch (error) {
    return {
      ok: false,
      error: 'Unable to create cancellation date'
    };
  }

  // Commit staged inventory.
  try {
    commitInventory(db, stagedProducts);
  } catch (error) {
    return {
      ok: false,
      error: 'Unable to commit inventory cancellation: ' +
        error.message
    };
  }

  // Apply the previously validated Khata reversal.
  if (stagedReversal) {
    stagedReversal.originalCustomer.totalBilled =
      stagedReversal.stagedCustomer.totalBilled;

    stagedReversal.originalCustomer.balance =
      stagedReversal.stagedCustomer.balance;
  }

  order.status = 'cancelled';
  order.cancelledAt = cancelledAt;
  order.cancelReason = cancelReason;

  return {
    ok: true,
    order: order
  };
};

// List orders with optional search, status and date filters.
exports.list = function (db, filters) {
  if (!isValidDb(db) || !Array.isArray(db.orders)) {
    return [];
  }

  var opts =
    filters &&
    typeof filters === 'object' &&
    !Array.isArray(filters)
      ? filters
      : {};

  var list = db.orders.filter(function (order) {
    return (
      order &&
      typeof order === 'object' &&
      !Array.isArray(order)
    );
  });

  // Status filter.
  if (opts.status && opts.status !== 'all') {
    var targetStatus = String(opts.status)
      .toLowerCase()
      .trim();

    list = list.filter(function (order) {
      return String(order.status || 'completed')
        .toLowerCase()
        .trim() === targetStatus;
    });
  }

  // Search filter.
  if (opts.search !== null && opts.search !== undefined) {
    var query = String(opts.search).toLowerCase().trim();

    if (query) {
      list = list.filter(function (order) {
        var idMatch =
          String(order.id == null ? '' : order.id)
            .toLowerCase()
            .indexOf(query) !== -1;

        var customerMatch =
          String(order.customer || 'Walk-in')
            .toLowerCase()
            .indexOf(query) !== -1;

        var couponMatch =
          String(order.coupon || '')
            .toLowerCase()
            .indexOf(query) !== -1;

        return idMatch || customerMatch || couponMatch;
      });
    }
  }

  // Date filters.
  var fromKey = opts.from ? normalizeDate(opts.from) : '';
  var toKey = opts.to ? normalizeDate(opts.to) : '';

  if (opts.from && !fromKey) {
    return [];
  }

  if (opts.to && !toKey) {
    return [];
  }

  if (fromKey && toKey && fromKey > toKey) {
    return [];
  }

  if (fromKey) {
    list = list.filter(function (order) {
      var key = normalizeDate(order.date);
      return key !== '' && key >= fromKey;
    });
  }

  if (toKey) {
    list = list.filter(function (order) {
      var key = normalizeDate(order.date);
      return key !== '' && key <= toKey;
    });
  }

  // Newest first, then highest order ID.
  return list.sort(function (a, b) {
    var keyA = normalizeDate(a.date);
    var keyB = normalizeDate(b.date);

    if (keyA !== keyB) {
      return keyA < keyB ? 1 : -1;
    }

    var idA = Number(a.id);
    var idB = Number(b.id);

    if (
      Number.isFinite(idA) &&
      Number.isFinite(idB) &&
      idA !== idB
    ) {
      return idB > idA ? 1 : -1;
    }

    return String(b.id == null ? '' : b.id).localeCompare(
      String(a.id == null ? '' : a.id)
    );
  });
};

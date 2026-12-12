
'use strict';

/* -------------------- Application state -------------------- */

var allProducts = [];
var cartQuantities = {}; // productId -> qty
var activeCategory = 'all';
var customersList = [];
var previewSeq = 0;
var requestTimeout = 15000;

/* -------------------- General helpers -------------------- */

function byId(id) {
  return document.getElementById(id);
}

function escHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escAttrArg(value) {
  return escHtml(JSON.stringify(String(value == null ? '' : value)));
}

function toNumber(value, fallback) {
  var num = Number(value);
  return Number.isFinite(num) ? num : (fallback == null ? 0 : fallback);
}

function toSafeId(value) {
  if (value == null || String(value).trim() === '') return '';

  var id = String(value).trim();

  // Prevent path and inline-handler injection through IDs.
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return '';

  return id;
}

function toQty(value) {
  var num = Number(value);

  if (
    !Number.isFinite(num) ||
    num < 0 ||
    Math.floor(num) !== num
  ) {
    return 0;
  }

  return num;
}

function fmtMoney(value) {
  var val = toNumber(value, 0);
  return '₹' + val.toFixed(2);
}

function setText(id, value) {
  var el = byId(id);
  if (el) el.textContent = value == null ? '' : String(value);
}

function showMessage(id, type, message) {
  var el = byId(id);
  if (!el) return;

  el.className = type || '';
  el.textContent = message == null ? '' : String(message);
}

function getErrorMessage(res, fallback) {
  if (res && typeof res.error === 'string' && res.error.trim()) {
    return res.error;
  }

  return fallback || 'Request failed. Please try again.';
}

/* -------------------- HTTP helpers -------------------- */

function get(url, cb) {
  var x = new XMLHttpRequest();
  var completed = false;

  function finish(data, status) {
    if (completed) return;
    completed = true;

    if (typeof cb === 'function') {
      cb(data, status);
    }
  }

  x.open('GET', url, true);
  x.timeout = requestTimeout;

  x.onload = function () {
    var data = null;

    try {
      data = JSON.parse(x.responseText);
    } catch (e) {
      data = null;
    }

    finish(data, x.status);
  };

  x.onerror = function () {
    finish(null, 0);
  };

  x.ontimeout = function () {
    finish(null, 0);
  };

  x.onabort = function () {
    finish(null, 0);
  };

  try {
    x.send();
  } catch (e) {
    finish(null, 0);
  }
}

function post(url, data, cb) {
  var x = new XMLHttpRequest();
  var completed = false;

  function finish(status, parsed) {
    if (completed) return;
    completed = true;

    if (typeof cb === 'function') {
      cb(status, parsed);
    }
  }

  x.open('POST', url, true);
  x.setRequestHeader('Content-Type', 'application/json');
  x.timeout = requestTimeout;

  x.onload = function () {
    var parsed = {};

    try {
      parsed = JSON.parse(x.responseText);
    } catch (e) {
      parsed = {
        error: x.responseText || 'The server returned an invalid response.'
      };
    }

    finish(x.status, parsed);
  };

  x.onerror = function () {
    finish(0, {
      error: 'Network error: unable to reach server.'
    });
  };

  x.ontimeout = function () {
    finish(0, {
      error: 'Request timed out. Please try again.'
    });
  };

  x.onabort = function () {
    finish(0, {
      error: 'Request was cancelled.'
    });
  };

  try {
    x.send(JSON.stringify(data || {}));
  } catch (e) {
    finish(0, {
      error: 'Could not send the request.'
    });
  }
}

/* -------------------- Product helpers -------------------- */

function findProductById(productId) {
  var target = String(productId);

  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];

    if (p && String(p.id) === target) {
      return p;
    }
  }

  return null;
}

function getProductSellable(product) {
  if (!product) return 0;

  var sellable = product.sellable != null
    ? Number(product.sellable)
    : Number(product.stock || 0);

  if (!Number.isFinite(sellable) || sellable < 0) {
    return 0;
  }

  return Math.floor(sellable);
}

function clampQtyToStock(productId, qty) {
  var product = findProductById(productId);
  var quantity = toQty(qty);

  if (!product) return quantity;

  return Math.min(quantity, getProductSellable(product));
}

/* -------------------- Dashboard -------------------- */

function loadDashboardSummary() {
  get('/api/reports/dashboard', function (data, status) {
    if (
      status < 200 ||
      status >= 300 ||
      !data ||
      !data.summary
    ) {
      return;
    }

    var s = data.summary;
    var inv = s.inventory || {};

    var outOfStock = inv.outOfStockCount != null
      ? inv.outOfStockCount
      : (inv.outOfStock || 0);

    var lowStock = inv.lowStockCount != null
      ? inv.lowStockCount
      : (inv.lowStock || 0);

    setText('kpi-revenue', fmtMoney(s.grossRevenue));

    setText(
      'kpi-tax',
      'GST Collected: ' + fmtMoney(s.totalTaxCollected) +
      ' · Discounts: ' + fmtMoney(s.totalDiscountGiven)
    );

    setText(
      'kpi-orders',
      toNumber(s.totalOrders) + ' Orders'
    );

    setText(
      'kpi-orders-sub',
      toNumber(s.activeOrdersCount) + ' active · ' +
      toNumber(s.pendingCount) + ' pending · ' +
      toNumber(s.cancelledCount) + ' cancelled'
    );

    setText('kpi-khata', fmtMoney(s.totalKhataReceivable));

    setText(
      'kpi-stock',
      toNumber(inv.totalSkus) + ' SKUs'
    );

    setText(
      'kpi-stock-sub',
      toNumber(outOfStock) + ' out of stock · ' +
      toNumber(lowStock) + ' low stock'
    );

    setText('badge-orders', toNumber(s.totalOrders));

    var alertBtn = byId('recon-alert-btn');
    var alertText = byId('recon-alert-text');
    var badgeAudit = byId('badge-audit');

    var mismatchCount = toNumber(s.reconciliationMismatchCount);

    if (alertBtn && alertText && badgeAudit) {
      if (mismatchCount > 0) {
        alertBtn.className = 'alert-chip';

        alertText.textContent =
          mismatchCount + ' Invoice GST Mismatches (Δ ' +
          fmtMoney(s.reconciliationTotalDelta) + ')';

        badgeAudit.className = 'tab-badge warn';
        badgeAudit.textContent = String(mismatchCount);
      } else {
        alertBtn.className = 'alert-chip ok';
        alertText.textContent = 'Invoices & Ledger Balanced';

        badgeAudit.className = 'tab-badge ok';
        badgeAudit.textContent = 'OK';
      }
    }
  });
}

/* -------------------- Product catalog -------------------- */

function renderCatalogTable() {
  var searchEl = byId('pos-search');
  var search = searchEl
    ? searchEl.value.toLowerCase().trim()
    : '';

  var html = '';

  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];

    if (!p) continue;

    var productName = String(p.name || '');
    var sku = String(p.sku || '');
    var category = String(p.category || '');
    var hsn = String(p.hsn == null ? '' : p.hsn);

    if (
      activeCategory !== 'all' &&
      category !== activeCategory
    ) {
      continue;
    }

    if (search) {
      var match =
        productName.toLowerCase().indexOf(search) !== -1 ||
        sku.toLowerCase().indexOf(search) !== -1 ||
        hsn.toLowerCase().indexOf(search) !== -1;

      if (!match) continue;
    }

    var productId = toSafeId(p.id);

    if (!productId) continue;

    var sellable = getProductSellable(p);

    var curQty = clampQtyToStock(
      productId,
      cartQuantities[productId] || 0
    );

    cartQuantities[productId] = curQty;

    var stockBadge = '';

    if (sellable <= 0) {
      stockBadge =
        '<span class="stock-pill out">Out of Stock (0)</span>';
    } else if (sellable <= 2) {
      stockBadge =
        '<span class="stock-pill low">' +
        sellable + ' Left (Low)</span>';
    } else {
      stockBadge =
        '<span class="stock-pill in">' +
        sellable + ' Available</span>';
    }

    var reserved = toNumber(p.reserved);

    var reservedNote = reserved > 0
      ? '<div class="prod-cat">Physical: ' +
        escHtml(p.stock) + ' · Reserved: ' +
        escHtml(reserved) + '</div>'
      : '';

    var idArg = escAttrArg(productId);

    var maxAttr = ' max="' + sellable + '"';

    var disabledAttr = sellable <= 0
      ? ' disabled'
      : '';

    html +=
      '<tr>' +
        '<td>' +
          '<div>' +
            '<span class="sku-code">' + escHtml(sku) + '</span>' +
            '<span class="prod-name">' +
              escHtml(productName) +
            '</span>' +
          '</div>' +
          '<div class="prod-cat">' +
            escHtml(category) + ' · per ' +
            escHtml(p.unit || 'unit') +
          '</div>' +
        '</td>' +
        '<td>' +
          '<span class="hsn-badge">HSN ' +
            escHtml(hsn) +
          '</span>' +
          '<span class="gst-badge">' +
            escHtml(p.gstPercent != null ? p.gstPercent : p.gstRate) +
            '% GST' +
          '</span>' +
        '</td>' +
        '<td class="r"><strong>' +
          fmtMoney(p.price) +
        '</strong></td>' +
        '<td class="r">' +
          stockBadge + reservedNote +
        '</td>' +
        '<td class="c">' +
          '<div class="qty-stepper">' +
            '<button type="button" class="qty-btn"' +
              ' onclick="stepQty(' + idArg + ', -1)"' +
              disabledAttr + '>-</button>' +
            '<input type="number" min="0"' +
              maxAttr +
              ' step="1"' +
              ' value="' + curQty + '"' +
              ' id="qty-' + escHtml(productId) + '"' +
              ' onchange="onQtyInput(' + idArg + ', this.value)">' +
            '<button type="button" class="qty-btn"' +
              ' onclick="stepQty(' + idArg + ', 1)"' +
              disabledAttr + '>+</button>' +
          '</div>' +
        '</td>' +
      '</tr>';
  }

  if (!html) {
    html =
      '<tr><td colspan="5" class="c" style="padding:24px;color:#64748b">' +
      'No products match the current filter.' +
      '</td></tr>';
  }

  var table = document.querySelector('#products tbody');

  if (table) {
    table.innerHTML = html;
  }
}

window.stepQty = function (productId, delta) {
  productId = toSafeId(productId);

  if (!productId) return;

  var current = toQty(cartQuantities[productId] || 0);
  var change = Number(delta);

  if (
    !Number.isFinite(change) ||
    Math.floor(change) !== change
  ) {
    return;
  }

  var next = clampQtyToStock(
    productId,
    current + change
  );

  cartQuantities[productId] = next;

  var input = byId('qty-' + productId);

  if (input) {
    input.value = String(next);
  }

  updateCartPreview();
};

window.onQtyInput = function (productId, rawVal) {
  productId = toSafeId(productId);

  if (!productId) return;

  var raw = String(rawVal == null ? '' : rawVal).trim();

  var value = raw === '' ? 0 : Number(raw);

  if (
    !Number.isFinite(value) ||
    value < 0 ||
    Math.floor(value) !== value
  ) {
    value = 0;
  }

  value = clampQtyToStock(productId, value);

  cartQuantities[productId] = value;

  var input = byId('qty-' + productId);

  if (input) {
    input.value = String(value);
  }

  updateCartPreview();
};

/* -------------------- Cart -------------------- */

function getSelectedCartItems() {
  var items = [];

  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];

    if (!p) continue;

    var productId = toSafeId(p.id);

    if (!productId) continue;

    var qty = clampQtyToStock(
      productId,
      cartQuantities[productId] || 0
    );

    if (qty > 0) {
      items.push({
        id: p.id,
        sku: p.sku || '',
        hsn: p.hsn || '',
        gstRate: p.gstPercent != null
          ? p.gstPercent
          : p.gstRate,
        name: String(p.name || ''),
        price: toNumber(p.price),
        qty: qty
      });
    }
  }

  return items;
}

/* -------------------- Pricing preview -------------------- */

function updateCartPreview() {
  var items = getSelectedCartItems();

  var countEl = byId('cart-count');
  var listEl = byId('cart-items-list');
  var feedbackEl = byId('coupon-feedback');
  var couponEl = byId('coupon');

  var couponCode = couponEl
    ? couponEl.value.trim()
    : '';

  var reqId = ++previewSeq;

  var totalUnits = 0;

  for (var i = 0; i < items.length; i++) {
    totalUnits += items[i].qty;
  }

  if (countEl) {
    countEl.textContent =
      items.length + ' SKUs, ' + totalUnits + ' units';
  }

  if (!items.length) {
    if (listEl) {
      listEl.className = 'cart-items-empty';
      listEl.textContent =
        'No items selected yet. Adjust quantities in the catalog table.';
    }

    setText('preview-subtotal', '₹0.00');
    setText('preview-discount', '-₹0.00');
    setText('preview-tax', '₹0.00');
    setText('preview-total', '₹0.00');

    if (feedbackEl) {
      feedbackEl.className = 'field-hint';
      feedbackEl.textContent = '';
    }

    return;
  }

  var miniHtml = '';

  for (var j = 0; j < items.length; j++) {
    var item = items[j];

    miniHtml +=
      '<div class="cart-mini-item">' +
        '<span>' + escHtml(item.name) +
          ' &times; ' + item.qty +
        '</span>' +
        '<strong>' +
          fmtMoney(item.price * item.qty) +
        '</strong>' +
      '</div>';
  }

  if (listEl) {
    listEl.className = '';
    listEl.innerHTML = miniHtml;
  }

  post(
    '/api/pricing/preview',
    {
      items: items,
      coupon: couponCode
    },
    function (status, res) {
      // Prevent stale preview responses from replacing current totals.
      if (reqId !== previewSeq) return;

      if (
        status < 200 ||
        status >= 300 ||
        !res ||
        !res.totals
      ) {
        if (feedbackEl) {
          feedbackEl.className = 'field-hint err';
          feedbackEl.textContent = getErrorMessage(
            res,
            'Unable to calculate the cart preview.'
          );
        }

        return;
      }

      var totals = res.totals;

      setText(
        'preview-subtotal',
        fmtMoney(totals.subtotal)
      );

      setText(
        'preview-discount',
        '-' + fmtMoney(totals.discount)
      );

      setText(
        'preview-tax',
        fmtMoney(totals.tax)
      );

      setText(
        'preview-total',
        fmtMoney(totals.total)
      );

      if (!feedbackEl) return;

      if (couponCode && res.couponStatus) {
        if (res.couponStatus.valid) {
          feedbackEl.className = 'field-hint ok';
          feedbackEl.textContent =
            'Promo applied: saved ' +
            fmtMoney(totals.discount);
        } else {
          feedbackEl.className = 'field-hint err';
          feedbackEl.textContent =
            String(
              res.couponStatus.error ||
              'Invalid promo code.'
            );
        }
      } else {
        feedbackEl.className = 'field-hint';
        feedbackEl.textContent = '';
      }
    }
  );
}

/* -------------------- Load products -------------------- */

function loadProducts() {
  get('/api/products', function (data, status) {
    if (
      status < 200 ||
      status >= 300 ||
      !Array.isArray(data)
    ) {
      return;
    }

    allProducts = data;

    // Remove cart entries for products no longer available.
    var available = {};

    for (var i = 0; i < allProducts.length; i++) {
      var p = allProducts[i];

      if (p) {
        var id = toSafeId(p.id);
        if (id) available[id] = true;
      }
    }

    Object.keys(cartQuantities).forEach(function (id) {
      if (!available[id]) {
        delete cartQuantities[id];
      } else {
        cartQuantities[id] = clampQtyToStock(
          id,
          cartQuantities[id]
        );
      }
    });

    renderCatalogTable();
    renderInventoryAuditTable();
    updateCartPreview();
  });
}

/* -------------------- Customers and dropdowns -------------------- */

function loadCustomersDropdown() {
  get('/api/customers', function (data, status) {
    if (
      status < 200 ||
      status >= 300 ||
      !data ||
      !Array.isArray(data.customers)
    ) {
      return;
    }

    customersList = data.customers;

    var posSelect = byId('customer-select');
    var settleSelect = byId('settle-customer');

    var previousPos = posSelect ? posSelect.value : '';
    var previousSettle = settleSelect ? settleSelect.value : '';

    var posOptions =
      '<option value="">-- Walk-in / Custom Name --</option>';

    var settleOptions = '';

    for (var i = 0; i < customersList.length; i++) {
      var c = customersList[i];

      if (!c) continue;

      var id = toSafeId(c.id);

      if (!id) continue;

      posOptions +=
        '<option value="' + escHtml(id) + '">' +
          escHtml(c.name) + ' (' +
          escHtml(c.type) + ' · Due: ' +
          fmtMoney(c.balance) + ')' +
        '</option>';

      settleOptions +=
        '<option value="' + escHtml(id) + '">' +
          escHtml(c.name) + ' (Due: ' +
          fmtMoney(c.balance) + ')' +
        '</option>';
    }

    if (posSelect) {
      posSelect.innerHTML = posOptions;
      posSelect.value = previousPos;

      var walkinGroup = byId('walkin-name-group');

      if (walkinGroup) {
        walkinGroup.style.display =
          posSelect.value ? 'none' : '';
      }
    }

    if (settleSelect) {
      settleSelect.innerHTML = settleOptions;
      settleSelect.value = previousSettle;
    }

    renderKhataTable(
      data.customers,
      Array.isArray(data.settlements)
        ? data.settlements
        : []
    );
  });
}

/* -------------------- Orders -------------------- */

function loadOrders() {
  var searchEl = byId('orders-search');
  var statusEl = byId('orders-status');
  var fromEl = byId('orders-from');
  var toEl = byId('orders-to');

  var search = searchEl ? searchEl.value : '';
  var status = statusEl ? statusEl.value : 'all';
  var from = fromEl ? fromEl.value : '';
  var to = toEl ? toEl.value : '';

  var query =
    '?status=' + encodeURIComponent(status) +
    '&search=' + encodeURIComponent(search) +
    '&from=' + encodeURIComponent(from) +
    '&to=' + encodeURIComponent(to);

  get('/api/orders' + query, function (data, httpStatus) {
    if (
      httpStatus < 200 ||
      httpStatus >= 300 ||
      !Array.isArray(data)
    ) {
      return;
    }

    var html = '';

    for (var i = 0; i < data.length; i++) {
      var order = data[i];

      if (!order) continue;

      var orderId = toSafeId(order.id);

      var itemSummary = (
        Array.isArray(order.items)
          ? order.items
          : []
      ).map(function (item) {
        return escHtml(item.name) +
          ' (' + escHtml(item.qty) + ')';
      }).join(', ');

      var statusValue = String(
        order.status || 'completed'
      ).toLowerCase();

      var allowedStatuses = [
        'completed',
        'pending',
        'cancelled'
      ];

      if (allowedStatuses.indexOf(statusValue) === -1) {
        statusValue = 'pending';
      }

      var cancelButton =
        statusValue !== 'cancelled' && orderId
          ? ' <button type="button" class="btn btn-danger-outline"' +
            ' onclick="cancelOrder(' +
            escAttrArg(orderId) +
            ')">Cancel</button>'
          : '';

      var invoiceLink = orderId
        ? '<a class="btn-link" href="/orders/' +
          encodeURIComponent(orderId) +
          '/invoice" target="_blank" rel="noopener noreferrer">' +
          'Invoice &nearr;</a>'
        : '';

      html +=
        '<tr>' +
          '<td><strong>#' +
            escHtml(orderId || order.id) +
          '</strong></td>' +
          '<td>' + escHtml(order.date) + '</td>' +
          '<td><strong>' +
            escHtml(order.customer || 'Walk-in') +
          '</strong></td>' +
          '<td style="max-width:260px;font-size:12px;color:#475569">' +
            itemSummary +
          '</td>' +
          '<td><span class="sku-code">' +
            escHtml(
              String(order.paymentMode || 'cash').toUpperCase()
            ) +
          '</span></td>' +
          '<td>' +
            (order.coupon
              ? '<span class="gst-badge">' +
                escHtml(order.coupon) +
                '</span>'
              : '<span style="color:#94a3b8">-</span>') +
          '</td>' +
          '<td class="r">' +
            fmtMoney(order.subtotal) +
          '</td>' +
          '<td class="r" style="color:#15803d">' +
            (toNumber(order.discount) > 0
              ? '-' + fmtMoney(order.discount)
              : '₹0.00') +
          '</td>' +
          '<td class="r">' +
            fmtMoney(order.tax) +
          '</td>' +
          '<td class="r"><strong>' +
            fmtMoney(order.total) +
          '</strong></td>' +
          '<td><span class="status-pill ' +
            statusValue + '">' +
            escHtml(statusValue) +
          '</span></td>' +
          '<td class="r" style="white-space:nowrap">' +
            invoiceLink +
            cancelButton +
          '</td>' +
        '</tr>';
    }

    if (!html) {
      html =
        '<tr><td colspan="12" class="c" style="padding:24px;color:#64748b">' +
        'No orders match the selected criteria.' +
        '</td></tr>';
    }

    var table = document.querySelector('#orders tbody');

    if (table) {
      table.innerHTML = html;
    }
  });
}

window.cancelOrder = function (orderId) {
  orderId = toSafeId(orderId);

  if (!orderId) return;

  post(
    '/api/orders/' + encodeURIComponent(orderId) + '/cancel',
    {
      reason: 'Cancelled from Order Register'
    },
    function (status, res) {
      if (status === 200) {
        showMessage(
          'orders-action-msg',
          'ok',
          'Order #' + orderId +
          ' has been marked as cancelled. Inventory release was requested.'
        );

        loadOrders();
        loadProducts();
        loadCustomersDropdown();
        loadDashboardSummary();
        loadGstReconciliation();
      } else {
        showMessage(
          'orders-action-msg',
          'err',
          getErrorMessage(res, 'Failed to cancel order.')
        );
      }
    }
  );
};

/* -------------------- Khata table -------------------- */

function renderKhataTable(customers, settlements) {
  customers = Array.isArray(customers) ? customers : [];
  settlements = Array.isArray(settlements) ? settlements : [];

  var html = '';

  for (var i = 0; i < customers.length; i++) {
    var c = customers[i];

    if (!c) continue;

    var balance = toNumber(c.balance);
    var balanceColor = balance > 0
      ? '#b91c1c'
      : '#15803d';

    var customerId = toSafeId(c.id);

    html +=
      '<tr>' +
        '<td><strong>' +
          escHtml(c.name) +
        '</strong>' +
          '<div class="prod-cat">' +
            escHtml(c.phone) +
          '</div>' +
        '</td>' +
        '<td><span class="sku-code">' +
          escHtml(c.type) +
        '</span>' +
          (c.gstin
            ? '<div class="prod-cat">' +
              escHtml(c.gstin) +
              '</div>'
            : '') +
        '</td>' +
        '<td class="r">' +
          fmtMoney(c.creditLimit) +
        '</td>' +
        '<td class="r">' +
          fmtMoney(c.openingBalance) +
        '</td>' +
        '<td class="r">' +
          fmtMoney(c.totalBilled) +
        '</td>' +
        '<td class="r">' +
          fmtMoney(c.totalSettled) +
        '</td>' +
        '<td class="r"><strong style="color:' +
          balanceColor + '">' +
          fmtMoney(balance) +
        '</strong></td>' +
        '<td class="r">' +
          (customerId
            ? '<button type="button" class="btn btn-ghost btn-sm"' +
              ' onclick="prefillSettlement(' +
              escAttrArg(customerId) +
              ')">Settle</button>'
            : '') +
        '</td>' +
      '</tr>';
  }

  if (!html) {
    html =
      '<tr><td colspan="8" class="c" style="padding:24px;color:#64748b">' +
      'No customer Khata accounts found.' +
      '</td></tr>';
  }

  var customerTable = document.querySelector(
    '#customers-table tbody'
  );

  if (customerTable) {
    customerTable.innerHTML = html;
  }

  var feedHtml = '';

  for (var j = 0; j < settlements.length; j++) {
    var settlement = settlements[j];

    if (!settlement) continue;

    feedHtml +=
      '<div class="settlement-card">' +
        '<div class="settlement-card-top">' +
          '<span>' +
            escHtml(settlement.customerName) +
          '</span>' +
          '<span style="color:#15803d">+' +
            fmtMoney(settlement.amount) +
          '</span>' +
        '</div>' +
        '<div class="settlement-card-sub">' +
          escHtml(settlement.date) + ' · ' +
          escHtml(
            String(settlement.mode || '').toUpperCase()
          ) + ' · ' +
          escHtml(settlement.note || '') +
        '</div>' +
      '</div>';
  }

  var settlementsEl = byId('settlements-list');

  if (settlementsEl) {
    settlementsEl.innerHTML =
      feedHtml ||
      '<div class="prod-cat">No settlements logged yet.</div>';
  }
}

window.prefillSettlement = function (customerId) {
  customerId = toSafeId(customerId);

  if (!customerId) return;

  var select = byId('settle-customer');
  var amount = byId('settle-amount');

  if (select) {
    select.value = customerId;
  }

  if (amount) {
    amount.focus();
  }
};

/* -------------------- Inventory audit -------------------- */

function renderInventoryAuditTable() {
  var html = '';

  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];

    if (!p) continue;

    var sellable = getProductSellable(p);

    var reorderLevel = p.reorderLevel != null
      ? toNumber(p.reorderLevel)
      : 5;

    var health =
      '<span class="stock-pill in">Healthy</span>';

    if (sellable <= 0) {
      health =
        '<span class="stock-pill out">Depleted</span>';
    } else if (sellable <= 2) {
      health =
        '<span class="stock-pill low">Critical (1-2 Left)</span>';
    } else if (sellable <= reorderLevel) {
      health =
        '<span class="stock-pill low">Below Reorder (' +
        escHtml(reorderLevel) + ')</span>';
    }

    html +=
      '<tr>' +
        '<td><span class="sku-code">' +
          escHtml(p.sku) +
        '</span></td>' +
        '<td><strong>' +
          escHtml(p.name) +
        '</strong></td>' +
        '<td>' +
          escHtml(p.category) +
        '</td>' +
        '<td><span class="hsn-badge">' +
          escHtml(p.hsn) +
        '</span></td>' +
        '<td class="r">' +
          escHtml(p.gstPercent != null ? p.gstPercent : p.gstRate) +
          '%</td>' +
        '<td class="r">' +
          fmtMoney(p.price) +
        '</td>' +
        '<td class="r">' +
          escHtml(p.stock) +
        '</td>' +
        '<td class="r">' +
          escHtml(p.reserved || 0) +
        '</td>' +
        '<td class="r"><strong>' +
          sellable +
        '</strong></td>' +
        '<td>' + health + '</td>' +
      '</tr>';
  }

  if (!html) {
    html =
      '<tr><td colspan="10" class="c" style="padding:24px;color:#64748b">' +
      'No inventory items available.' +
      '</td></tr>';
  }

  var table = document.querySelector(
    '#inventory-audit-table tbody'
  );

  if (table) {
    table.innerHTML = html;
  }
}

/* -------------------- GST reconciliation -------------------- */

function loadGstReconciliation() {
  get(
    '/api/reports/gst-reconciliation',
    function (data, status) {
      if (
        status < 200 ||
        status >= 300 ||
        !data ||
        !Array.isArray(data.rows)
      ) {
        return;
      }

      var pill = byId('recon-summary-pill');
      var mismatchCount = toNumber(data.mismatchCount);
      var totalChecked = toNumber(data.totalChecked);

      if (pill) {
        if (mismatchCount > 0) {
          pill.className = 'status-pill cancelled';

          pill.textContent =
            mismatchCount + ' of ' + totalChecked +
            ' Orders Mismatched (Δ ' +
            fmtMoney(data.totalDelta) + ')';
        } else {
          pill.className = 'status-pill completed';

          pill.textContent =
            'All ' + totalChecked +
            ' Active Invoices Balanced';
        }
      }

      var html = '';

      for (var i = 0; i < data.rows.length; i++) {
        var row = data.rows[i];

        if (!row) continue;

        var orderId = toSafeId(row.orderId);

        var badge = row.matched
          ? '<span class="status-pill completed">Matched</span>'
          : '<span class="status-pill cancelled">Mismatch</span>';

        var delta = toNumber(row.delta);

        var deltaText =
          (delta > 0 ? '+' : '') + fmtMoney(delta);

        var deltaStyle = row.matched
          ? 'color:#15803d'
          : 'color:#b91c1c;font-weight:700';

        var invoiceLink = orderId
          ? '<a class="btn-link" href="/orders/' +
            encodeURIComponent(orderId) +
            '/invoice" target="_blank" rel="noopener noreferrer">#' +
            escHtml(orderId) + ' &nearr;</a>'
          : '-';

        html +=
          '<tr>' +
            '<td>' + invoiceLink + '</td>' +
            '<td>' + escHtml(row.date) + '</td>' +
            '<td>' + escHtml(row.customer) + '</td>' +
            '<td>' +
              (row.coupon
                ? '<span class="gst-badge">' +
                  escHtml(row.coupon) +
                  '</span>'
                : '-') +
            '</td>' +
            '<td class="r">' +
              fmtMoney(row.ledgerSubtotal) +
            '</td>' +
            '<td class="r">-' +
              fmtMoney(row.ledgerDiscount) +
            '</td>' +
            '<td class="r">' +
              fmtMoney(row.ledgerTax) +
            '</td>' +
            '<td class="r"><strong>' +
              fmtMoney(row.ledgerTotal) +
            '</strong></td>' +
            '<td class="r">-' +
              fmtMoney(row.invoiceDiscount) +
            '</td>' +
            '<td class="r">' +
              fmtMoney(row.invoiceTax) +
            '</td>' +
            '<td class="r"><strong>' +
              fmtMoney(row.invoiceTotal) +
            '</strong></td>' +
            '<td class="r" style="' + deltaStyle + '">' +
              deltaText +
            '</td>' +
            '<td>' + badge + '</td>' +
          '</tr>';
      }

      if (!html) {
        html =
          '<tr><td colspan="13" class="c" style="padding:24px;color:#64748b">' +
          'No active orders to reconcile.' +
          '</td></tr>';
      }

      var table = document.querySelector('#recon-table tbody');

      if (table) {
        table.innerHTML = html;
      }
    }
  );
}

/* -------------------- Tabs -------------------- */

function showTab(which) {
  var tabs = ['new', 'orders', 'khata', 'audit'];

  if (tabs.indexOf(which) === -1) {
    which = 'new';
  }

  for (var i = 0; i < tabs.length; i++) {
    var tab = tabs[i];

    var view = byId('view-' + tab);
    var link = byId('tab-' + tab);

    if (view) {
      view.style.display = tab === which ? '' : 'none';
    }

    if (link) {
      link.className =
        tab === which
          ? 'tab-link active'
          : 'tab-link';
    }
  }

  if (
    window.location.hash !== '#' + which &&
    window.history &&
    window.history.replaceState
  ) {
    window.history.replaceState(
      null,
      '',
      '#' + which
    );
  }

  if (which === 'orders') {
    loadOrders();
  }

  if (which === 'khata') {
    loadCustomersDropdown();
  }

  if (which === 'audit') {
    loadGstReconciliation();
    renderInventoryAuditTable();
  }
}

/* -------------------- Event bindings -------------------- */

function bindEvents() {
  var tabNew = byId('tab-new');
  var tabOrders = byId('tab-orders');
  var tabKhata = byId('tab-khata');
  var tabAudit = byId('tab-audit');
  var reconAlert = byId('recon-alert-btn');

  if (tabNew) {
    tabNew.onclick = function () {
      showTab('new');
      return false;
    };
  }

  if (tabOrders) {
    tabOrders.onclick = function () {
      showTab('orders');
      return false;
    };
  }

  if (tabKhata) {
    tabKhata.onclick = function () {
      showTab('khata');
      return false;
    };
  }

  if (tabAudit) {
    tabAudit.onclick = function () {
      showTab('audit');
      return false;
    };
  }

  if (reconAlert) {
    reconAlert.onclick = function () {
      showTab('audit');
    };
  }

  var searchInput = byId('pos-search');

  if (searchInput) {
    searchInput.oninput = function () {
      renderCatalogTable();
    };
  }

  var categoryButtons = document.querySelectorAll(
    '#pos-categories .cat-pill'
  );

  for (var i = 0; i < categoryButtons.length; i++) {
    categoryButtons[i].onclick = function () {
      activeCategory =
        this.getAttribute('data-cat') || 'all';

      for (var j = 0; j < categoryButtons.length; j++) {
        categoryButtons[j].className = 'cat-pill';
      }

      this.className = 'cat-pill active';

      renderCatalogTable();
    };
  }

  var promoChips = document.querySelectorAll(
    '#promo-chips .promo-chip'
  );

  for (var p = 0; p < promoChips.length; p++) {
    promoChips[p].onclick = function () {
      var coupon = byId('coupon');

      if (!coupon) return;

      coupon.value =
        this.getAttribute('data-code') || '';

      updateCartPreview();
    };
  }

  var couponInput = byId('coupon');

  if (couponInput) {
    couponInput.oninput = function () {
      updateCartPreview();
    };
  }

  var customerSelect = byId('customer-select');

  if (customerSelect) {
    customerSelect.onchange = function () {
      var walkinGroup = byId('walkin-name-group');

      if (walkinGroup) {
        walkinGroup.style.display =
          this.value ? 'none' : '';
      }
    };
  }

  /* Clear cart */

  var clearCartBtn = byId('clear-cart');

  if (clearCartBtn) {
    clearCartBtn.onclick = function () {
      cartQuantities = {};

      var coupon = byId('coupon');
      var customer = byId('customer');
      var selectedCustomer = byId('customer-select');
      var walkinGroup = byId('walkin-name-group');

      if (coupon) coupon.value = '';
      if (customer) customer.value = '';
      if (selectedCustomer) selectedCustomer.value = '';

      if (walkinGroup) {
        walkinGroup.style.display = '';
      }

      showMessage('msg', '', '');

      renderCatalogTable();
      updateCartPreview();
    };
  }

  /* Place order */

  var placeBtn = byId('place');

  if (placeBtn) {
    placeBtn.onclick = function () {
      if (placeBtn.disabled) return;

      var items = getSelectedCartItems();

      if (!items.length) {
        showMessage(
          'msg',
          'err',
          'Pick at least one item from the catalog.'
        );
        return;
      }

      var customerSelectEl = byId('customer-select');
      var customerNameEl = byId('customer');
      var paymentModeEl = byId('payment-mode');
      var orderStatusEl = byId('order-status');
      var couponEl = byId('coupon');

      var selectedCustomerId = customerSelectEl
        ? customerSelectEl.value
        : '';

      var paymentMode = paymentModeEl
        ? paymentModeEl.value
        : 'cash';

      if (
        paymentMode === 'khata' &&
        !selectedCustomerId
      ) {
        showMessage(
          'msg',
          'err',
          'Select a registered Customer Account for Khata (credit) billing.'
        );
        return;
      }

      var selectedCustomerName = customerNameEl
        ? customerNameEl.value.trim()
        : '';

      if (selectedCustomerId) {
        for (var i = 0; i < customersList.length; i++) {
          var customer = customersList[i];

          if (
            customer &&
            String(customer.id) === String(selectedCustomerId)
          ) {
            selectedCustomerName =
              String(customer.name || '');
            break;
          }
        }
      }

      var payload = {
        items: items,
        customerId: selectedCustomerId || null,
        customer: selectedCustomerName,
        paymentMode: paymentMode,
        status: orderStatusEl
          ? orderStatusEl.value
          : 'completed',
        coupon: couponEl
          ? couponEl.value.trim()
          : ''
      };

      placeBtn.disabled = true;

      post(
        '/api/orders',
        payload,
        function (status, res) {
          placeBtn.disabled = false;

          if (
            status === 201 &&
            res &&
            toSafeId(res.id)
          ) {
            var orderId = toSafeId(res.id);

            cartQuantities = {};

            var msg = byId('msg');

            if (msg) {
              msg.className = 'ok';

              msg.innerHTML =
                '<strong>Order #' +
                escHtml(orderId) +
                ' placed!</strong> Ledger Total: ' +
                fmtMoney(res.total) +
                ' &middot; <a href="/orders/' +
                encodeURIComponent(orderId) +
                '/invoice" target="_blank" rel="noopener noreferrer">' +
                'Open GST Invoice &nearr;</a>';
            }

            renderCatalogTable();
            updateCartPreview();

            loadProducts();
            loadCustomersDropdown();
            loadDashboardSummary();
            loadGstReconciliation();
          } else {
            showMessage(
              'msg',
              'err',
              getErrorMessage(res, 'Order failed. Please try again.')
            );
          }
        }
      );
    };
  }

  /* Orders filter */

  var filterOrdersBtn = byId('btn-filter-orders');

  if (filterOrdersBtn) {
    filterOrdersBtn.onclick = function () {
      loadOrders();
    };
  }

  /* Reset orders filter */

  var resetOrdersBtn = byId('btn-reset-orders');

  if (resetOrdersBtn) {
    resetOrdersBtn.onclick = function () {
      var search = byId('orders-search');
      var status = byId('orders-status');
      var from = byId('orders-from');
      var to = byId('orders-to');

      if (search) search.value = '';
      if (status) status.value = 'all';
      if (from) from.value = '';
      if (to) to.value = '';

      loadOrders();
    };
  }

  /* Record settlement */

  var settlementBtn = byId('btn-record-settlement');

  if (settlementBtn) {
    settlementBtn.onclick = function () {
      if (settlementBtn.disabled) return;

      var customerSelectEl = byId('settle-customer');
      var amountEl = byId('settle-amount');
      var modeEl = byId('settle-mode');
      var noteEl = byId('settle-note');

      var customerId = customerSelectEl
        ? toSafeId(customerSelectEl.value)
        : '';

      var amountText = amountEl
        ? amountEl.value.trim()
        : '';

      var amount = Number(amountText);

      var mode = modeEl ? modeEl.value : '';
      var note = noteEl ? noteEl.value.trim() : '';

      if (!customerId) {
        showMessage(
          'khata-msg',
          'err',
          'Please select a customer account to settle.'
        );
        return;
      }

      if (
        amountText === '' ||
        !Number.isFinite(amount) ||
        amount <= 0
      ) {
        showMessage(
          'khata-msg',
          'err',
          'Enter a valid settlement amount greater than zero.'
        );
        return;
      }

      // Prevent floating-point input with more than two decimal places.
      if (Math.round(amount * 100) !== amount * 100) {
        showMessage(
          'khata-msg',
          'err',
          'Settlement amount can have a maximum of two decimal places.'
        );
        return;
      }

      settlementBtn.disabled = true;

      post(
        '/api/customers/' +
        encodeURIComponent(customerId) +
        '/settle',
        {
          amount: amount,
          mode: mode,
          note: note
        },
        function (status, res) {
          settlementBtn.disabled = false;

          if (
            status === 201 &&
            res &&
            res.customer
          ) {
            showMessage(
              'khata-msg',
              'ok',
              'Recorded settlement for ' +
              String(res.customer.name || 'customer') +
              '. Updated balance: ' +
              fmtMoney(res.customer.balance)
            );

            if (amountEl) amountEl.value = '';
            if (noteEl) noteEl.value = '';

            loadCustomersDropdown();
            loadDashboardSummary();
          } else {
            showMessage(
              'khata-msg',
              'err',
              getErrorMessage(
                res,
                'Failed to record settlement.'
              )
            );
          }
        }
      );
    };
  }
}

/* -------------------- Initial boot -------------------- */

function initApp() {
  bindEvents();

  var initialHash = String(
    window.location.hash || ''
  ).replace(/^#/, '');

  if (
    ['new', 'orders', 'khata', 'audit'].indexOf(initialHash) !== -1
  ) {
    showTab(initialHash);
  } else {
    showTab('new');
  }

  loadProducts();
  loadCustomersDropdown();
  loadDashboardSummary();
  loadGstReconciliation();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}

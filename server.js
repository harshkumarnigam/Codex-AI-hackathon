
'use strict';

var express = require('express');
var bodyParser = require('body-parser');
var path = require('path');

var config = require('./config');
var store = require('./lib/store');
var orders = require('./lib/orders');
var invoice = require('./lib/invoice');

var productRoutes = require('./routes/products');
var orderRoutes = require('./routes/orders');
var customerRoutes = require('./routes/customers');
var reportRoutes = require('./routes/reports');

var app = express();

function isPlainObject(value) {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value);
}

function isValidPort(value) {
  return Number.isInteger(value) &&
    value >= 1 &&
    value <= 65535;
}

// Disable Express fingerprinting.
app.disable('x-powered-by');

// Basic security headers for internal ERP pages and APIs.
app.use(function (req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Parse JSON requests with a size limit.
app.use(bodyParser.json({
  limit: '1mb',
  strict: true
}));

// Serve frontend files from the public directory.
app.use(express.static(path.join(__dirname, 'public')));

// Mount API routes.
app.use('/api', productRoutes);
app.use('/api', orderRoutes);
app.use('/api', customerRoutes);
app.use('/api', reportRoutes);

// Printable HTML invoice view for the accountant.
app.get('/orders/:id/invoice', function (req, res, next) {
  try {
    var orderId = req.params.id;

    if (
      typeof orderId !== 'string' ||
      !orderId.trim() ||
      orderId.length > 128
    ) {
      return res
        .status(400)
        .type('text/plain')
        .send('Invalid order ID');
    }

    if (!store || typeof store.read !== 'function') {
      throw new Error('Store module is not configured correctly');
    }

    if (!orders || typeof orders.get !== 'function') {
      throw new Error('Orders module is not configured correctly');
    }

    if (!invoice || typeof invoice.render !== 'function') {
      throw new Error('Invoice module is not configured correctly');
    }

    var db = store.read();

    if (!isPlainObject(db)) {
      throw new Error('Invalid database returned by store');
    }

    var order = orders.get(db, orderId.trim());

    if (!order) {
      return res
        .status(404)
        .type('text/plain')
        .send('Order not found');
    }

    var html = invoice.render(order);

    if (typeof html !== 'string' || !html.trim()) {
      throw new Error('Invoice renderer returned invalid HTML');
    }

    res.setHeader('Cache-Control', 'no-store');

    return res
      .status(200)
      .type('html')
      .send(html);
  } catch (err) {
    return next(err);
  }
});

// Return JSON 404 for unknown API endpoints.
app.use('/api', function (req, res) {
  return res.status(404).json({
    error: 'API endpoint not found'
  });
});

// Centralized error handler.
app.use(function (err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  // Malformed JSON request.
  if (
    err &&
    (
      err.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && err.status === 400)
    )
  ) {
    return res.status(400).json({
      error: 'Invalid JSON request body'
    });
  }

  // Oversized JSON request.
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Request body is too large'
    });
  }

  var statusCode = 500;

  if (
    err &&
    Number.isInteger(err.status) &&
    err.status >= 400 &&
    err.status < 600
  ) {
    statusCode = err.status;
  } else if (
    err &&
    Number.isInteger(err.statusCode) &&
    err.statusCode >= 400 &&
    err.statusCode < 600
  ) {
    statusCode = err.statusCode;
  }

  // Avoid exposing internal error details to API clients.
  console.error('ShopLedger request error:', err);

  if (
    req.originalUrl &&
    req.originalUrl.indexOf('/api') === 0
  ) {
    return res.status(statusCode).json({
      error: statusCode === 500
        ? 'Internal server error'
        : (err.message || 'Request failed')
    });
  }

  return res
    .status(statusCode)
    .type('text/plain')
    .send(
      statusCode === 500
        ? 'Internal server error'
        : (err.message || 'Request failed')
    );
});

// Start the server only when this file is executed directly.
if (require.main === module) {
  if (!config || !isValidPort(config.port)) {
    throw new Error(
      'Invalid server port configuration. Expected a port between 1 and 65535.'
    );
  }

  if (!store || typeof store.read !== 'function') {
    throw new Error('Store module is not configured correctly');
  }

  // Check database availability before starting the server.
  var db = store.read();

  if (!isPlainObject(db)) {
    throw new Error('Database initialization failed');
  }

  var server = app.listen(config.port, function () {
    console.log(
      'ShopLedger listening on http://localhost:' + config.port
    );
  });

  server.on('error', function (err) {
    console.error('ShopLedger startup error:', err);
    process.exitCode = 1;
  });
}

module.exports = app;

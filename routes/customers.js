
'use strict';

var express = require('express');
var store = require('../lib/store');
var ledger = require('../lib/ledger');

var router = express.Router();

var MAX_NOTE_LENGTH = 500;

function isValidDatabase(db) {
  return db !== null &&
    typeof db === 'object' &&
    !Array.isArray(db);
}

function parseAmount(value) {
  if (
    typeof value !== 'number' &&
    typeof value !== 'string'
  ) {
    return null;
  }

  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }

  var amount = Number(value);

  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }

  // Currency values must have no more than two decimal places.
  var roundedAmount = Math.round(amount * 100) / 100;

  if (
    !Number.isSafeInteger(Math.round(amount * 100)) ||
    Math.abs(amount - roundedAmount) > 0.0000001
  ) {
    return null;
  }

  return roundedAmount;
}

function findCustomer(customers, customerId) {
  if (!Array.isArray(customers)) {
    return null;
  }

  for (var i = 0; i < customers.length; i++) {
    if (
      customers[i] &&
      String(customers[i].id) === customerId
    ) {
      return customers[i];
    }
  }

  return null;
}

router.get('/customers', function (req, res, next) {
  try {
    var db = store.read();

    if (!isValidDatabase(db)) {
      return res.status(500).json({
        error: 'Invalid database'
      });
    }

    var customers = ledger.listCustomers(db);

    if (!Array.isArray(customers)) {
      throw new Error('Unable to load customers');
    }

    var settlements = Array.isArray(db.settlements)
      ? db.settlements.slice(0, 25)
      : [];

    return res.json({
      customers: customers,
      settlements: settlements
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/customers/:id/settle', function (req, res, next) {
  try {
    var customerId = req.params && req.params.id != null
      ? String(req.params.id).trim()
      : '';

    if (!customerId) {
      return res.status(400).json({
        error: 'Customer ID is required'
      });
    }

    var body = req.body &&
      typeof req.body === 'object' &&
      !Array.isArray(req.body)
      ? req.body
      : {};

    var amount = parseAmount(body.amount);

    if (amount === null) {
      return res.status(400).json({
        error: 'Enter a valid positive amount with up to two decimal places'
      });
    }

    var mode = typeof body.mode === 'string' && body.mode.trim()
      ? body.mode.trim().toLowerCase()
      : 'upi';

    var note = typeof body.note === 'string'
      ? body.note.trim()
      : '';

    if (note.length > MAX_NOTE_LENGTH) {
      return res.status(400).json({
        error: 'Note cannot exceed ' + MAX_NOTE_LENGTH + ' characters'
      });
    }

    var db = store.read();

    if (!isValidDatabase(db)) {
      return res.status(500).json({
        error: 'Invalid database'
      });
    }

    var customers = ledger.listCustomers(db);

    if (!Array.isArray(customers)) {
      throw new Error('Unable to load customers');
    }

    var customer = findCustomer(customers, customerId);

    if (!customer) {
      return res.status(404).json({
        error: 'Customer not found'
      });
    }

    var result = ledger.recordSettlement(
      db,
      customerId,
      amount,
      mode,
      note
    );

    if (!result || !result.ok) {
      return res.status(400).json({
        error: result && result.error
          ? result.error
          : 'Failed to record settlement'
      });
    }

    if (!result.customer || !result.settlement) {
      throw new Error('Invalid settlement result from ledger');
    }

    var settledAmount = Number(result.settlement.amount);

    if (!Number.isFinite(settledAmount)) {
      throw new Error('Invalid settlement amount returned by ledger');
    }

    var settledMode = String(
      result.settlement.mode || mode
    ).toUpperCase();

    var customerName = result.customer.name || customerId;

    store.appendAudit(
      db,
      'KHATA_SETTLEMENT',
      customerName +
        ' settled ₹' + settledAmount.toFixed(2) +
        ' via ' + settledMode
    );

    store.write(db);

    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;

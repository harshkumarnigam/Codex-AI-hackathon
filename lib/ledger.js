
'use strict';

var dates = require('./dates');

function isBlank(value) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '')
  );
}

function toPaise(value) {
  if (isBlank(value) || typeof value === 'boolean') {
    throw new Error('Invalid monetary amount');
  }

  var num = Number(
    typeof value === 'string' ? value.trim() : value
  );

  if (!Number.isFinite(num)) {
    throw new Error('Invalid monetary amount');
  }

  var scaled = (num + (num >= 0 ? 1e-9 : -1e-9)) * 100;
  var paise = Math.round(scaled);

  if (!Number.isSafeInteger(paise)) {
    throw new Error('Monetary amount is too large');
  }

  return paise;
}

function fromPaise(paise) {
  return paise / 100;
}

function round2(value) {
  return fromPaise(toPaise(value));
}

function isValidDb(db) {
  return !!db && typeof db === 'object' && !Array.isArray(db);
}

function isValidCustomer(customer) {
  return !!customer &&
    typeof customer === 'object' &&
    !Array.isArray(customer);
}

function getStoredAmount(customer, field) {
  var value = customer[field];

  if (isBlank(value)) {
    return 0;
  }

  return toPaise(value);
}

function getCreditLimitPaise(customer) {
  if (isBlank(customer.creditLimit)) {
    return toPaise(5000);
  }

  var limit = toPaise(customer.creditLimit);

  if (limit < 0) {
    throw new Error('Credit limit cannot be negative');
  }

  return limit;
}

function getBalancePaise(customer) {
  var opening = getStoredAmount(customer, 'openingBalance');
  var billed = getStoredAmount(customer, 'totalBilled');
  var settled = getStoredAmount(customer, 'totalSettled');

  if (billed < 0 || settled < 0) {
    throw new Error('Invalid customer account totals');
  }

  var balance = opening + billed - settled;

  if (!Number.isSafeInteger(balance)) {
    throw new Error('Customer balance is too large');
  }

  return balance;
}

function computeBalance(customer) {
  return fromPaise(getBalancePaise(customer));
}

function findCustomer(db, id) {
  if (
    !isValidDb(db) ||
    id === null ||
    id === undefined ||
    id === '' ||
    !Array.isArray(db.customers)
  ) {
    return null;
  }

  var target = String(id).trim();

  if (!target) {
    return null;
  }

  for (var i = 0; i < db.customers.length; i++) {
    var customer = db.customers[i];

    if (
      isValidCustomer(customer) &&
      customer.id !== null &&
      customer.id !== undefined &&
      String(customer.id).trim() === target
    ) {
      return customer;
    }
  }

  return null;
}

exports.findCustomer = findCustomer;

function getCreditLimit(customer) {
  return fromPaise(getCreditLimitPaise(customer));
}

exports.listCustomers = function (db) {
  if (!isValidDb(db) || !Array.isArray(db.customers)) {
    return [];
  }

  return db.customers
    .filter(function (customer) {
      return isValidCustomer(customer);
    })
    .map(function (customer) {
      var creditLimit = 5000;
      var openingBalance = 0;
      var totalBilled = 0;
      var totalSettled = 0;
      var balance = 0;

      try {
        creditLimit = getCreditLimit(customer);
      } catch (error) {
        creditLimit = 5000;
      }

      try {
        openingBalance = fromPaise(
          getStoredAmount(customer, 'openingBalance')
        );
      } catch (error) {
        openingBalance = 0;
      }

      try {
        totalBilled = fromPaise(
          getStoredAmount(customer, 'totalBilled')
        );
      } catch (error) {
        totalBilled = 0;
      }

      try {
        totalSettled = fromPaise(
          getStoredAmount(customer, 'totalSettled')
        );
      } catch (error) {
        totalSettled = 0;
      }

      try {
        balance = computeBalance(customer);
      } catch (error) {
        balance = 0;
      }

      return {
        id: customer.id,
        name: customer.name || '',
        phone: customer.phone || '',
        type: customer.type || 'Retail',
        gstin: customer.gstin || '',
        creditLimit: creditLimit,
        openingBalance: openingBalance,
        totalBilled: totalBilled,
        totalSettled: totalSettled,
        balance: balance
      };
    });
};

// Charge an order to a customer's Khata account.
exports.chargeOrderToKhata = function (db, customerId, orderTotal) {
  if (!isValidDb(db)) {
    return {
      ok: false,
      error: 'Invalid database'
    };
  }

  var customer = findCustomer(db, customerId);

  if (!customer) {
    return {
      ok: false,
      error: 'Customer account not found for Khata billing'
    };
  }

  var amountPaise;
  var currentBalancePaise;
  var billedPaise;
  var limitPaise;
  var openingPaise;
  var settledPaise;

  try {
    amountPaise = toPaise(orderTotal);
    currentBalancePaise = getBalancePaise(customer);
    billedPaise = getStoredAmount(customer, 'totalBilled');
    limitPaise = getCreditLimitPaise(customer);
    openingPaise = getStoredAmount(customer, 'openingBalance');
    settledPaise = getStoredAmount(customer, 'totalSettled');
  } catch (error) {
    return {
      ok: false,
      error: 'Invalid order amount or customer account data'
    };
  }

  if (amountPaise <= 0) {
    return {
      ok: false,
      error: 'Order total must be greater than zero'
    };
  }

  var projectedPaise = currentBalancePaise + amountPaise;
  var newBilledPaise = billedPaise + amountPaise;

  if (
    !Number.isSafeInteger(projectedPaise) ||
    !Number.isSafeInteger(newBilledPaise)
  ) {
    return {
      ok: false,
      error: 'Customer balance is too large'
    };
  }

  if (projectedPaise > limitPaise) {
    return {
      ok: false,
      error:
        'Khata credit limit exceeded for ' +
        (customer.name || 'customer') +
        ' (Limit: ₹' +
        fromPaise(limitPaise).toFixed(2) +
        ', Projected: ₹' +
        fromPaise(projectedPaise).toFixed(2) +
        ')'
    };
  }

  var newBalancePaise = openingPaise +
    newBilledPaise -
    settledPaise;

  if (
    !Number.isSafeInteger(newBalancePaise) ||
    newBalancePaise !== projectedPaise
  ) {
    return {
      ok: false,
      error: 'Customer balance calculation failed'
    };
  }

  // Commit only after all validations succeed.
  customer.totalBilled = fromPaise(newBilledPaise);
  customer.balance = fromPaise(newBalancePaise);

  return {
    ok: true,
    customer: customer
  };
};

// Reverse an order previously charged to Khata.
exports.reverseOrderDebit = function (db, customerId, orderTotal) {
  if (!isValidDb(db)) {
    return {
      ok: false,
      error: 'Invalid database'
    };
  }

  var customer = findCustomer(db, customerId);

  if (!customer) {
    return {
      ok: false,
      error: 'Customer account not found'
    };
  }

  var amountPaise;
  var billedPaise;
  var openingPaise;
  var settledPaise;

  try {
    amountPaise = toPaise(orderTotal);
    billedPaise = getStoredAmount(customer, 'totalBilled');
    openingPaise = getStoredAmount(customer, 'openingBalance');
    settledPaise = getStoredAmount(customer, 'totalSettled');

    getBalancePaise(customer);
  } catch (error) {
    return {
      ok: false,
      error: 'Invalid reversal amount or customer account data'
    };
  }

  if (amountPaise <= 0) {
    return {
      ok: false,
      error: 'Reversal amount must be greater than zero'
    };
  }

  if (billedPaise < 0 || amountPaise > billedPaise) {
    return {
      ok: false,
      error: 'Reversal amount exceeds the customer billed amount'
    };
  }

  var newBilledPaise = billedPaise - amountPaise;
  var newBalancePaise =
    openingPaise + newBilledPaise - settledPaise;

  if (!Number.isSafeInteger(newBalancePaise)) {
    return {
      ok: false,
      error: 'Customer balance is too large'
    };
  }

  // Commit only after validation succeeds.
  customer.totalBilled = fromPaise(newBilledPaise);
  customer.balance = fromPaise(newBalancePaise);

  return {
    ok: true,
    customer: customer
  };
};

// Find the next unique settlement ID.
function getNextSettlementId(db) {
  var nextId = Number(db.nextSettlementId);
  var maxId = 0;

  if (Array.isArray(db.settlements)) {
    for (var i = 0; i < db.settlements.length; i++) {
      var entry = db.settlements[i];

      if (!entry || typeof entry !== 'object') {
        continue;
      }

      var id = Number(entry.id);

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
    throw new Error('Settlement ID limit reached');
  }

  return nextId;
}

// Record a customer payment against outstanding Khata balance.
exports.recordSettlement = function (
  db,
  customerId,
  amount,
  mode,
  note
) {
  if (!isValidDb(db)) {
    return {
      ok: false,
      error: 'Invalid database'
    };
  }

  var customer = findCustomer(db, customerId);

  if (!customer) {
    return {
      ok: false,
      error: 'Customer not found'
    };
  }

  var amountPaise;
  var balancePaise;
  var settledPaise;
  var openingPaise;
  var billedPaise;

  try {
    amountPaise = toPaise(amount);
    balancePaise = getBalancePaise(customer);
    settledPaise = getStoredAmount(customer, 'totalSettled');
    openingPaise = getStoredAmount(customer, 'openingBalance');
    billedPaise = getStoredAmount(customer, 'totalBilled');
  } catch (error) {
    return {
      ok: false,
      error: 'Invalid settlement amount or customer balance data'
    };
  }

  if (amountPaise <= 0) {
    return {
      ok: false,
      error: 'Settlement amount must be greater than zero'
    };
  }

  if (balancePaise <= 0) {
    return {
      ok: false,
      error: 'Customer has no outstanding balance to settle'
    };
  }

  if (amountPaise > balancePaise) {
    return {
      ok: false,
      error:
        'Settlement exceeds outstanding balance of ₹' +
        fromPaise(balancePaise).toFixed(2)
    };
  }

  var newSettledPaise = settledPaise + amountPaise;

  if (!Number.isSafeInteger(newSettledPaise)) {
    return {
      ok: false,
      error: 'Settlement total is too large'
    };
  }

  var newBalancePaise =
    openingPaise + billedPaise - newSettledPaise;

  if (
    !Number.isSafeInteger(newBalancePaise) ||
    newBalancePaise !== balancePaise - amountPaise
  ) {
    return {
      ok: false,
      error: 'Customer balance calculation failed'
    };
  }

  var settlements = Array.isArray(db.settlements)
    ? db.settlements.slice()
    : [];

  var settlementId;

  try {
    settlementId = getNextSettlementId(db);
  } catch (error) {
    return {
      ok: false,
      error: error.message
    };
  }

  var cleanMode =
    typeof mode === 'string' && mode.trim()
      ? mode.trim()
      : 'upi';

  var cleanNote =
    typeof note === 'string' && note.trim()
      ? note.trim()
      : 'Khata settlement';

  var entry;

  try {
    entry = {
      id: settlementId,
      customerId: customer.id,
      customerName: customer.name || '',
      date: dates.today(),
      amount: fromPaise(amountPaise),
      mode: cleanMode,
      note: cleanNote
    };

    settlements.unshift(entry);
  } catch (error) {
    return {
      ok: false,
      error: 'Unable to create settlement record'
    };
  }

  // Commit only after all validations and record creation succeed.
  customer.totalSettled = fromPaise(newSettledPaise);
  customer.balance = fromPaise(newBalancePaise);

  db.settlements = settlements;
  db.nextSettlementId = settlementId + 1;

  return {
    ok: true,
    settlement: entry,
    customer: customer
  };
};

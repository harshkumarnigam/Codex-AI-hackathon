
'use strict';

var fs = require('fs');
var path = require('path');

var DATA_DIR = path.join(__dirname, '..', 'data');
var DB_FILE = path.join(DATA_DIR, 'db.json');

var MAX_SAFE_ID = Number.MAX_SAFE_INTEGER;
var MAX_AUDIT_ENTRIES = 100;
var MAX_RENAME_ATTEMPTS = 5;

function getErrorMessage(error) {
  return error && error.message
    ? error.message
    : String(error);
}

function getMaxId(list, floor) {
  var max = floor - 1;

  if (!Array.isArray(list)) {
    return max;
  }

  for (var i = 0; i < list.length; i++) {
    var item = list[i];

    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item)
    ) {
      continue;
    }

    var id = Number(item.id);

    if (Number.isSafeInteger(id) && id > max) {
      max = id;
    }
  }

  return max;
}

function getNextId(list, floor, label) {
  var maxId = getMaxId(list, floor);

  if (maxId >= MAX_SAFE_ID) {
    throw new RangeError(
      label + ' ID sequence exceeded safe integer limit.'
    );
  }

  return maxId + 1;
}

function ensureStructure(db) {
  if (
    !db ||
    typeof db !== 'object' ||
    Array.isArray(db)
  ) {
    throw new TypeError(
      'Database must be a valid object.'
    );
  }

  if (!Array.isArray(db.products)) {
    db.products = [];
  }

  if (!Array.isArray(db.orders)) {
    db.orders = [];
  }

  if (!Array.isArray(db.customers)) {
    db.customers = [];
  }

  if (!Array.isArray(db.settlements)) {
    db.settlements = [];
  }

  if (!Array.isArray(db.auditLog)) {
    db.auditLog = [];
  }

  var minNextOrderId = getNextId(
    db.orders,
    1001,
    'Order'
  );

  var nextOrderId = Number(db.nextOrderId);

  if (
    !Number.isSafeInteger(nextOrderId) ||
    nextOrderId < minNextOrderId
  ) {
    db.nextOrderId = minNextOrderId;
  }

  var minNextSettlementId = getNextId(
    db.settlements,
    501,
    'Settlement'
  );

  var nextSettlementId = Number(db.nextSettlementId);

  if (
    !Number.isSafeInteger(nextSettlementId) ||
    nextSettlementId < minNextSettlementId
  ) {
    db.nextSettlementId = minNextSettlementId;
  }

  return db;
}

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, {
      recursive: true
    });
  } catch (error) {
    throw new Error(
      'Failed to create database directory "' +
      DATA_DIR +
      '": ' +
      getErrorMessage(error)
    );
  }
}

function serializeDetails(details) {
  if (details == null) {
    return '';
  }

  if (typeof details === 'string') {
    return details;
  }

  try {
    var serialized = JSON.stringify(details);

    if (typeof serialized === 'string') {
      return serialized;
    }

    return String(details);
  } catch (error) {
    return (
      '[Unserializable audit details: ' +
      getErrorMessage(error) +
      ']'
    );
  }
}

function renameWithRetry(srcPath, destPath) {
  for (
    var attempt = 1;
    attempt <= MAX_RENAME_ATTEMPTS;
    attempt++
  ) {
    try {
      fs.renameSync(srcPath, destPath);
      return;
    } catch (error) {
      var retryable =
        error &&
        (
          error.code === 'EPERM' ||
          error.code === 'EBUSY'
        );

      if (
        !retryable ||
        attempt === MAX_RENAME_ATTEMPTS
      ) {
        throw error;
      }
    }
  }
}

function cleanupTemporaryFile(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (error) {
    // Preserve the original write error.
  }
}

function writeAtomically(serialized) {
  ensureDataDir();

  var tmpFile = DB_FILE +
    '.tmp.' +
    process.pid +
    '.' +
    Date.now() +
    '.' +
    Math.random().toString(16).slice(2);

  try {
    fs.writeFileSync(tmpFile, serialized, {
      encoding: 'utf8',
      flag: 'wx'
    });

    renameWithRetry(tmpFile, DB_FILE);
  } catch (error) {
    cleanupTemporaryFile(tmpFile);

    throw new Error(
      'Failed to write database file "' +
      DB_FILE +
      '": ' +
      getErrorMessage(error)
    );
  }
}

exports.read = function () {
  ensureDataDir();

  if (!fs.existsSync(DB_FILE)) {
    var fresh = ensureStructure({});

    exports.write(fresh);

    return fresh;
  }

  var raw;

  try {
    raw = fs.readFileSync(DB_FILE, 'utf8');
  } catch (error) {
    throw new Error(
      'Failed to read database file "' +
      DB_FILE +
      '": ' +
      getErrorMessage(error)
    );
  }

  if (!raw || !raw.trim()) {
    var emptyInit = ensureStructure({});

    exports.write(emptyInit);

    return emptyInit;
  }

  var parsed;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      'Failed to parse database file "' +
      DB_FILE +
      '": ' +
      getErrorMessage(error)
    );
  }

  try {
    return ensureStructure(parsed);
  } catch (error) {
    throw new Error(
      'Invalid database structure in "' +
      DB_FILE +
      '": ' +
      getErrorMessage(error)
    );
  }
};

exports.write = function (db) {
  var structured = ensureStructure(db);

  var serialized;

  try {
    serialized = JSON.stringify(
      structured,
      null,
      2
    );

    if (typeof serialized !== 'string') {
      throw new Error(
        'Database serialization returned an invalid result.'
      );
    }

    serialized += '\n';
  } catch (error) {
    throw new Error(
      'Failed to serialize database: ' +
      getErrorMessage(error)
    );
  }

  writeAtomically(serialized);
};

exports.appendAudit = function (db, action, details) {
  var target = ensureStructure(db);

  var cleanAction =
    typeof action === 'string' && action.trim()
      ? action.trim()
      : 'SYSTEM_EVENT';

  var cleanDetails = serializeDetails(details);

  var entry = {
    ts: new Date().toISOString(),
    action: cleanAction,
    details: cleanDetails
  };

  target.auditLog.unshift(entry);

  if (target.auditLog.length > MAX_AUDIT_ENTRIES) {
    target.auditLog = target.auditLog.slice(
      0,
      MAX_AUDIT_ENTRIES
    );
  }

  return entry;
};

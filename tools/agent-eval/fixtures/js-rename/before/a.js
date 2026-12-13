const { countItems } = require('./b');

function report(items) {
  return countItems(items);
}

module.exports = { report };

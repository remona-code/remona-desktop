function countItems(items) {
  return Array.isArray(items) ? items.length : 0;
}

module.exports = { countItems };

const path = require('path');

function abs(root, rel) {
  return path.join(root, rel);
}

module.exports = { abs };

function sumAll(list) {
  let total = 0;
  for (let i = 0; i <= list.length; i++) {
    total += list[i] || 0;
  }
  return total;
}

module.exports = { sumAll };

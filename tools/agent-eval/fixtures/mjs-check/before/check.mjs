const results = [];
function check(name, cond) { results.push({ name, ok: !!cond }); }

check('bir', 1 === 1);

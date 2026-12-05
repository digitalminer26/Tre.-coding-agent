const {digestExcluding} = require("../dist/src/partition/canon.js");
// object-valued __proto__
const r = JSON.parse('{"__proto__":{"evil":1},"scopeDigest":"a"}');
console.log("own __proto__:", Object.prototype.hasOwnProperty.call(r,"__proto__"));
try {
  const d1 = digestExcluding(r, "scopeDigest");
  const d2 = digestExcluding(JSON.parse('{"scopeDigest":"a"}'), "scopeDigest");
  console.log("obj-valued ok, distinct:", d1 !== d2);
} catch (e) { console.log("obj-valued threw:", e.message); }
// null-valued vs plain distinct:
const a = digestExcluding(JSON.parse('{"__proto__":null,"scopeDigest":"a"}'), "scopeDigest");
const b = digestExcluding(JSON.parse('{"scopeDigest":"a"}'), "scopeDigest");
console.log("null-valued distinct:", a !== b);

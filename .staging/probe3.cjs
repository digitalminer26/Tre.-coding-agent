const { digestExcluding } = require("../dist/src/partition/canon.js");
const a = digestExcluding(JSON.parse('{"__proto__":null,"scopeDigest":"a"}'), "scopeDigest");
const b = digestExcluding({ scopeDigest: "a" }, "scopeDigest");
console.log("distinct:", a !== b, a.slice(0,8), b.slice(0,8));
const c = digestExcluding(JSON.parse('{"__proto__":{"polluted":1},"scopeDigest":"a"}'), "scopeDigest");
console.log("object-valued ok:", c.slice(0,8));

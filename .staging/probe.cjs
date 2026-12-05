const {digestExcluding} = require("../dist/src/partition/canon.js");
const a = digestExcluding(JSON.parse('{"__proto__":null,"scopeDigest":"a"}'), "scopeDigest");
const b = digestExcluding(JSON.parse('{"scopeDigest":"a"}'), "scopeDigest");
console.log("F6 digests equal:", a === b);
const {computeMembership} = require("../dist/src/partition/snapshot.js");
const m = computeMembership([{kind:"audit-finding",id:"w",ts:0,episodeId:"e",route:"code-fix",scopeRefs:["*"]}]);
console.log("F4 wildcard membership:", JSON.stringify(m));

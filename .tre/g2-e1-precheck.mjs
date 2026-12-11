import { createHash } from 'node:crypto';
import { canonicalValue } from '../dist/src/partition/canon.js';
// v15 conformance vector from docs/11 §14.11.2
const memberText = 'x"y\\z\té'; // x " y \ z TAB é(NFC)
const memberLine = '{"a":"x\\"y\\\\z\té"}\n';
console.log('bytes hex ok:', Buffer.from(memberLine,'utf8').toString('hex') === '7b2261223a22785c22795c5c7a5c74c3a9227d0a');
console.log('sha ok:', createHash('sha256').update(memberLine,'utf8').digest('hex') === 'b66d049310fb10a3f9de2681aa964a1a1bcc898e59efc92bd845ee24465667e0');
console.log('canonical containing:', canonicalValue(memberLine));
console.log('expected            :', JSON.stringify('{"a":"x\\"y\\\\z\\té"}\n'));

import * as D from "../../dist/src/partition/deferral.js";
const EP="ep-1", SUB="sub-1", RC="rcpt-1";
const entry=(o)=>({receiptId:RC,submissionId:SUB,deferralOf:null,episodeId:EP,resetOfLoopId:null,windowOf:{cycle:1,partitionId:null},...o});
const chain3=()=>[entry({id:"d1"}),entry({id:"d2",deferralOf:"d1",windowOf:{cycle:2,partitionId:null}}),entry({id:"d3",deferralOf:"d2",windowOf:{cycle:3,partitionId:null}})];
const loopNoEp={id:"L",submissionId:SUB,receiptId:RC,chainTipId:"d3",limit:4}; // episode-less loop
const waive={id:"a1",loopRecordId:"L",decision:"waive-receipt",newWindowId:null,episodeId:EP};

const p1=D.deriveReceiptState({chain:chain3(),loops:[loopNoEp],dispositions:[waive],terminal:null});
console.log("P1 derive waive on EPISODE-LESS loop:",JSON.stringify(p1));

const p1b=D.blocksClean({receipts:[{submissionId:SUB,state:p1}]});
const p1c=D.standingNotes({receipts:[{submissionId:SUB,state:p1,chain:chain3()}],cycle:9});
console.log("P1 blocksClean:",p1b,"notes:",JSON.stringify(p1c));

const p2=D.deriveReceiptState({chain:chain3(),loops:[loopNoEp],dispositions:[{...waive,decision:"close-terminal-outcome"}],terminal:null});
console.log("P2 derive unfreeze w/ episode-less loop:",JSON.stringify(p2));

const p3=D.foldLoopDispositions({loops:[loopNoEp],dispositions:[waive]});
console.log("P3 fold same loop: disp:",JSON.stringify(p3.states.map(s=>s.disposition)),"refused:",p3.refused.length);

const p4=D.validateDeferralAppend({candidate:entry({id:"d4",deferralOf:null,resetOfLoopId:"L",windowOf:{cycle:5,partitionId:null}}),entries:chain3(),loops:[loopNoEp],dispositions:[{...waive,decision:"grant-new-window",newWindowId:"w"}],receiptTerminal:false,maxConfirmingCycles:10});
console.log("P4 append reset w/ episode-less loop + grant:",JSON.stringify(p4));

// P5: disposition episode missing entirely (blank) in derive
const p5=D.deriveReceiptState({chain:chain3(),loops:[{...loopNoEp,episodeId:EP}],dispositions:[{id:"a2",loopRecordId:"L",decision:"waive-receipt",newWindowId:null}],terminal:null});
console.log("P5 waive with NO disposition episodeId (absent):",JSON.stringify(p5));

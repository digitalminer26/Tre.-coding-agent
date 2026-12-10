import * as D from "../../dist/src/partition/deferral.js";
const EP="ep-1", SUB="sub-1", RC="rcpt-1";
const entry=(o)=>({receiptId:RC,submissionId:SUB,deferralOf:null,episodeId:EP,resetOfLoopId:null,windowOf:{cycle:1,partitionId:null},...o});
const chain3=()=>[entry({id:"d1"}),entry({id:"d2",deferralOf:"d1",windowOf:{cycle:2,partitionId:null}}),entry({id:"d3",deferralOf:"d2",windowOf:{cycle:3,partitionId:null}})];
const loopEp={id:"L",submissionId:SUB,receiptId:RC,chainTipId:"d3",limit:4,episodeId:EP};
const waive=(ep)=>({id:"a1",loopRecordId:"L",decision:"waive-receipt",newWindowId:null,episodeId:ep});

// control: loop WITH episode -> terminal
console.log("ctl:",JSON.stringify(D.deriveReceiptState({chain:chain3(),loops:[loopEp],dispositions:[waive(EP)],terminal:null})));

// no-episode loop, valid waive:
console.log("noEpLoop:",JSON.stringify(D.deriveReceiptState({chain:chain3(),loops:[{id:"L",submissionId:SUB,receiptId:RC,chainTipId:"d3",limit:4}],dispositions:[waive(EP)],terminal:null})));

// append with noEp loop + grant -> why frozen-chain?
const r=D.validateDeferralAppend({candidate:entry({id:"d4",deferralOf:null,resetOfLoopId:"L",windowOf:{cycle:5,partitionId:null}}),entries:chain3(),loops:[{id:"L",submissionId:SUB,receiptId:RC,chainTipId:"d3",limit:4}],dispositions:[{id:"a1",loopRecordId:"L",decision:"grant-new-window",newWindowId:"w",episodeId:EP}],receiptTerminal:false,maxConfirmingCycles:10});
console.log("append reset noEp loop:",JSON.stringify(r));
// control: loop with episode -> ok?
const r2=D.validateDeferralAppend({candidate:entry({id:"d4",deferralOf:null,resetOfLoopId:"L",windowOf:{cycle:5,partitionId:null}}),entries:chain3(),loops:[{...loopEp,id:"L"}],dispositions:[{id:"a1",loopRecordId:"L",decision:"grant-new-window",newWindowId:"w",episodeId:EP}],receiptTerminal:false,maxConfirmingCycles:10});
console.log("append reset ep loop:",JSON.stringify(r2));
// successor append with noEp loop + valid close disposition: does it fire frozen?
const r3=D.validateDeferralAppend({candidate:entry({id:"d4",deferralOf:"d3",windowOf:{cycle:4,partitionId:null}}),entries:chain3(),loops:[{id:"L",submissionId:SUB,receiptId:RC,chainTipId:"d3",limit:4}],dispositions:[{id:"a1",loopRecordId:"L",decision:"close-terminal-outcome",newWindowId:null,episodeId:EP}],receiptTerminal:false,maxConfirmingCycles:10});
console.log("successor, noEp loop + close disp:",JSON.stringify(r3));
// successor with noEp loop, NO disposition (should frozen-chain):
const r4=D.validateDeferralAppend({candidate:entry({id:"d4",deferralOf:"d3",windowOf:{cycle:4,partitionId:null}}),entries:chain3(),loops:[{id:"L",submissionId:SUB,receiptId:RC,chainTipId:"d3",limit:4}],dispositions:[],receiptTerminal:false,maxConfirmingCycles:10});
console.log("successor, noEp loop NO disp:",JSON.stringify(r4));

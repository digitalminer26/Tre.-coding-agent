import { deriveReceiptState, validateDeferralAppend, foldLoopDispositions } from "./build/partition/deferral.js";
const EP="ep-1", SUB="sub-1", RC="rcpt-1";
const d1={id:"d1",submissionId:SUB,receiptId:RC,deferralOf:null,episodeId:EP,windowOf:{cycle:1,partitionId:null}};
const d2={id:"d2",submissionId:SUB,receiptId:RC,deferralOf:"d1",episodeId:EP,windowOf:{cycle:2,partitionId:null}};
// foreign member: different submission AND different receipt, same episode (so it is "spliced" but episode-homogeneous)
const X={id:"X9",submissionId:"sub-9",receiptId:"rcpt-9",deferralOf:null,episodeId:EP,windowOf:{cycle:1,partitionId:null}};
const loopL={id:"L",submissionId:SUB,receiptId:RC,chainTipId:"d2",limit:3,episodeId:EP};
const waive={id:"a1",loopRecordId:"L",decision:"waive-receipt",newWindowId:null,episodeId:EP};

// baseline: non-homogeneous view, NO disposition -> homogeneity gate expected (deferred frozen)
const base = deriveReceiptState({chain:[d1,d2,X],loops:[loopL],dispositions:[],terminal:null});
console.log("P1a spliced no-disp:", JSON.stringify(base));
// same view WITH a valid waiver -> ?
const wv = deriveReceiptState({chain:[d1,d2,X],loops:[loopL],dispositions:[waive],terminal:null});
console.log("P1b spliced +waive:", JSON.stringify(wv));
// control: clean homogeneous view + waiver -> terminal expected
const clean = deriveReceiptState({chain:[d1,d2],loops:[loopL],dispositions:[waive],terminal:null});
console.log("P1c clean +waive:", JSON.stringify(clean));

// mixed-episode variant
const X2={id:"X8",submissionId:"sub-8",receiptId:"rcpt-8",deferralOf:null,episodeId:"ep-2",windowOf:{cycle:1,partitionId:null}};
const P2a = deriveReceiptState({chain:[d1,d2,X2],loops:[loopL],dispositions:[],terminal:null});
const P2b = deriveReceiptState({chain:[d1,d2,X2],loops:[loopL],dispositions:[waive],terminal:null});
console.log("P2a mixed-ep no-disp:", JSON.stringify(P2a));
console.log("P2b mixed-ep +waive:", JSON.stringify(P2b));

// TG-1 hold check: episode-less loop in derive
const loopNoEp={id:"LN",submissionId:SUB,receiptId:RC,chainTipId:"d2",limit:3};
const dispBindsEp={id:"a2",loopRecordId:"LN",decision:"waive-receipt",newWindowId:null,episodeId:EP};
const tg1 = deriveReceiptState({chain:[d1,d2],loops:[loopNoEp],dispositions:[dispBindsEp],terminal:null});
console.log("P3 TG1 episode-less loop:", JSON.stringify(tg1));
const tg1b = deriveReceiptState({chain:[d1,d2],loops:[loopNoEp],dispositions:[],terminal:null});
console.log("P3b TG1 episode-less no-disp:", JSON.stringify(tg1b));

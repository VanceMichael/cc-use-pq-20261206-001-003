import assert from "node:assert/strict";
import { departure,midnight,office,seed,tomorrow,wave } from "./client.js";

const o=await office();
try {
  await seed(o);
  await wave(o);
  const clear=await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  o.advance(departure);
  const manifest={id:"wave-1",seal:clear.wave.seal,receipt:"main-handover",serials:["desk-1","desk-2"]};
  const cargo=await o.create("/dispatch/handover","dispatch",manifest,"finish-wave");
  assert.equal(cargo.offer.amount,260000);
  await o.restart();
  const replay=await o.send("/dispatch/handover","dispatch",manifest,{key:"finish-wave"});
  assert.equal(replay.code,200);
  assert.equal(replay.body.data.offer.carrierReceipt,"main-handover");
  await o.create("/customer/receive","customer",{id:"arrived-first",wave:"wave-1",serial:"desk-1",
    grade:"accepted",at:departure,reference:"destination-first"});
  o.advance(tomorrow);
  const statement=await o.create("/finance/bills","finance",{id:"day-close",customer:"importer-eu",currency:"EUR",day:midnight});
  assert.equal(statement.net,260000);
  await o.create("/customer/acknowledge","customer",{id:statement.id});
  await o.create("/finance/cash","finance",{id:"wire",customer:"importer-eu",currency:"EUR",cents:260000,creditedAt:tomorrow,
    transferReference:"wire-reference"});
  const paid=await o.create("/finance/allocate-cash","finance",{id:"posted",remittance:"wire",bill:"day-close",cents:260000});
  assert.equal(paid.outstanding,0);
  assert.equal((await o.get("/customer/shipment?id=wave-1","customer")).receipts[0].notice.grade,"accepted");
  assert.equal((await o.get("/finance/bill?id=day-close","finance")).balanced,true);
  assert.equal((await o.get("/finance/audit","finance")).valid,true);
  console.log("Acceptance passed: stock, dispatch, customer receipt, signed bill and allocation.");
} finally {
  await o.close();
}

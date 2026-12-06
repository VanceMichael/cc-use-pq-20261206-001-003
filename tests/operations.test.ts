import assert from "node:assert/strict";
import { test } from "node:test";
import { day,hour } from "../src/core/input.js";
import { deadline,departure,document,inspection,midnight,office,reserve,seed,shipped,start,tomorrow,wave } from "./client.js";

test("在途调拨唯一，整批接收须清点并重新查验，在两个园区看到同一事实",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  const planned=await o.create("/floor/transfer","floor",{
    id:"inside",from:"shenzhen",to:"forward",serials:["desk-2","desk-1"],carrier:"internal-truck",due:departure,
  });
  assert.deepEqual(planned.serials,["desk-1","desk-2"]);
  await o.reject("/floor/reserve","floor",reserve("r","order-1",{count:1,serials:["desk-1"]}),"insufficient_stock");
  await o.reject("/floor/send","floor",{id:"inside",plant:"forward",serials:planned.serials,outbound:"truck-out"},"wrong_transfer_site");
  await o.create("/floor/send","floor",{id:"inside",plant:"shenzhen",serials:planned.serials,outbound:"truck-out"});
  await o.reject("/floor/inspect","floor",inspection("desk-1","in-transit"),"serial_in_transit");
  const onRoad=await o.get("/floor/transfers?plant=forward","floor");
  assert.equal(onRoad.incoming[0].custodian,"internal-truck");
  await o.restart();
  o.advance(departure);
  await o.reject("/floor/acquire","floor",{id:"inside",plant:"forward",checks:[
    {serial:"desk-1",condition:"intact"},
  ],inbound:"arrived"},"transfer_count");
  const complete=await o.create("/floor/acquire","floor",{id:"inside",plant:"forward",checks:[
    {serial:"desk-1",condition:"intact"},{serial:"desk-2",condition:"damaged"},
  ],inbound:"arrived"});
  assert.equal(complete.late,true);
  assert.equal(complete.transfer.exceptions[0].serial,"desk-2");
  assert.deepEqual(complete.serials.map((x:{status:string})=>x.status),["awaiting","hold"]);
  await o.reject("/floor/reserve","floor",reserve("r","order-1",{plant:"forward",count:1,serials:["desk-1"]}),"insufficient_stock");
  await o.create("/floor/inspect","floor",inspection("desk-1","destination-report"));
  const picked=await o.create("/floor/reserve","floor",reserve("r","order-1",{plant:"forward",count:1,serials:["desk-1"]}));
  assert.equal(picked[0].serial,"desk-1");
  const source=await o.get("/floor/transfers?plant=shenzhen","floor");
  assert.equal(source.outgoing[0].custodian,"forward");
});

test("批次暂缓影响未来交运并保留原预留，解除前每件要复验",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o,{serials:["desk-1","desk-2"]});
  await wave(o);
  const old=await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  o.advance(start+1);
  const notice=await o.create("/floor/quarantine","floor",{id:"quality-check",lot:"lot-A",reason:"抽检中暂停办理"});
  assert.deepEqual(notice.blockedWaves,["wave-1"]);
  const paused=await o.get("/floor/quarantine?lot=lot-A","floor");
  assert.equal(paused.active.id,"quality-check");
  assert.equal(paused.orders.length,2);
  assert.deepEqual(paused.exposed,[]);
  const plan=await o.get("/dispatch/plan?plant=shenzhen","dispatch");
  assert.deepEqual(plan.actions[0].stockHold,["desk-1","desk-2"]);
  await o.reject("/floor/lift","floor",{id:"quality-check",report:"lift"},"lot_recheck_pending");
  o.advance(departure);
  await o.reject("/dispatch/handover","dispatch",{id:"wave-1",seal:old.wave.seal,receipt:"bad",serials:["desk-1","desk-2"]},"stock_inapplicable");
  await o.create("/floor/inspect","floor",inspection("desk-1","lot-1"));
  await o.create("/floor/inspect","floor",inspection("desk-2","lot-2"));
  const good=await o.create("/floor/lift","floor",{id:"quality-check",report:"lift"});
  assert.deepEqual(good.restored,["desk-1","desk-2"]);
  await o.reject("/dispatch/handover","dispatch",{id:"wave-1",seal:old.wave.seal,receipt:"bad",serials:["desk-1","desk-2"]},"outdated_clearance");
  await o.create("/dispatch/reopen","dispatch",{id:"wave-1",slot:"window-1",reason:"复验后重新放行"});
  await o.create("/documents/register","documents",document("new","wave-1"));
  const released=await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  const handed=await o.create("/dispatch/handover","dispatch",{id:"wave-1",seal:released.wave.seal,receipt:"ok",serials:["desk-1","desk-2"]});
  assert.equal(handed.offer.amount,260000);
  await o.create("/floor/quarantine","floor",{id:"follow-up",lot:"lot-A",reason:"收件后续调查"});
  const exposed=await o.get("/floor/quarantine?lot=lot-A","floor");
  assert.equal(exposed.exposed[0].carrierReceipt,"ok");
  assert.deepEqual(exposed.stopped,[]);
  assert.equal((await o.get("/customer/shipment?id=wave-1","customer")).offer.amount,260000);
});

test("客户签收独立于装运，部分贷项进入实际核准日而不改旧清单",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  const delivery=await shipped(o);
  assert.equal(delivery.order.status,"completed");
  o.advance(tomorrow);
  const bill=await o.create("/finance/bills","finance",{id:"outgoing",customer:"importer-eu",currency:"EUR",day:midnight});
  await o.create("/customer/acknowledge","customer",{id:bill.id});
  const signed=await o.get("/finance/bill?id=outgoing","customer");
  const sample={id:"missing-part",wave:"wave-1",serial:"desk-2",grade:"missing",at:tomorrow,reference:"warehouse-A"};
  await o.reject("/customer/receive","other",sample,"forbidden",403);
  const damaged=await o.create("/customer/receive","customer",sample);
  assert.equal(damaged.dispute.state,"open");
  const good=await o.create("/customer/receive","customer",{...sample,id:"arrived",serial:"desk-1",grade:"accepted",reference:"warehouse-B"});
  assert.equal(good.dispute,null);
  await o.reject("/customer/receive","customer",{...sample,id:"again"},"receipt_recorded");
  const refund=await o.create("/finance/resolve","finance",{id:"missing-part",resolution:"credit",decision:"仓库对收件凭据确认差额"},"one-credit");
  assert.equal(refund.credit.amount,-130000);
  assert.equal(refund.credit.at,tomorrow);
  await o.restart();
  const replay=await o.send("/finance/resolve","finance",{id:"missing-part",resolution:"credit",decision:"仓库对收件凭据确认差额"},{key:"one-credit"});
  assert.equal(replay.code,200);
  assert.deepEqual(replay.body.data,refund);
  await o.reject("/finance/resolve","finance",{id:"missing-part",resolution:"credit",decision:"再扣一次"},"claim_decided");
  assert.deepEqual(await o.get("/finance/bill?id=outgoing","finance"),signed);
  const newer=await o.get("/finance/day?customer=importer-eu&currency=EUR&day="+tomorrow,"finance");
  assert.equal(newer.net,-130000);
  assert.equal(newer.entries[0].caseId,"missing-part");
  o.advance(tomorrow+day);
  const credit=await o.create("/finance/bills","finance",{id:"credit-next",customer:"importer-eu",currency:"EUR",day:tomorrow});
  assert.equal(credit.net,-130000);
  const custody=await o.get("/sales/chronicle?id=order-1","sales");
  assert.deepEqual(custody.shipments[0].delivery.accepted,["desk-1"]);
  assert.equal(custody.shipments[0].delivery.exceptions[0].state,"credited");
  assert.equal(custody.shipments[0].financials.length,2);
  assert.equal((await o.get("/finance/audit","finance")).valid,true);
});

test("需要先完成运输交接才准其客户验收，异常和恢复各有凭证",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await shipped(o);
  const next=departure+2*hour;
  await o.create("/dispatch/journey","dispatch",{id:"journey-main",wave:"wave-1",carrier:"shipping-company",checkpoints:[
    {place:"origin-yard",from:departure,until:next},{place:"destination-yard",from:next,until:next+hour},
  ]});
  const receipt={id:"too-early",wave:"wave-1",serial:"desk-1",grade:"accepted",at:departure,reference:"not-here"};
  await o.reject("/customer/receive","customer",receipt,"transport_open");
  o.advance(next+hour);
  const event=(id:string,place:string,progress:string,at:number,reason?:string)=>({
    id,journey:"journey-main",place,progress,at,reference:"check-"+id,reason,
  });
  await o.reject("/dispatch/track","dispatch",event("wrong","destination-yard","arrival",next),"checkpoint_previous_open");
  await o.create("/dispatch/track","dispatch",event("first","origin-yard","arrival",departure));
  await o.create("/dispatch/track","dispatch",event("delay","origin-yard","exception",departure+1,"临时等待承运审核"));
  const paused=await o.get("/dispatch/transit-exceptions","dispatch");
  assert.equal(paused[0].status,"on_hold");
  await o.reject("/dispatch/track","dispatch",event("close","origin-yard","release",next-1),"checkpoint_on_hold");
  await o.create("/dispatch/track","dispatch",event("resume","origin-yard","resume",departure+2,"确认文件齐全"));
  await o.create("/dispatch/track","dispatch",event("close","origin-yard","release",next-1));
  await o.create("/dispatch/track","dispatch",event("next","destination-yard","arrival",next));
  await o.create("/dispatch/track","dispatch",event("delivery","destination-yard","release",next+1));
  await o.reject("/customer/receive","customer",{...receipt,at:next},"transport_open");
  await o.create("/customer/receive","customer",{...receipt,id:"receiver",at:next+1,reference:"correct"});
  const status=await o.get("/customer/shipment?id=wave-1","customer");
  assert.deepEqual(status.shipping.map((x:{state:string})=>x.state),["released","released"]);
  assert.equal(status.receipts[0].notice.id,"receiver");
  assert.equal(status.receipts[1].notice,null);
  assert.equal((await o.get("/dispatch/carrier?carrier=shipping-company","dispatch")).statistics.finished,1);
});

test("清单分次冲款与撤回有凭证，保持账面和实收余额分离",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await shipped(o);
  o.advance(tomorrow);
  await o.create("/finance/bills","finance",{id:"signed-bill",customer:"importer-eu",currency:"EUR",day:midnight});
  const receipt={id:"cash-1",customer:"importer-eu",currency:"EUR",cents:210000,creditedAt:tomorrow,transferReference:"bank-01"};
  await o.create("/finance/cash","finance",receipt);
  const allocation={id:"part-A",remittance:"cash-1",bill:"signed-bill",cents:200000};
  await o.reject("/finance/allocate-cash","finance",allocation,"payment_incompatible");
  await o.create("/customer/acknowledge","customer",{id:"signed-bill"});
  const signed=await o.get("/finance/bill?id=signed-bill","finance");
  const paid=await o.create("/finance/allocate-cash","finance",allocation);
  assert.equal(paid.outstanding,60000);
  assert.equal(paid.unapplied,10000);
  await o.reject("/finance/allocate-cash","finance",{...allocation,id:"excess",cents:10001},"payment_limit");
  const remainder=await o.create("/finance/allocate-cash","finance",{...allocation,id:"part-B",cents:10000});
  assert.equal(remainder.outstanding,50000);
  await o.reject("/finance/revoke-cash","finance",{id:"cash-1",reason:"撤回回执"},"payment_already_allocated");
  await o.create("/finance/unallocate-cash","finance",{id:"part-A",reason:"冲抵需重办"});
  await o.create("/finance/unallocate-cash","finance",{id:"part-B",reason:"撤回另一笔冲抵"});
  await o.create("/finance/revoke-cash","finance",{id:"cash-1",reason:"真实撤回回执"});
  const ledger=await o.get("/finance/balances?currency=EUR","customer");
  assert.equal(ledger.outstanding,260000);
  assert.equal(ledger.unassigned,0);
  assert.equal(ledger.periodRemittances[0].allocations.length,2);
  assert.equal(ledger.periodRemittances[0].payment.revokedAt,tomorrow);
  assert.deepEqual(await o.get("/finance/bill?id=signed-bill","finance"),signed);
  const other=await o.get("/finance/balances?currency=EUR","other");
  assert.deepEqual(other.balances,[]);
  assert.equal((await o.get("/finance/audit","finance")).valid,true);
});

test("HTTP 重试、缓存指纹和失败原子性可在重启后复验",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  assert.equal((await o.send("/sales/order?id=order-1")).code,401);
  assert.equal((await o.send("/sales/order?id=order-1","documents")).code,403);
  assert.equal((await o.send("/health",undefined,undefined,{method:"DELETE"})).code,405);
  const bad=await o.send("/floor/reserve","floor",undefined,{raw:"{",key:"bad"});
  assert.equal(bad.code,400);
  assert.equal(bad.body.error,"malformed_json");
  const payload=reserve("guarded","order-1",{expires:deadline});
  const once=await o.create("/floor/reserve","floor",payload,"one-action");
  await o.restart();
  const retry=await o.send("/floor/reserve","floor",{...payload,expires:deadline},{key:"one-action"});
  assert.equal(retry.code,200);
  assert.deepEqual(retry.body.data,once);
  const changed=await o.send("/floor/reserve","floor",{...payload,count:1},{key:"one-action"});
  assert.equal(changed.code,409);
  assert.equal(changed.body.error,"idempotency_mismatch");
  const history=await o.get("/sales/history?subject=order-1&limit=1","finance");
  assert.equal(history.items[0].route,"/sales/orders");
  const last=await o.get("/sales/history?subject=order-1&after="+history.next,"finance");
  assert.equal(last.items.length,1);
  assert.equal(last.items[0].route,"/floor/reserve");
});

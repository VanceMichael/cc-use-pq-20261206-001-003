import { test } from "node:test";
import assert from "node:assert/strict";
import { hour } from "../src/core/input.js";
import { deadline,departure,document,inspection,office,order,product,reserve,seed,start,term,wave,window } from "./client.js";

test("合同按市场选配置，同批收货必须对应原产地和同产品",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await o.reject("/sales/agreements","sales",term("for-us",{market:"us"}),"market_outside_catalogue");
  await o.create("/sales/products","sales",product("us-1",{markets:["us"]}));
  await o.reject("/floor/receive","floor",{lot:"lot-A",product:"us-1",plant:"shenzhen",serials:["bad"]},"lot_scope");
  await o.reject("/floor/receive","floor",{lot:"lot-B",product:"eu-1",plant:"shenzhen",serials:["new","desk-1"]},"duplicate_id");
  assert.deepEqual(await o.get("/floor/lot?lot=lot-B","floor"),[]);
  const baseline=await o.get("/floor/lot?lot=lot-A","floor");
  assert.equal(baseline.length,4);
  assert.equal(baseline.every((x:{reservable:boolean})=>x.reservable),true);
  const orderShown=await o.get("/customer/order?id=order-1","customer");
  assert.equal(orderShown.contract.price,130000);
  assert.equal((await o.send("/customer/order?id=order-1","other")).code,403);
});

test("多个调度员并发争一个序列号，预留到时后可以另办",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await o.create("/sales/orders","sales",order("second",{count:1}));
  const candidates=await Promise.all([
    o.send("/floor/reserve","floor",reserve("attempt-A","order-1",{count:1,serials:["desk-1"],expires:departure})),
    o.send("/floor/reserve","floor",reserve("attempt-B","second",{count:1,serials:["desk-1"],expires:departure})),
  ]);
  assert.deepEqual(candidates.map(x=>x.code).sort(),[201,409]);
  const winner=candidates.find(x=>x.code===201)!.body.data[0];
  const loser=winner.order==="order-1" ? "second" : "order-1";
  assert.equal(winner.serial,"desk-1");
  o.advance(departure);
  const next=await o.create("/floor/reserve","floor",reserve("next",loser,{count:1,serials:["desk-1"]}));
  assert.equal(next[0].order,loser);
  const previous=await o.get("/sales/order?id="+winner.order,"sales");
  assert.equal(previous.reservations[0].state,"expired");
  assert.equal(previous.progress.held,0);
  assert.equal((await o.get("/finance/audit","finance")).valid,true);
});

test("月台存在交叉时段、跨市场或禁止分批时不能承诺",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o,{contract:{partial:false}});
  await o.create("/dispatch/slots","dispatch",window());
  await o.reject("/dispatch/slots","dispatch",window("collision",{from:departure+1}),"dock_overlap");
  const available=await o.create("/dispatch/slots","dispatch",window("next",{from:departure+hour,until:departure+2*hour}));
  assert.equal(available.from,departure+hour);
  await o.create("/dispatch/slots","dispatch",window("other-market",{dock:"east-2",markets:["us"]}));
  await o.create("/floor/reserve","floor",reserve());
  await o.reject("/dispatch/waves","dispatch",{id:"a",order:"order-1",slot:"window-1",reservations:["hold.1"]},"partial_disallowed");
  await o.reject("/dispatch/waves","dispatch",{id:"b",order:"order-1",slot:"other-market",reservations:["hold.1","hold.2"]},"slot_inapplicable");
  const correct=await o.create("/dispatch/waves","dispatch",{id:"c",order:"order-1",slot:"next",reservations:["hold.1","hold.2"]});
  assert.equal(correct.status,"draft");
  const rows=await o.get("/dispatch/window?plant=shenzhen","dispatch");
  assert.equal(rows.find((x:{id:string})=>x.id==="next").remaining.units,6);
  await o.reject("/floor/release","floor",{order:"order-1",ids:["hold.1"],reason:"想解除"},"reservation_bound");
  await o.reject("/sales/cancel","sales",{id:"order-1",reason:"希望撤销"},"order_committed");
  await o.create("/dispatch/abort","dispatch",{id:"c",reason:"发运安排撤销"});
  await o.create("/sales/cancel","sales",{id:"order-1",reason:"客户取消"});
  assert.equal((await o.get("/sales/order?id=order-1","sales")).progress.status,"cancelled");
});

test("撤回文件和改班使原放行失效，未解除的占用仍准确",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await wave(o,{attach:false});
  await o.reject("/dispatch/clear","dispatch",{id:"wave-1"},"documents_missing");
  await o.create("/documents/register","documents",document("first","wave-1"));
  const clear=await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  await o.create("/documents/retract","documents",{id:"first",reason:"标签版本修订"});
  await o.reject("/dispatch/handover","dispatch",{id:"wave-1",seal:clear.wave.seal,receipt:"first-receipt",serials:["desk-1","desk-2"]},"documents_missing");
  await o.create("/dispatch/slots","dispatch",window("second",{from:departure+hour,until:departure+2*hour}));
  await o.create("/dispatch/suspend","dispatch",{id:"window-1",reason:"月台检修"});
  const replaced=await o.create("/dispatch/reopen","dispatch",{id:"wave-1",slot:"second",reason:"换班"});
  assert.equal(replaced.revision,2);
  await o.create("/documents/register","documents",document("second","wave-1"));
  const next=await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  assert.notEqual(next.wave.seal,clear.wave.seal);
  const detail=await o.get("/dispatch/wave?id=wave-1","dispatch");
  assert.deepEqual(detail.documents.map((d:{revision:number})=>d.revision),[1,2]);
  const boards=await o.get("/dispatch/window?plant=shenzhen","dispatch");
  assert.deepEqual(boards.map((r:{committed:{units:number}})=>r.committed.units),[0,2]);
  o.advance(departure+hour);
  await o.reject("/dispatch/handover","dispatch",{id:"wave-1",seal:clear.wave.seal,receipt:"old",serials:["desk-1","desk-2"]},"outdated_clearance");
  await o.reject("/dispatch/handover","dispatch",{id:"wave-1",seal:next.wave.seal,receipt:"typo",serials:["desk-1","desk-3"]},"false_manifest");
  const receipt=await o.create("/dispatch/handover","dispatch",{id:"wave-1",seal:next.wave.seal,receipt:"correct",serials:["desk-2","desk-1"]});
  assert.deepEqual(receipt.offer.serials,["desk-1","desk-2"]);
  assert.equal(receipt.order.dispatched,2);
});

test("包装实测重量参与签发，换班后不沿用老包装依据",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o,{rule:{require:["packing","market"]}});
  await wave(o,{slot:{maxGrams:16500}});
  await o.create("/documents/register","documents",document("packing","wave-1","packing"));
  const first=await o.create("/dispatch/pack","floor",{id:"box",wave:"wave-1",serials:["desk-1","desk-2"],tare:1000,placement:"carton"});
  assert.equal(first.expectedGross,17000);
  const invalid=await o.create("/dispatch/weigh","floor",{id:"box",grams:18000,reference:"weigh-bad",result:"accepted"});
  assert.equal(invalid.pack.check.result,"rejected");
  await o.reject("/dispatch/clear","dispatch",{id:"wave-1"},"packing_incomplete");
  await o.create("/dispatch/unpack","floor",{id:"box",reason:"复核未通过"});
  await o.create("/dispatch/pack","floor",{id:"pallet",wave:"wave-1",serials:["desk-1","desk-2"],tare:1000,placement:"pallet"});
  await o.create("/dispatch/weigh","floor",{id:"pallet",grams:17000,reference:"weigh-ok",result:"accepted"});
  await o.reject("/dispatch/clear","dispatch",{id:"wave-1"},"slot_full");
  await o.create("/dispatch/slots","dispatch",window("new-window",{dock:"east-2"}));
  await o.create("/dispatch/reopen","dispatch",{id:"wave-1",slot:"new-window",reason:"原窗口载重不足"});
  const report=await o.get("/dispatch/packing?id=wave-1","dispatch");
  assert.deepEqual(report.pending,["desk-1","desk-2"]);
  assert.equal(report.current.length,0);
  assert.equal(report.history.length,2);
});

test("放行绑定检验和货物，封签条件改变后不能交运",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await wave(o);
  const cleared=await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  o.advance(start+1);
  await o.create("/floor/inspect","floor",inspection("desk-1","repeat-inspection"));
  o.advance(departure);
  await o.reject("/dispatch/handover","dispatch",{id:"wave-1",seal:cleared.wave.seal,receipt:"out",serials:["desk-1","desk-2"]},"outdated_clearance");
  const shipments=await o.get("/sales/chronicle?id=order-1","sales");
  assert.equal(shipments.shipments.length,0);
  const view=await o.get("/dispatch/board?plant=shenzhen","dispatch");
  assert.equal(view.result[0].next[0].hold.safeForWindow,2);
  assert.equal(deadline>departure,true);
});

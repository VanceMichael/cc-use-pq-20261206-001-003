import { test } from "node:test";
import assert from "node:assert/strict";
import { day,hour } from "../src/core/input.js";
import { deadline,departure,document,inspection,midnight,office,order,reserve,seed,shipped,start,tomorrow,wave,window } from "./client.js";

test("预评估合并每个园区自行能办的数量，过期文件的班组仍有待查事项",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await o.create("/floor/receive","floor",{lot:"lot-B",product:"eu-1",plant:"forward",serials:["forward-1"]});
  await o.create("/dispatch/slots","dispatch",window("local-limited",{maxUnits:1,maxGrams:8000}));
  await o.create("/dispatch/slots","dispatch",window("forward-early",{plant:"forward"}));
  await o.create("/dispatch/slots","dispatch",window("forward-foreign",{plant:"forward",dock:"two",markets:["us"]}));
  const pre=await o.get("/sales/alternatives?id=order-1","sales");
  const names=pre.options.map((x:{plant:string})=>x.plant);
  assert.deepEqual(names,["forward","shenzhen"]);
  assert.equal(pre.options[0].windows.length,1);
  assert.equal(pre.options[0].windows[0].potential,0);
  assert.equal(pre.options[1].windows[0].potential,1);
  await o.create("/floor/inspect","floor",inspection("forward-1"));
  const reserved=await o.create("/floor/reserve","floor",reserve("some","order-1",{plant:"forward",count:1}));
  await o.create("/dispatch/waves","dispatch",{id:"wave",order:"order-1",slot:"forward-early",reservations:[reserved[0].id]});
  await o.create("/documents/register","documents",document("temporary","wave","market",{validUntil:departure}));
  const board=await o.get("/dispatch/board?plant=forward","dispatch");
  const proof=board.result[0].next[0].proof[0];
  assert.equal(proof.active,"temporary");
  assert.equal(proof.inTime,false);
  o.advance(departure);
  await o.reject("/dispatch/clear","dispatch",{id:"wave"},"documents_missing");
  assert.equal((await o.get("/dispatch/plan?plant=forward","dispatch")).actions[0].warnings[0],"文件未齐");
});

test("两张草稿接受同一时间，放行只能占用一次真实月台余量",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await o.create("/sales/orders","sales",order("order-2",{count:1}));
  await wave(o,{slot:{maxUnits:2},hold:{count:1}});
  await o.create("/floor/reserve","floor",reserve("second","order-2",{count:1}));
  const second={id:"wave-2",order:"order-2",slot:"window-1",reservations:["second.1"]};
  await o.create("/dispatch/waves","dispatch",second);
  await o.create("/documents/register","documents",document("second-file","wave-2"));
  await o.create("/sales/orders","sales",order("order-3",{count:1}));
  await o.create("/floor/reserve","floor",reserve("third","order-3",{count:1}));
  await o.create("/dispatch/waves","dispatch",{id:"wave-3",order:"order-3",slot:"window-1",reservations:["third.1"]});
  await o.create("/documents/register","documents",document("third-file","wave-3"));
  await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  const results=await Promise.all(["wave-2","wave-3"].map(id=>o.send("/dispatch/clear","dispatch",{id})));
  assert.deepEqual(results.map(x=>x.code).sort(),[201,409]);
  const lost=results[0].code===409 ? "wave-2" : "wave-3";
  const serial=lost==="wave-2" ? "desk-2" : "desk-3";
  let slot=(await o.get("/dispatch/window?plant=shenzhen","dispatch"))[0];
  assert.equal(slot.remaining.units,0);
  assert.equal((await o.get("/dispatch/wave?id="+lost,"dispatch")).serials[0].id,serial);
  await o.create("/dispatch/abort","dispatch",{id:"wave-1",reason:"换其他出货单"});
  const accepted=await o.create("/dispatch/clear","dispatch",{id:lost});
  assert.equal(accepted.wave.status,"cleared");
  slot=(await o.get("/dispatch/window?plant=shenzhen","dispatch"))[0];
  assert.equal(slot.committed.units,2);
});

test("过期装运关联只释放旧预留，不影响同序列号的新客户承诺",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await o.create("/sales/orders","sales",order("fresh",{count:1}));
  await wave(o,{hold:{count:1,expires:departure+1}});
  const signed=await o.create("/dispatch/clear","dispatch",{id:"wave-1"});
  o.advance(departure+1);
  const expired=await o.create("/floor/expire","floor",{id:"order-1"});
  assert.deepEqual(expired.expired,["hold.1"]);
  const recovered=await o.create("/floor/reserve","floor",reserve("fresh-hold","fresh",{serials:["desk-1"],count:1}));
  await o.reject("/dispatch/handover","dispatch",{id:"wave-1",seal:signed.wave.seal,receipt:"stale",serials:["desk-1"]},"reservation_inactive");
  await o.create("/dispatch/abort","dispatch",{id:"wave-1",reason:"已到期"});
  const committed=(await o.get("/floor/lot?lot=lot-A","floor")).find((x:{serial:string})=>x.serial==="desk-1");
  assert.equal(committed.committed.length,1);
  assert.equal(committed.committed[0].id,recovered[0].id);
  assert.equal(committed.reservable,false);
  const baseline=await o.get("/finance/audit","finance");
  assert.equal(baseline.totals.offers,0);
});

test("质量暂停与在途实物冲突须到场后才能复验，原产批次保持可接收",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o,{serials:["desk-1"]});
  await o.create("/floor/transfer","floor",{id:"move-one",from:"shenzhen",to:"forward",serials:["desk-1"],carrier:"local",due:departure});
  await o.create("/floor/send","floor",{id:"move-one",plant:"shenzhen",serials:["desk-1"],outbound:"doc-out"});
  o.advance(start+100);
  await o.create("/floor/quarantine","floor",{id:"serial-hold",lot:"lot-A",reason:"追查质量记录"});
  await o.reject("/floor/lift","floor",{id:"serial-hold",report:"trying"},"lot_recheck_pending");
  await o.create("/floor/acquire","floor",{id:"move-one",plant:"forward",inbound:"doc-in",checks:[{serial:"desk-1",condition:"intact"}]});
  await o.create("/floor/receive","floor",{lot:"lot-A",product:"eu-1",plant:"shenzhen",serials:["desk-2"]});
  await o.create("/floor/inspect","floor",inspection("desk-1","forward-result"));
  await o.reject("/floor/lift","floor",{id:"serial-hold",report:"trying"},"lot_recheck_pending");
  await o.create("/floor/inspect","floor",inspection("desk-2","stock-result"));
  const lifted=await o.create("/floor/lift","floor",{id:"serial-hold",report:"all-good"});
  assert.deepEqual(lifted.restored,["desk-1","desk-2"]);
  const status=await o.get("/floor/lot?lot=lot-A","floor");
  assert.equal(status[0].plant,"forward");
  assert.equal(status[0].origin,"shenzhen");
  assert.equal(status[1].plant,"shenzhen");
  assert.equal(status.filter((x:{reservable:boolean})=>x.reservable).length,2);
});

test("汇款跨日补登保留银行日期，交运日和实际贷项日各自对账",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await shipped(o);
  o.advance(tomorrow);
  await o.create("/finance/bills","finance",{id:"first",customer:"importer-eu",currency:"EUR",day:midnight});
  await o.create("/customer/acknowledge","customer",{id:"first"});
  const range="?from="+midnight+"&until="+(tomorrow+day);
  await o.create("/finance/cash","finance",{id:"late-payment",customer:"importer-eu",currency:"EUR",cents:100,
    creditedAt:departure+hour,transferReference:"bank-receipt-00"});
  await o.create("/finance/allocate-cash","finance",{id:"first-allocated",remittance:"late-payment",bill:"first",cents:100});
  const calendar=await o.get("/finance/balances"+range+"&currency=EUR&customer=importer-eu","finance");
  assert.equal(calendar.periodRemittances[0].payment.creditedAt,departure+hour);
  assert.equal(calendar.periodRemittances[0].payment.receivedAt,tomorrow);
  assert.equal(calendar.outstanding,259900);
  const current=await o.get("/customer/account"+range,"customer");
  assert.equal(current.totals[0].charges,260000);
  const check=await o.get("/finance/exposure"+range,"finance");
  assert.equal(check.days[0].charged,260000);
  assert.equal(check.days[0].unsettled,0);
  assert.equal(check.bills[0].confirmed,true);
  assert.equal((await o.get("/finance/audit","finance")).valid,true);
});

test("仅已登记的一条路线能管收件，在末站退回前的进站资料不作出库",async t=>{
  const o=await office();
  t.after(o.close);
  await seed(o);
  await shipped(o);
  const data={id:"late-log",wave:"wave-1",serial:"desk-1",grade:"accepted",at:departure,reference:"import1"};
  await o.create("/customer/receive","customer",data);
  const plans={id:"late-plan",wave:"wave-1",carrier:"carrier",checkpoints:[
    {place:"start",from:departure,until:departure+hour},
    {place:"finish",from:departure+hour,until:departure+2*hour},
  ]};
  await o.reject("/dispatch/journey","dispatch",plans,"already_received");
  const other={...data,id:"import2",serial:"desk-2",reference:"import2"};
  await o.create("/customer/receive","customer",other);
  const status=await o.get("/customer/shipment?id=wave-1","customer");
  assert.equal(status.shipping,null);
  assert.deepEqual(status.receipts.map((x:{notice:{reference:string}})=>x.notice.reference),["import1","import2"]);
  assert.equal((await o.get("/finance/audit","finance")).valid,true);
});

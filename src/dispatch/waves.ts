import type { Desk } from "../core/database.js";
import type { ContractOrder, Reservation, Slot, Wave } from "../core/entities.js";
import { clash,fields,key,keys,text,within } from "../core/input.js";
import { expire,reservations } from "../orders/allocation.js";
import { underHold } from "../floor/stock.js";
import { progress } from "../orders/trade.js";
import { recordOffer } from "../customer/receipts.js";
import { archivedDocuments,documentSeal } from "./evidence.js";
import { packingExtraGrams,packingProof } from "./packing.js";
import { checkCapacity,loadFor,units } from "./slots.js";

function verifyCandidates(desk:Desk,window:Slot,order:ContractOrder,rows:Reservation[],now:number,own:string|null) {
  if(order.cancelledAt!==null || window.blockedAt!==null || window.until<=now ||
      window.from>=order.due || !window.markets.includes(order.market)) {
    clash("slot_inapplicable","库区、航线市场、订单截止或窗口状态不适用");
  }
  if(!order.partial && rows.length!==order.count) {
    clash("partial_disallowed","合同约定该订单须整单交运");
  }
  const stock=rows.map(row=>{
    if(row.order!==order.id || row.state!=="live" || (row.wave!==null && row.wave!==own) ||
        row.expires<=Math.max(now,window.from)) {
      clash("reservation_inactive","预留未归该单、已被占用或未覆盖预定装运时点",{reservation:row.id});
    }
    return desk.need("stock",row.serial);
  });
  const invalid=stock.find(item=>{
    const itemType=desk.need("products",item.product);
    return item.plant!==window.plant || item.status!=="usable" || item.product!==order.product
      || item.movement!==null || underHold(desk,item) || !itemType.stages.includes(window.stage);
  });
  if(invalid) {
    clash("stock_inapplicable","待装运货品配置、检验、园区或区域不符合",{serial:invalid.id});
  }
  return stock;
}

export function draftWave(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","order","slot","reservations"]);
  const id=key(b.id,"装运单");
  const order=desk.need("orders",key(b.order,"订单"));
  const slot=desk.need("slots",key(b.slot,"月台时段"));
  const rows=reservations(desk,keys(b.reservations,"预留编号",120));
  const stock=verifyCandidates(desk,slot,order,rows,now,null);
  checkCapacity(desk,slot,stock);
  const entry:Wave={
    id,order:order.id,slot:slot.id,reservations:rows.map(x=>x.id),
    revision:1,status:"draft",openedAt:now,seal:null,signedAt:null,handedAt:null,carrierReceipt:null,note:null,
  };
  for(const row of rows) {
    row.wave=id;
    desk.save("reservations",row);
  }
  return desk.add("waves",entry);
}

function readyBundle(desk:Desk,id:string,now:number) {
  const wave=desk.need("waves",id);
  const order=desk.need("orders",wave.order);
  const slot=desk.need("slots",wave.slot);
  const rows=reservations(desk,wave.reservations);
  const stock=verifyCandidates(desk,slot,order,rows,now,wave.id);
  const terms=desk.need("agreements",order.agreement);
  const packing=packingProof(desk,wave,terms.require.includes("packing"));
  checkCapacity(desk,slot,stock,wave.id,packingExtraGrams(desk,wave));
  const proof=documentSeal(desk,wave,now,stock.map(x=>x.lastInspection!),packing);
  return {wave,order,slot,rows,stock,proof};
}

export function clearWave(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id"]);
  const status=desk.need("waves",key(b.id));
  if(status.status!=="draft") {
    clash("wave_not_draft","只有草稿可进入待交运");
  }
  const {wave,proof}=readyBundle(desk,status.id,now);
  wave.status="cleared";
  wave.seal=proof.seal;
  wave.signedAt=now;
  return {wave:desk.save("waves",wave),documents:proof.documents};
}

export function reopenWave(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","slot","reason"]);
  const wave=desk.need("waves",key(b.id));
  const move=desk.need("slots",key(b.slot,"月台"));
  const why=text(b.reason,"改班原因");
  if(wave.status!=="draft" && wave.status!=="cleared") {
    clash("wave_cannot_move","已交运或已取消的装运单不能改班");
  }
  const order=desk.need("orders",wave.order);
  const stock=verifyCandidates(desk,move,order,reservations(desk,wave.reservations),now,wave.id);
  checkCapacity(desk,move,stock,wave.id);
  wave.slot=move.id;
  wave.revision++;
  wave.status="draft";
  wave.seal=null;
  wave.signedAt=null;
  wave.note=why;
  return desk.save("waves",wave);
}

export function abortWave(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","reason"]);
  const wave=desk.need("waves",key(b.id));
  const reason=text(b.reason,"取消原因");
  if(wave.status==="handed" || wave.status==="cancelled") {
    clash("wave_cannot_cancel","已交运或已取消，不能再次取消");
  }
  for(const row of reservations(desk,wave.reservations)) {
    if(row.wave===wave.id && row.state!=="handed") {
      expire(desk,row,now);
      row.wave=null;
      desk.save("reservations",row);
    }
  }
  wave.status="cancelled";
  wave.note=reason;
  return desk.save("waves",wave);
}

export function handover(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","seal","receipt","serials"]);
  const known=desk.need("waves",key(b.id));
  if(known.status!=="cleared") {
    clash("not_cleared","只有已放行的装运单可以交运");
  }
  const {wave,order,slot,rows,stock,proof}=readyBundle(desk,known.id,now);
  const receipt=key(b.receipt,"交运凭据");
  const scanned=keys(b.serials,"现场序列号",120);
  const approved=new Set(stock.map(x=>x.id));
  if(scanned.length!==approved.size || scanned.some(item=>!approved.has(item))) {
    clash("false_manifest","现场清点货物与核准清单不同");
  }
  if(!within(now,slot.from,slot.until) || now>=order.due) {
    clash("handover_outside_window","不在承诺窗口内或订单已经超时");
  }
  if(text(b.seal,"放行摘要",64)!==wave.seal || proof.seal!==wave.seal) {
    clash("outdated_clearance","现场检验或文件版本发生变化，须重新放行");
  }
  if(desk.list("offers").some(x=>x.carrierReceipt===receipt)) {
    clash("receipt_used","运输凭据已使用");
  }
  for(const row of rows) {
    row.state="handed";
    row.endedAt=now;
    desk.save("reservations",row);
  }
  for(const item of stock) {
    item.status="handed";
    desk.save("stock",item);
  }
  wave.status="handed";
  wave.handedAt=now;
  wave.carrierReceipt=receipt;
  desk.save("waves",wave);
  const offer=recordOffer(desk,wave,order,scanned.sort(),now,receipt);
  return {wave,offer,order:progress(desk,order,now)};
}

export function dispatchCard(desk:Desk,id:string) {
  const wave=desk.need("waves",id);
  const stock=units(desk,wave);
  return {
    wave,load:loadFor(desk,stock),serials:stock.map(x=>({id:x.id,lastInspection:x.lastInspection,status:x.status})),
    documents:archivedDocuments(desk,wave),slot:desk.need("slots",wave.slot),
    sent:desk.one("offers",wave.id)??null,
  };
}

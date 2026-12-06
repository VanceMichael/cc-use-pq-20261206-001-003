import type { Desk } from "../core/database.js";
import type { Stock,Wave } from "../core/entities.js";
import { overlap,sum } from "../core/input.js";
import { moneyChecks } from "../customer/treasury.js";
import { progress } from "../orders/trade.js";
import { available,underHold } from "../floor/stock.js";
import { activeDocuments } from "./evidence.js";
import { slotLoad,units } from "./slots.js";

function incomplete(desk:Desk,wave:Wave,now:number) {
  const slot=desk.need("slots",wave.slot);
  const order=desk.need("orders",wave.order);
  const agreement=desk.need("agreements",order.agreement);
  const missingDocuments=agreement.require.filter(type=>!activeDocuments(desk,wave,now).some(x=>x.type===type));
  const stockHold=units(desk,wave).filter(x=>x.status!=="usable" || underHold(desk,x)).map(x=>x.id);
  const expiration=wave.reservations.filter(id=>{
    const x=desk.need("reservations",id);
    return x.state!=="live" || x.expires<=Math.max(now,slot.from);
  });
  const warnings=[];
  if(slot.blockedAt!==null || slot.until<=now || order.due<=now) {
    warnings.push("装运时段不可用");
  }
  if(missingDocuments.length) {
    warnings.push("文件未齐");
  }
  if(stockHold.length) {
    warnings.push("货物检验有变更");
  }
  if(expiration.length) {
    warnings.push("预留时效不足");
  }
  return {wave:wave.id,order:wave.order,revision:wave.revision,status:wave.status,
    slot:slot.id,from:slot.from,until:slot.until,market:order.market,
    missingDocuments,stockHold,expiration,warnings};
}

function shortfall(desk:Desk,plant:string,now:number,until:number,stock:Stock[]) {
  const rows=desk.list("orders").filter(order=>order.cancelledAt===null && order.due<until)
    .map(order=>({order,progress:progress(desk,order,now)}))
    .filter(x=>x.progress.backorder>0);
  const byProduct=new Map<string,number>();
  for(const row of stock.filter(x=>x.plant===plant && available(x,desk,now))) {
    byProduct.set(row.product,(byProduct.get(row.product)??0)+1);
  }
  return rows.sort((a,b)=>a.order.due-b.order.due || a.order.id.localeCompare(b.order.id)).map(({order,progress})=>{
    const currentlyFree=byProduct.get(order.product)??0;
    const canCover=Math.min(currentlyFree,progress.backorder);
    byProduct.set(order.product,currentlyFree-canCover);
    return {order:order.id,due:order.due,product:order.product,market:order.market,
      outstanding:progress.backorder,suggested:canCover,short:progress.backorder-canCover};
  });
}

export function deskPlan(desk:Desk,plant:string,from:number,until:number,now:number) {
  const slots=desk.list("slots").filter(x=>x.plant===plant && overlap(x.from,x.until,from,until));
  const idSet=new Set(slots.map(x=>x.id));
  const waves=desk.list("waves").filter(x=>idSet.has(x.slot) && ["draft","cleared"].includes(x.status));
  const stock=desk.match("stock","plant",plant);
  return {
    plant,asOf:now,from,until,
    actions:waves.map(x=>incomplete(desk,x,now)).sort((a,b)=>a.from-b.from || a.wave.localeCompare(b.wave)),
    coverage:shortfall(desk,plant,now,until,stock),
    floor:{pending:stock.filter(x=>x.status==="awaiting").length,held:stock.filter(x=>x.status==="hold").length,
      free:stock.filter(x=>available(x,desk,now)).length},
    windows:slots.map(x=>{
      const booked=slotLoad(desk,x);
      return {id:x.id,open:x.blockedAt===null && x.until>now,booked,
        remaining:x.maxUnits-booked.units,remainingGrams:x.maxGrams-booked.grams};
    }),
  };
}

type Finding={code:string;subject:string;observed:unknown};
export function integrity(desk:Desk,now:number) {
  const findings:Finding[]=[];
  function discrepancy(code:string,subject:string,matches:boolean,observed:unknown) {
    if(!matches) {
      findings.push({code,subject,observed});
    }
  }
  for(const stock of desk.list("stock")) {
    const rows=desk.match("reservations","serial",stock.id);
    const live=rows.filter(x=>x.state==="live" && x.expires>now);
    const handed=rows.filter(x=>x.state==="handed");
    discrepancy("duplicate_live_stock",stock.id,live.length<=1,live.map(x=>x.id));
    discrepancy("physical_handover",stock.id,handed.length===(stock.status==="handed"?1:0),handed.length);
  }
  for(const order of desk.list("orders")) {
    const info=progress(desk,order,now);
    discrepancy("order_overfilled",order.id,info.backorder>=0,info);
  }
  for(const shipment of desk.list("offers")) {
    const wave=desk.need("waves",shipment.wave);
    const physical=units(desk,wave).map(x=>x.id).sort();
    discrepancy("manifest_mismatch",wave.id,
      physical.length===shipment.serials.length && physical.every((x,i)=>x===shipment.serials[i]),physical);
    const postings=desk.match("postings","customer",shipment.customer).filter(x=>x.wave===shipment.wave);
    const actual=sum(postings.filter(x=>x.kind==="charge"),x=>x.amount);
    const resolved=desk.match("disputes","order",shipment.order).filter(x=>x.wave===wave.id && x.state==="credited");
    discrepancy("charge_mismatch",wave.id,actual===shipment.amount,actual);
    const refunds=-sum(postings.filter(x=>x.kind==="credit"),x=>x.amount);
    discrepancy("refund_mismatch",wave.id,refunds===sum(resolved,x=>x.amount) && refunds<=actual,refunds);
  }
  const paymentIssues=moneyChecks(desk);
  return {valid:findings.length===0 && paymentIssues.length===0,findings,paymentIssues,totals:desk.counts()};
}

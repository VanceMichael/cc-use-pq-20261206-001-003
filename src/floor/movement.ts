import type { Desk } from "../core/database.js";
import type { Move,Stock } from "../core/entities.js";
import { clash,different,fields,hour,key,keys,one,sequence,text,timestamp } from "../core/input.js";
import { available,underHold } from "./stock.js";

function verifyMember(desk:Desk,serial:string,origin:string,now:number) {
  const item=desk.need("stock",serial);
  if(item.plant!==origin || !available(item,desk,now)) {
    clash("not_transferable","只可调出本园区中未被预留的合格货物",{serial});
  }
  return item;
}

export function planMove(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","from","to","serials","carrier","due"]);
  const id=key(b.id,"调拨单");
  const from=key(b.from,"出库园区");
  const to=key(b.to,"收货园区");
  const due=timestamp(b.due,"到货承诺");
  if(from===to || due<=now || due>now+96*hour) {
    clash("bad_transfer","调拨方向或承诺时限不合理");
  }
  const serials=keys(b.serials,"调拨货物",80).sort();
  const selected=serials.map(serial=>verifyMember(desk,serial,from,now));
  const plan:Move={
    id,from,to,serials,carrier:key(b.carrier,"承运方"),due,createdAt:now,state:"planned",
    handedAt:null,arrivedAt:null,outbound:null,inbound:null,exceptions:[],
  };
  desk.add("moves",plan);
  for(const item of selected) {
    item.movement=id;
    desk.save("stock",item);
  }
  return plan;
}

function staffPlace(b:Record<string,unknown>,proper:string) {
  if(key(b.plant,"办理园区")!==proper) {
    clash("wrong_transfer_site","调拨须由对应园区办理");
  }
}

function sameMembers(actual:string[],expected:string[]) {
  return actual.length===expected.length && actual.every((value,i)=>value===expected[i]);
}

function movingStocks(desk:Desk,plan:Move):Stock[] {
  const items=plan.serials.map(id=>desk.need("stock",id));
  if(items.some(item=>item.movement!==plan.id || item.status==="handed" || item.plant!==plan.from)) {
    clash("custody_conflict","调拨的实物保管关系已发生变化");
  }
  return items;
}

export function sendMove(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","plant","serials","outbound"]);
  const plan=desk.need("moves",key(b.id));
  staffPlace(b,plan.from);
  const actual=keys(b.serials,"交出货物",80).sort();
  if(plan.state!=="planned" || now<plan.createdAt || now>=plan.due || !sameMembers(actual,plan.serials)) {
    clash("cannot_send_transfer","请在承诺时点之前依调拨单清点完整货物");
  }
  const items=movingStocks(desk,plan);
  const unstable=items.find(x=>x.status!=="usable" || underHold(desk,x));
  if(unstable) {
    clash("transfer_quality","调拨货物已有新的质量限制",{serial:unstable.id});
  }
  const outbound=key(b.outbound,"交出回执");
  if(desk.list("moves").some(x=>x.outbound===outbound)) {
    clash("transfer_reference_reused","交出回执已有记录");
  }
  plan.state="in_transit";
  plan.handedAt=now;
  plan.outbound=outbound;
  return desk.save("moves",plan);
}

export function acquireMove(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","plant","checks","inbound"]);
  const plan=desk.need("moves",key(b.id));
  staffPlace(b,plan.to);
  if(plan.state!=="in_transit" || plan.handedAt===null || now<plan.handedAt) {
    clash("cannot_receive_transfer","需要正式交出并保留接收时点");
  }
  const inspection=sequence(b.checks,80,raw=>{
    const value=fields(raw,["serial","condition"]);
    return {serial:key(value.serial,"调入货物"),
      condition:one(value.condition,["intact","damaged"] as const,"现场外观")};
  }).sort((a,b)=>a.serial.localeCompare(b.serial));
  const checked=different(inspection.map(row=>row.serial),"调入货物").sort();
  if(!sameMembers(checked,plan.serials)) {
    clash("transfer_count","现场清点须覆盖出站实物，发现不符需保留在途");
  }
  const inbound=key(b.inbound,"接收回执");
  if(desk.list("moves").some(x=>x.inbound===inbound)) {
    clash("transfer_reference_reused","接收回执已有记录");
  }
  const items=movingStocks(desk,plan);
  const conditions=new Map(inspection.map(row=>[row.serial,row.condition]));
  for(const item of items) {
    item.plant=plan.to;
    item.movement=null;
    item.status=conditions.get(item.id)==="damaged" ? "hold" : "awaiting";
    item.lastInspection=null;
    desk.save("stock",item);
  }
  plan.state="arrived";
  plan.arrivedAt=now;
  plan.inbound=inbound;
  plan.exceptions=inspection.filter(row=>row.condition==="damaged");
  return {transfer:desk.save("moves",plan),serials:items.map(x=>({id:x.id,status:x.status})),late:now>=plan.due};
}

export function cancelMove(desk:Desk,input:unknown) {
  const b=fields(input,["id","plant","reason"]);
  const plan=desk.need("moves",key(b.id));
  staffPlace(b,plan.from);
  const reason=text(b.reason,"取消原因");
  if(plan.state!=="planned") {
    clash("transfer_not_revocable","调拨实物已交付或已经办理结束");
  }
  const items=movingStocks(desk,plan);
  for(const item of items) {
    item.movement=null;
    desk.save("stock",item);
  }
  plan.state="cancelled";
  return {transfer:desk.save("moves",plan),reason};
}

export function transfers(desk:Desk,plant:string,now:number) {
  const incoming=desk.match("moves","to",plant);
  const outgoing=desk.match("moves","from",plant);
  function view(plan:Move) {
    const pending=plan.state==="planned" || plan.state==="in_transit";
    return { ...plan,pending,late:(pending && now>=plan.due) || (plan.arrivedAt!==null && plan.arrivedAt>=plan.due),
      custodian:plan.state==="in_transit" ? plan.carrier : plan.state==="arrived" ? plan.to : plan.from };
  }
  return {plant,incoming:incoming.map(view),outgoing:outgoing.map(view)};
}

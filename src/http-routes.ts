import type { Actor,Role } from "./core/access.js";
import type { Desk } from "./core/database.js";
import { businessDay,day,denied,fields,invalid,key,number,one,timestamp,type Body } from "./core/input.js";
import { acquireMove,cancelMove,planMove,sendMove,transfers } from "./floor/movement.js";
import { liftQuarantine,openQuarantine,quarantineView } from "./floor/quarantine.js";
import { catalogue,examine,floorStatus,receive } from "./floor/stock.js";
import { inspectAlternatives } from "./orders/alternatives.js";
import { agreement,orderCard,submitOrder } from "./orders/trade.js";
import { cancelOrder,expireOrders,releaseStock,reserveStock } from "./orders/allocation.js";
import { carrierDesk,establishJourney,recordTransitEvent,trackingIssues } from "./dispatch/tracking.js";
import { checkPack,packingView,preparePack,voidPack } from "./dispatch/packing.js";
import { dockSchedule,slot,suspendSlot } from "./dispatch/slots.js";
import { abortWave,clearWave,dispatchCard,draftWave,handover,reopenWave } from "./dispatch/waves.js";
import { putDocument,retractDocument } from "./dispatch/evidence.js";
import { deskPlan,integrity } from "./dispatch/quality.js";
import { customerShipment,reportReceipt,resolveClaim } from "./customer/receipts.js";
import { applyPayment,openBalances,receivePayment,revokePayment,unapplyPayment } from "./customer/treasury.js";
import { acknowledgeBill,billDetail,issueBill,statementDay } from "./customer/billing.js";
import { handoffBoard,orderChronicle,customerAccount,exportExposure } from "./operations.js";

interface Change {
  roles:Role[];
  subject:string;
  run:(desk:Desk,body:Body,now:number,actor:Actor)=>unknown;
}
interface Lookup {
  roles:Role[];
  run:(desk:Desk,query:URLSearchParams,now:number,actor:Actor)=>unknown;
}
function change(role:Role,subject:string,run:Change["run"]):Change {
  return {roles:[role],subject,run};
}
function lookup(roles:Role[],run:Lookup["run"]):Lookup {
  return {roles,run};
}
export const mutations=new Map<string,Change>(Object.entries({
  "/sales/products":change("sales","id",catalogue),
  "/sales/agreements":change("sales","id",agreement),
  "/sales/orders":change("sales","id",submitOrder),
  "/sales/cancel":change("sales","id",cancelOrder),
  "/floor/receive":change("floor","lot",receive),
  "/floor/inspect":change("floor","serial",examine),
  "/floor/reserve":change("floor","order",reserveStock),
  "/floor/release":change("floor","order",releaseStock),
  "/floor/transfer":change("floor","id",planMove),
  "/floor/send":change("floor","id",sendMove),
  "/floor/acquire":change("floor","id",acquireMove),
  "/floor/cancel-transfer":change("floor","id",cancelMove),
  "/floor/quarantine":change("floor","lot",openQuarantine),
  "/floor/lift":change("floor","id",liftQuarantine),
  "/floor/expire":change("floor","id",expireOrders),
  "/dispatch/journey":change("dispatch","wave",establishJourney),
  "/dispatch/track":change("dispatch","journey",recordTransitEvent),
  "/dispatch/slots":change("dispatch","id",slot),
  "/dispatch/suspend":change("dispatch","id",suspendSlot),
  "/dispatch/waves":change("dispatch","id",draftWave),
  "/dispatch/clear":change("dispatch","id",clearWave),
  "/dispatch/reopen":change("dispatch","id",reopenWave),
  "/dispatch/abort":change("dispatch","id",abortWave),
  "/dispatch/handover":change("dispatch","id",handover),
  "/dispatch/pack":change("floor","wave",preparePack),
  "/dispatch/weigh":change("floor","id",checkPack),
  "/dispatch/unpack":change("floor","id",voidPack),
  "/documents/register":change("documents","wave",putDocument),
  "/documents/retract":change("documents","id",retractDocument),
  "/customer/receive":change("customer","wave",(desk,body,now,actor)=>reportReceipt(desk,body,now,actor.id)),
  "/customer/acknowledge":change("customer","id",(desk,body,now,actor)=>acknowledgeBill(desk,body,now,actor.id)),
  "/finance/resolve":change("finance","id",resolveClaim),
  "/finance/cash":change("finance","id",receivePayment),
  "/finance/allocate-cash":change("finance","bill",applyPayment),
  "/finance/unallocate-cash":change("finance","id",unapplyPayment),
  "/finance/revoke-cash":change("finance","id",revokePayment),
  "/finance/bills":change("finance","id",issueBill),
}));

function queryKey(q:URLSearchParams,name:string) {
  return key(q.get(name),name);
}
function integer(q:URLSearchParams,name:string,fallback:number) {
  const raw=q.get(name);
  if(raw===null) {
    return fallback;
  }
  if(!/^\d+$/.test(raw)) {
    invalid("查询字段 "+name+" 应为整数");
  }
  return Number(raw);
}
function range(q:URLSearchParams,now:number) {
  const from=timestamp(integer(q,"from",businessDay(now)),"区间起始");
  const until=timestamp(integer(q,"until",from+day),"区间结束");
  if(from>=until || until-from>31*day) {
    invalid("查询须为非空且不超过 31 天的日期范围");
  }
  return {from,until};
}
export const lookups=new Map<string,Lookup>(Object.entries({
  "/sales/alternatives":lookup(["sales","dispatch","floor"],(d,q,n)=>{
    const {until}=range(q,n);
    return inspectAlternatives(d,queryKey(q,"id"),n,until);
  }),
  "/sales/order":lookup(["sales","floor","dispatch"],(d,q,n)=>orderCard(d,queryKey(q,"id"),n)),
  "/sales/chronicle":lookup(["sales","dispatch","finance"],(d,q,n)=>orderChronicle(d,queryKey(q,"id"),n)),
  "/floor/lot":lookup(["floor","dispatch"],(d,q,n)=>floorStatus(d,queryKey(q,"lot"),n)),
  "/floor/transfers":lookup(["floor","dispatch"],(d,q,n)=>transfers(d,queryKey(q,"plant"),n)),
  "/floor/quarantine":lookup(["floor","dispatch"],(d,q,n)=>quarantineView(d,queryKey(q,"lot"),n)),
  "/dispatch/carrier":lookup(["dispatch"],(d,q,n)=>{
    const {from,until}=range(q,n);
    return carrierDesk(d,queryKey(q,"carrier"),n,from,until);
  }),
  "/dispatch/transit-exceptions":lookup(["dispatch","sales"],(d,_,n)=>trackingIssues(d,n)),
  "/dispatch/window":lookup(["floor","dispatch"],(d,q,n)=>{
    const {from,until}=range(q,n);
    return dockSchedule(d,queryKey(q,"plant"),from,until);
  }),
  "/dispatch/plan":lookup(["sales","dispatch","floor"],(d,q,n)=>{
    const {from,until}=range(q,n);
    return deskPlan(d,queryKey(q,"plant"),from,until,n);
  }),
  "/dispatch/board":lookup(["dispatch","floor","documents"],(d,q,n)=>{
    const {from,until}=range(q,n);
    return handoffBoard(d,queryKey(q,"plant"),from,until,n);
  }),
  "/dispatch/packing":lookup(["dispatch","floor","documents"],(d,q)=>packingView(d,queryKey(q,"id"))),
  "/dispatch/wave":lookup(["dispatch","documents","floor"],(d,q)=>dispatchCard(d,queryKey(q,"id"))),
  "/customer/shipment":lookup(["customer"],(d,q,_,a)=>customerShipment(d,queryKey(q,"id"),a.id)),
  "/customer/account":lookup(["customer"],(d,q,n,a)=>{
    const {from,until}=range(q,n);
    return customerAccount(d,a.id,from,until);
  }),
  "/customer/order":lookup(["customer"],(d,q,n,a)=>{
    const id=queryKey(q,"id");
    const order=d.need("orders",id);
    if(order.customer!==a.id) {
      denied();
    }
    return orderCard(d,id,n);
  }),
  "/finance/day":lookup(["finance"],(d,q,n)=>statementDay(d,queryKey(q,"customer"),
    one(q.get("currency"),["CNY","USD","EUR"] as const,"币种"),
    timestamp(integer(q,"day",businessDay(n)),"结算日"))),
  "/finance/bill":lookup(["finance","customer"],(d,q,_,a)=>billDetail(d,queryKey(q,"id"),a.role==="customer"?a.id:undefined)),
  "/finance/exposure":lookup(["finance"],(d,q,n)=>{
    const {from,until}=range(q,n);
    return exportExposure(d,from,until);
  }),
  "/finance/balances":lookup(["finance","customer"],(d,q,n,a)=>{
    const {from,until}=range(q,n);
    const customer=a.role==="customer" ? a.id : queryKey(q,"customer");
    return openBalances(d,customer,one(q.get("currency"),["CNY","USD","EUR"] as const,"币种"),from,until);
  }),
  "/finance/audit":lookup(["finance"],(d,_,n)=>integrity(d,n)),
  "/sales/history":lookup(["sales","dispatch","finance"],(d,q)=>d.history(queryKey(q,"subject"),
    number(integer(q,"after",0),"起始日志",0,Number.MAX_SAFE_INTEGER),
    number(integer(q,"limit",30),"页大小",1,100))),
}));

export function mutationSubject(value:unknown,operation:Change) {
  return key(fields(value)[operation.subject],operation.subject);
}

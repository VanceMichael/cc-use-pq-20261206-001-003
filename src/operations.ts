import type { Desk } from "./core/database.js";
import type { ContractOrder,Offer,Reservation,Wave } from "./core/entities.js";
import { businessDay,day,overlap,sum,within } from "./core/input.js";
import { activeDocuments } from "./dispatch/evidence.js";
import { slotLoad,units } from "./dispatch/slots.js";
import { underHold } from "./floor/stock.js";
import { billDetail } from "./customer/billing.js";
import { progress } from "./orders/trade.js";

function buffer(holds:Reservation[],now:number,starts:number) {
  const live=holds.filter(r=>r.state==="live" && r.expires>now);
  const safe=live.filter(r=>r.expires>starts);
  return {
    available:live.length,
    safeForWindow:safe.length,
    firstExpiry:live.length ? Math.min(...live.map(x=>x.expires)) : null,
    exposed:live.filter(row=>row.expires<=starts).map(x=>x.serial),
  };
}

function prepareRow(desk:Desk,wave:Wave,now:number) {
  const order=desk.need("orders",wave.order);
  const slot=desk.need("slots",wave.slot);
  const members=units(desk,wave);
  const terms=desk.need("agreements",order.agreement);
  const docs=activeDocuments(desk,wave,now);
  const candidates=activeDocuments(desk,wave,Math.max(now,slot.from));
  const risk=terms.require.filter(type=>!candidates.some(d=>d.type===type));
  const staged=wave.reservations.map(id=>desk.need("reservations",id));
  return {
    wave:wave.id,order:wave.order,revision:wave.revision,status:wave.status,market:order.market,
    serials:members.map(x=>x.id),proof:terms.require.map(type=>{
      const doc=docs.find(d=>d.type===type);
      return {type,active:doc?.id??null,validUntil:doc?.validUntil??null,inTime:!risk.includes(type)};
    }),
    hold:buffer(staged,now,slot.from),
    restricted:members.filter(x=>x.status!=="usable" || underHold(desk,x)).map(x=>x.id),
    acknowledged:wave.handedAt,
  };
}

export function handoffBoard(desk:Desk,plant:string,from:number,until:number,now:number) {
  const windows=desk.list("slots").filter(x=>x.plant===plant && overlap(x.from,x.until,from,until))
    .sort((a,b)=>a.from-b.from || a.dock.localeCompare(b.dock) || a.id.localeCompare(b.id));
  const result=windows.map(slot=>{
    const active=desk.match("waves","slot",slot.id).filter(w=>w.status==="draft" || w.status==="cleared");
    const handed=desk.match("waves","slot",slot.id).filter(w=>w.status==="handed");
    return {
      window:{id:slot.id,dock:slot.dock,cutoff:slot.until,start:slot.from,route:slot.route,blocked:slot.blockedAt!==null},
      committed:slotLoad(desk,slot),
      next:active.map(w=>prepareRow(desk,w,now)),
      confirmed:handed.map(w=>{
        const offer=desk.need("offers",w.id);
        return {wave:w.id,order:w.order,serials:offer.serials,at:offer.shippedAt,receipt:offer.carrierReceipt};
      }),
    };
  });
  return {plant,from,until,generated:now,result};
}

function trailShipment(desk:Desk,offer:Offer) {
  const incoming=desk.match("notices","wave",offer.wave);
  const cases=desk.match("disputes","order",offer.order).filter(x=>x.wave===offer.wave);
  return {
    wave:offer.wave,receipt:offer.carrierReceipt,at:offer.shippedAt,serials:offer.serials,
    delivery:{
      waiting:offer.serials.filter(serial=>!incoming.some(x=>x.serial===serial)),
      accepted:incoming.filter(x=>x.grade==="accepted").map(x=>x.serial),
      exceptions:cases.map(({serial,id,state,closedAt})=>({serial,id,state,closedAt})),
    },
    financials:desk.match("postings","customer",offer.customer).filter(p=>p.wave===offer.wave)
      .map(({id,amount,currency,batch,kind})=>({id,amount,currency,batch,kind})),
  };
}

export function orderChronicle(desk:Desk,id:string,now:number) {
  const order=desk.need("orders",id);
  const shipments=desk.match("offers","order",id).sort((a,b)=>a.shippedAt-b.shippedAt || a.id.localeCompare(b.id));
  const waves=desk.match("waves","order",id).map(row=>{
    const time=desk.need("slots",row.slot);
    return {id:row.id,slot:row.slot,from:time.from,until:time.until,
      revision:row.revision,status:row.status,note:row.note};
  });
  const reservations=desk.match("reservations","order",id).map(row=>{
    const item=desk.need("stock",row.serial);
    return {id:row.id,serial:row.serial,lot:item.lot,plant:item.plant,
      state:row.state,usedWave:row.wave,start:row.createdAt,end:row.endedAt,expires:row.expires};
  });
  return {order,heading:progress(desk,order,now),waves,reservations,shipments:shipments.map(x=>trailShipment(desk,x))};
}

export function customerAccount(desk:Desk,customer:string,from:number,until:number) {
  const offers=desk.list("offers").filter(x=>x.customer===customer && within(x.shippedAt,from,until))
    .sort((a,b)=>a.shippedAt-b.shippedAt || a.id.localeCompare(b.id));
  const customerEntries=desk.match("postings","customer",customer).filter(row=>within(row.at,from,until));
  const currencies=[...new Set(customerEntries.map(x=>x.currency))].sort();
  const totals=currencies.map(currency=>{
    const rows=customerEntries.filter(x=>x.currency===currency);
    const charges=sum(rows.filter(x=>x.kind==="charge"),x=>x.amount);
    const credits=-sum(rows.filter(x=>x.kind==="credit"),x=>x.amount);
    const unfrozen=sum(rows.filter(x=>x.batch===null),x=>x.amount);
    return {currency,charges,credits,net:charges-credits,unfrozen};
  });
  const bills=desk.match("bills","customer",customer).filter(x=>overlap(x.day,x.day+day,from,until))
    .sort((a,b)=>a.day-b.day || a.id.localeCompare(b.id))
    .map(row=>({id:row.id,day:row.day,net:row.net,currency:row.currency,signed:row.acknowledgedAt!==null}));
  return {customer,from,until,totals,bills,shipments:offers.map(x=>trailShipment(desk,x))};
}

function dueTimeline(desk:Desk,records:ContractOrder[],at:number) {
  return records.map(order=>{
    const terms=desk.need("agreements",order.agreement);
    const duties=progress(desk,order,at);
    return {
      order:order.id,customer:order.customer,currency:terms.currency,market:order.market,
      due:order.due,unshipped:order.count-duties.dispatched,unreserved:duties.backorder,
      value:(order.count-duties.dispatched)*terms.unit,
    };
  }).sort((a,b)=>a.due-b.due || a.order.localeCompare(b.order));
}

export function exportExposure(desk:Desk,from:number,until:number) {
  const orders=desk.list("orders").filter(x=>x.cancelledAt===null && within(x.due,from,until));
  const postings=desk.list("postings").filter(x=>within(x.at,from,until));
  const grouped=new Map<string,typeof postings>();
  for(const line of postings) {
    const ref=line.currency+"."+businessDay(line.at);
    const group=grouped.get(ref)??[];
    group.push(line);
    grouped.set(ref,group);
  }
  return {
    from,until,due:dueTimeline(desk,orders,until).filter(row=>row.unshipped>0),
    days:[...grouped.values()].map(entries=>({
      day:businessDay(entries[0].at),currency:entries[0].currency,
      charged:sum(entries.filter(x=>x.kind==="charge"),x=>x.amount),
      credited:-sum(entries.filter(x=>x.kind==="credit"),x=>x.amount),
      unsettled:sum(entries.filter(x=>x.batch===null),x=>x.amount),
    })).sort((a,b)=>a.day-b.day || a.currency.localeCompare(b.currency)),
    bills:desk.list("bills").filter(x=>overlap(x.day,x.day+day,from,until))
      .map(x=>({id:x.id,confirmed:x.acknowledgedAt!==null,balanced:billDetail(desk,x.id).balanced})),
  };
}

import type { Desk } from "../core/database.js";
import type { HoldNotice } from "../core/entities.js";
import { clash,fields,key,missing,text } from "../core/input.js";

function connected(desk:Desk,lot:string) {
  const stock=desk.match("stock","lot",lot);
  if(!stock.length) {
    missing("生产批次",lot);
  }
  const serials=new Set(stock.map(x=>x.id));
  const shipped=desk.list("offers").filter(x=>x.serials.some(serial=>serials.has(serial)));
  const bindings=desk.list("reservations").filter(r=>serials.has(r.serial) && r.state==="live");
  const waves=[...new Set(bindings.flatMap(r=>r.wave===null ? [] : [r.wave]))];
  return {stock,shipped,bindings,waves,serials};
}

export function openQuarantine(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","lot","reason"]);
  const lot=key(b.lot,"生产批次");
  const impact=connected(desk,lot);
  if(desk.match("lotHolds","lot",lot).some(x=>x.closedAt===null)) {
    clash("active_lot_hold","同一批次已经有未解除的质量暂停");
  }
  const notice:HoldNotice={
    id:key(b.id,"质量单"),lot,reason:text(b.reason,"暂停依据"),openedAt:now,closedAt:null,
    serials:[...impact.serials],shipments:impact.shipped.map(x=>x.wave),closedBy:null,
  };
  desk.add("lotHolds",notice);
  return {notice,blockedWaves:impact.waves,affectedShipments:impact.shipped.map(x=>x.wave)};
}

export function liftQuarantine(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","report"]);
  const notice=desk.need("lotHolds",key(b.id,"质量单"));
  const report=key(b.report,"复核结论");
  if(notice.closedAt!==null || now<notice.openedAt) {
    clash("closed_lot_hold","该暂停已解除或办理时间无效");
  }
  const online=connected(desk,notice.lot).stock.filter(x=>x.status!=="handed");
  const awaiting=online.filter(item=>{
    const check=item.lastInspection ? desk.need("inspections",item.lastInspection) : null;
    return !check || check.at<notice.openedAt || item.status!=="usable" || item.movement!==null;
  });
  if(awaiting.length) {
    clash("lot_recheck_pending","仍有留场货物未完成复验",{serials:awaiting.map(x=>x.id)});
  }
  notice.closedAt=now;
  notice.closedBy=report;
  return {notice:desk.save("lotHolds",notice),restored:online.map(x=>x.id)};
}

export function quarantineView(desk:Desk,lot:string,now:number) {
  const linked=connected(desk,lot);
  const notices=desk.match("lotHolds","lot",lot).sort((a,b)=>a.openedAt-b.openedAt || a.id.localeCompare(b.id));
  const active=notices.find(x=>x.closedAt===null);
  return {
    lot,active:active??null,notices,
    stopped:linked.stock.filter(x=>x.status!=="handed" && active).map(({id,plant,movement,status})=>({id,plant,movement,status})),
    orders:linked.bindings.filter(r=>r.expires>now).map(r=>({id:r.order,serial:r.serial,wave:r.wave,deadline:r.expires})),
    exposed:linked.shipped.map(shipment=>({
      shipment:shipment.wave,customer:shipment.customer,carrierReceipt:shipment.carrierReceipt,
      at:shipment.shippedAt,serials:shipment.serials.filter(x=>linked.serials.has(x)),
    })),
  };
}

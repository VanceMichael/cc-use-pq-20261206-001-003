import type { Desk } from "../core/database.js";
import type { ContractOrder, Reservation, Stock } from "../core/entities.js";
import { clash,fields,hour,key,keys,number,text,timestamp } from "../core/input.js";
import { available } from "../floor/stock.js";
import { progress } from "./trade.js";

export function reservations(desk:Desk,ids:string[]) {
  return ids.map(id=>desk.need("reservations",id));
}

export function expire(desk:Desk,row:Reservation,now:number) {
  if(row.state==="live" && now>=row.expires) {
    row.state="expired";
    row.endedAt=now;
    desk.save("reservations",row);
  }
}

function eligible(desk:Desk,stock:Stock,order:ContractOrder,now:number) {
  return stock.product===order.product && available(stock,desk,now);
}

export function reserveStock(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","order","plant","count","expires","serials"]);
  const request=key(b.id,"预留单");
  const order=desk.need("orders",key(b.order,"订单"));
  const plant=key(b.plant,"园区");
  const quantity=number(b.count,"数量",1,120);
  const expires=timestamp(b.expires,"预留终止");
  const current=progress(desk,order,now);
  if(order.cancelledAt!==null || quantity>current.backorder || expires<=now ||
      expires>Math.min(now+72*hour,order.due)) {
    clash("cannot_reserve","待交数量、订单状态或预留时效不符",{remaining:current.backorder});
  }
  const explicit=b.serials==null ? null : keys(b.serials,"序列号",120);
  if(explicit && explicit.length!==quantity) {
    clash("serial_count","指定货物须与预留数量一致");
  }
  const stock=explicit ? explicit.map(serial=>desk.need("stock",serial)) :
    desk.match("stock","plant",plant)
      .filter(row=>eligible(desk,row,order,now))
      .sort((a,b)=>a.receivedAt-b.receivedAt || a.id.localeCompare(b.id)).slice(0,quantity);
  if(stock.length!==quantity || stock.some(row=>row.plant!==plant || !eligible(desk,row,order,now))) {
    clash("insufficient_stock","可预留的合格货物不足",{quantity});
  }
  return stock.map((row,index)=>{
    for(const old of desk.match("reservations","serial",row.id)) {
      expire(desk,old,now);
    }
    return desk.add("reservations",{
      id:request+"."+(index+1),order:order.id,serial:row.id,createdAt:now,expires,
      state:"live",wave:null,endedAt:null,
    });
  });
}

export function releaseStock(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["order","ids","reason"]);
  const order=desk.need("orders",key(b.order,"订单"));
  const ids=keys(b.ids,"承诺");
  const reason=text(b.reason,"解除原因");
  const rows=reservations(desk,ids);
  for(const row of rows) {
    if(row.order!==order.id || row.state!=="live" || row.wave!==null) {
      clash("reservation_bound","释放目标不属于该订单或已归装运单");
    }
    row.state=now>=row.expires ? "expired" : "released";
    row.endedAt=now;
    desk.save("reservations",row);
  }
  return {order:order.id,reason,reservations:rows};
}

export function cancelOrder(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","reason"]);
  const order=desk.need("orders",key(b.id,"订单"));
  const reason=text(b.reason,"取消原因");
  const committed=desk.match("reservations","order",order.id);
  if(order.cancelledAt!==null || committed.some(r=>r.state==="handed") ||
     desk.match("waves","order",order.id).some(w=>w.status==="cleared" || w.status==="draft")) {
    clash("order_committed","存在已发布交运安排、实际发运或已处理的订单");
  }
  for(const row of committed.filter(r=>r.state==="live")) {
    expire(desk,row,now);
    if(row.state==="live") {
      row.state="released";
      row.endedAt=now;
      desk.save("reservations",row);
    }
  }
  order.cancelledAt=now;
  return {order:desk.save("orders",order),reason};
}

export function expireOrders(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id"]);
  const order=desk.need("orders",key(b.id,"订单"));
  const over=desk.match("reservations","order",order.id).filter(r=>r.state==="live" && now>=r.expires);
  for(const row of over) {
    expire(desk,row,now);
  }
  return {order:order.id,expired:over.map(row=>row.id),progress:progress(desk,order,now)};
}

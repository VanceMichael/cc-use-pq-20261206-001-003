import type { Desk } from "../core/database.js";
import { evidenceTypes,type Agreement,type ContractOrder } from "../core/entities.js";
import { clash,different,fields,flag,key,number,one,period,sequence,timestamp,within } from "../core/input.js";

export function agreement(desk:Desk,input:unknown) {
  const b=fields(input,["id","customer","market","product","starts","ends","currency","unit","require"]);
  const product=desk.need("products",key(b.product,"合同商品"));
  const market=key(b.market,"市场");
  if(!product.markets.includes(market)) {
    clash("market_outside_catalogue","该配置没有登记供给这一市场");
  }
  const term=period(b.starts,b.ends);
  const row:Agreement={
    id:key(b.id,"贸易约定"),customer:key(b.customer,"客户"),market,product:product.id,
    starts:term.from,ends:term.until,currency:one(b.currency,["CNY","USD","EUR"] as const,"计价币种"),
    unit:number(b.unit,"单价最小货币单位",1,100_000_000),
    require:different(sequence(b.require,3,x=>one(x,evidenceTypes,"文件类型"),0),"文件类型"),
  };
  return desk.add("agreements",row);
}

export function submitOrder(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","agreement","count","partial","due"]);
  const terms=desk.need("agreements",key(b.agreement,"贸易约定"));
  const due=timestamp(b.due,"最晚发运");
  if(!within(now,terms.starts,terms.ends) || due<=now) {
    clash("order_outside_term","下单不在合同有效期或履约时点已过");
  }
  const row:ContractOrder={
    id:key(b.id,"订单"),agreement:terms.id,customer:terms.customer,market:terms.market,product:terms.product,
    count:number(b.count,"数量",1,400),partial:flag(b.partial,"是否允许分批"),
    due,createdAt:now,cancelledAt:null,
  };
  return desk.add("orders",row);
}

export function progress(desk:Desk,order:ContractOrder,now:number) {
  const reservations=desk.match("reservations","order",order.id);
  const dispatched=reservations.filter(x=>x.state==="handed").length;
  const held=reservations.filter(x=>x.state==="live" && now<x.expires).length;
  const backorder=order.count-dispatched-held;
  const status=order.cancelledAt!==null ? "cancelled" :
    dispatched===order.count ? "completed" : dispatched>0 ? "partially_handed" :
    held===order.count ? "reserved" : now>=order.due ? "late" : "unfilled";
  return {requested:order.count,held,dispatched,backorder,late:now>=order.due && dispatched<order.count,status};
}

export function orderCard(desk:Desk,id:string,now:number) {
  const order=desk.need("orders",id);
  const terms=desk.need("agreements",order.agreement);
  const shipments=desk.match("offers","order",order.id);
  return {
    order,progress:progress(desk,order,now),
    contract:{agreement:terms.id,currency:terms.currency,price:terms.unit,
      requiredEvidence:terms.require},
    shipped:shipments.map(x=>({wave:x.wave,serials:x.serials,at:x.shippedAt,reference:x.carrierReceipt})),
    reservations:desk.match("reservations","order",order.id),
  };
}

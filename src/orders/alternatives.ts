import type { Desk } from "../core/database.js";
import type { ContractOrder,Slot } from "../core/entities.js";
import { available } from "../floor/stock.js";
import { slotLoad } from "../dispatch/slots.js";
import { progress } from "./trade.js";

function compatibleWindows(desk:Desk,order:ContractOrder,plant:string,now:number,until:number) {
  const product=desk.need("products",order.product);
  return desk.match("slots","plant",plant)
    .filter(s=>s.blockedAt===null && s.until>now && s.from<until && s.from<order.due &&
      s.markets.includes(order.market) && product.stages.includes(s.stage))
    .sort((a,b)=>a.from-b.from || a.until-b.until || a.id.localeCompare(b.id));
}

function capacity(desk:Desk,window:Slot,unitGrams:number) {
  const booked=slotLoad(desk,window);
  const weightFree=Math.max(0,window.maxGrams-booked.grams);
  const unitsFree=Math.max(0,window.maxUnits-booked.units);
  return {unitsFree,weightFree,net:Math.min(unitsFree,Math.floor(weightFree/unitGrams))};
}

export function inspectAlternatives(desk:Desk,id:string,now:number,lookAhead:number) {
  const order=desk.need("orders",id);
  const product=desk.need("products",order.product);
  const current=progress(desk,order,now);
  if(order.cancelledAt!==null || current.backorder===0) {
    return {id,asOf:now,needed:current.backorder,options:[]};
  }
  const stock=desk.list("stock").filter(x=>x.product===product.id);
  const byPlant=new Map<string,typeof stock>();
  for(const unit of stock) {
    const group=byPlant.get(unit.plant)??[];
    group.push(unit);
    byPlant.set(unit.plant,group);
  }
  const options=[...byPlant].map(([plant,items])=>{
    const free=items.filter(item=>available(item,desk,now));
    const windows=compatibleWindows(desk,order,plant,now,lookAhead);
    return {
      plant,
      inspectedAvailable:free.length,
      unready:items.filter(item=>item.status==="awaiting").length,
      windows:windows.map(window=>{
        const room=capacity(desk,window,product.grams);
        const limit=Math.min(free.length,current.backorder,room.net);
        return {
          id:window.id,route:window.route,from:Math.max(now,window.from),until:Math.min(order.due,window.until),
          unitsFree:room.unitsFree,weightFree:room.weightFree,
          potential:limit,wholeOrder:limit>=order.count,
          compatibleCommitment:order.partial ? limit>0 : limit>=order.count,
        };
      }),
    };
  }).sort((a,b)=>a.plant.localeCompare(b.plant));
  return {id,asOf:now,needed:current.backorder,options};
}

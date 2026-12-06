import type { Desk } from "../core/database.js";
import { phases,type Slot,type Stock,type Wave } from "../core/entities.js";
import { clash,fields,hour,key,keys,number,one,overlap,period,sum,text } from "../core/input.js";
import { packingExtraGrams } from "./packing.js";
import { reservations } from "../orders/allocation.js";

export function slot(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","dock","plant","route","markets","stage","from","until","maxGrams","maxUnits"]);
  const range=period(b.from,b.until);
  const dock=key(b.dock,"月台");
  const plant=key(b.plant,"园区");
  if(range.from<now || range.until-range.from>12*hour) {
    clash("bad_slot_time","月台窗口需从当前开始或以后开始，最长十二小时");
  }
  const conflict=desk.list("slots").find(s=>s.dock===dock && s.plant===plant && s.blockedAt===null
    && overlap(range.from,range.until,s.from,s.until));
  if(conflict) {
    clash("dock_overlap","同园区月台已有相交预约",{slot:conflict.id});
  }
  return desk.add("slots",{
    id:key(b.id,"月台时段"),dock,plant,route:key(b.route,"线路"),markets:keys(b.markets,"市场",12),
    stage:one(b.stage,phases,"装运区域"),...range,
    maxGrams:number(b.maxGrams,"重量上限",1,100_000_000),
    maxUnits:number(b.maxUnits,"装运台数",1,300),blockedAt:null,
  });
}

export function units(desk:Desk,wave:Wave) {
  return reservations(desk,wave.reservations).map(r=>desk.need("stock",r.serial));
}

export function loadFor(desk:Desk,known:Stock[]) {
  return {units:known.length,grams:sum(known,x=>desk.need("products",x.product).grams)};
}

export function slotLoad(desk:Desk,row:Slot,excluding?:string) {
  const waves=desk.match("waves","slot",row.id)
    .filter(x=>x.id!==excluding && (x.status==="cleared" || x.status==="handed"));
  const load=loadFor(desk,waves.flatMap(wave=>units(desk,wave)));
  return {...load,grams:load.grams+sum(waves,x=>packingExtraGrams(desk,x))};
}

export function checkCapacity(desk:Desk,window:Slot,current:Stock[],waveId?:string,tare=0) {
  const present=slotLoad(desk,window,waveId);
  const addition=loadFor(desk,current);
  addition.grams+=tare;
  if(present.units+addition.units>window.maxUnits || present.grams+addition.grams>window.maxGrams) {
    clash("slot_full","月台合同承载不足",{present,addition});
  }
  return {present,addition};
}

export function suspendSlot(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","reason"]);
  const row=desk.need("slots",key(b.id,"月台时段"));
  const reason=text(b.reason,"停用原因");
  if(row.blockedAt!==null || now>=row.until) {
    clash("slot_inactive","该时段无法再次停用");
  }
  const affected=desk.match("waves","slot",row.id).filter(w=>w.status==="cleared" || w.status==="draft");
  row.blockedAt=now;
  desk.save("slots",row);
  return {slot:row,reason,affected:affected.map(w=>w.id)};
}

export function dockSchedule(desk:Desk,plant:string,from:number,until:number) {
  return desk.list("slots").filter(s=>s.plant===plant && overlap(s.from,s.until,from,until))
    .sort((a,b)=>a.from-b.from || a.id.localeCompare(b.id)).map(s=>{
      const taken=slotLoad(desk,s);
      return {
        ...s,committed:taken,remaining:{units:s.maxUnits-taken.units,grams:s.maxGrams-taken.grams},
        waves:desk.match("waves","slot",s.id).map(({id,status})=>({id,status})),
      };
    });
}

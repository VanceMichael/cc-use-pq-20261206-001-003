import type { Desk } from "../core/database.js";
import { phases, type Inspection, type Product, type Stock } from "../core/entities.js";
import { clash,different,fields,key,keys,number,one,sequence,text } from "../core/input.js";

export function catalogue(desk:Desk,input:unknown) {
  const b=fields(input,["id","family","configuration","grams","stages","markets"]);
  const product:Product={
    id:key(b.id,"商品"),family:key(b.family,"系列"),
    configuration:text(b.configuration,"配置"),grams:number(b.grams,"单台重量",1,2_000_000),
    stages:different(sequence(b.stages,2,x=>one(x,phases,"仓位范围")),"仓位范围"),
    markets:keys(b.markets,"市场",30),
  };
  return desk.add("products",product);
}

export function receive(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["lot","product","plant","serials"]);
  const lot=key(b.lot,"批次");
  const product=desk.need("products",key(b.product,"货品"));
  const plant=key(b.plant,"园区");
  const existing=desk.match("stock","lot",lot);
  if(existing.some(row=>row.origin!==plant || row.product!==product.id)) {
    clash("lot_scope","同一生产批次须对应同一个产品和园区");
  }
  const serials=keys(b.serials,"序列号",120);
  return serials.map(id=>desk.add("stock",{
    id,lot,product:product.id,plant,origin:plant,movement:null,receivedAt:now,lastInspection:null,status:"awaiting",
  }));
}

export function available(stock:Stock,desk:Desk,now:number) {
  if(stock.status!=="usable" || stock.movement!==null || underHold(desk,stock)) {
    return false;
  }
  return !desk.match("reservations","serial",stock.id).some(r=>r.state==="live" && now<r.expires);
}

export function examine(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","serial","result","reference","notes"]);
  const stock=desk.need("stock",key(b.serial,"序列号"));
  if(stock.movement!==null && desk.need("moves",stock.movement).state==="in_transit") {
    clash("serial_in_transit","在途货物未到能实际检验的园区");
  }
  if(stock.status==="handed") {
    clash("already_handed","已离场的货物须从收件和售后记录办理");
  }
  const old=stock.lastInspection ? desk.need("inspections",stock.lastInspection) : null;
  if(now<stock.receivedAt || (old && now<old.at)) {
    clash("inspection_time","不能回写过往的检验时点");
  }
  const finding:Inspection={
    id:key(b.id,"检验"),serial:stock.id,at:now,
    result:one(b.result,["usable","hold"] as const,"检验结论"),
    reference:key(b.reference,"检验凭证"),notes:text(b.notes,"说明"),
  };
  desk.add("inspections",finding);
  stock.status=finding.result;
  stock.lastInspection=finding.id;
  desk.save("stock",stock);
  return {finding,stock};
}

export function floorStatus(desk:Desk,lot:string,now:number) {
  return desk.match("stock","lot",lot).map(stock=>{
    const inspections=desk.match("inspections","serial",stock.id)
      .sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id));
    const committed=desk.match("reservations","serial",stock.id)
      .filter(r=>r.state==="live" && now<r.expires);
    return {
      serial:stock.id,plant:stock.plant,origin:stock.origin,movement:stock.movement,
      quarantine:underHold(desk,stock),lastInspection:stock.lastInspection,status:stock.status,
      reservable:available(stock,desk,now),inspectionHistory:inspections,committed,
    };
  });
}

export function underHold(desk:Desk,stock:Stock) {
  return desk.match("lotHolds","lot",stock.lot).some(x=>x.closedAt===null);
}

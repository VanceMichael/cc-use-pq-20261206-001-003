import type { Desk } from "../core/database.js";
import type { Pack,Wave } from "../core/entities.js";
import { clash,fields,key,keys,number,one,sum,text } from "../core/input.js";

export function packsFor(desk:Desk,wave:Wave) {
  return desk.match("packs","wave",wave.id).filter(x=>x.revision===wave.revision && x.retiredAt===null);
}

function manifest(desk:Desk,wave:Wave) {
  return wave.reservations.map(id=>desk.need("reservations",id).serial);
}

function goodsGrams(desk:Desk,serials:string[]) {
  return sum(serials,serial=>desk.need("products",desk.need("stock",serial).product).grams);
}

export function preparePack(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","wave","serials","tare","placement"]);
  const wave=desk.need("waves",key(b.wave,"装运单"));
  const keyId=key(b.id,"包装标识");
  const serials=keys(b.serials,"包装货物",120).sort();
  const tare=number(b.tare,"包装自重",1,5_000_000);
  const placement=one(b.placement,["pallet","carton"] as const,"包装方式");
  if(wave.status!=="draft") {
    clash("not_packable","仅草稿装运单可以登记包装分组");
  }
  const reserved=new Set(manifest(desk,wave));
  if(serials.some(x=>!reserved.has(x))) {
    clash("pack_wrong_wave","包装货物未归入该装运草稿");
  }
  const other=packsFor(desk,wave).flatMap(pack=>pack.serials);
  const overlap=serials.find(x=>other.includes(x));
  if(overlap) {
    clash("serial_already_packed","同一装运单内一个序列号只能属于一个包装组",{serial:overlap});
  }
  const record:Pack={id:keyId,wave:wave.id,revision:wave.revision,serials,tare,
    preparedAt:now,placement,check:null,retiredAt:null};
  return {...desk.add("packs",record),expectedGross:goodsGrams(desk,serials)+tare};
}

export function checkPack(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","grams","reference","result"]);
  const pack=desk.need("packs",key(b.id,"包装"));
  const wave=desk.need("waves",pack.wave);
  const actual=number(b.grams,"实际称重",1,100_000_000);
  const reference=key(b.reference,"现场复核报告");
  const outcome=one(b.result,["accepted","rejected"] as const,"包装复核");
  if(wave.status!=="draft" || pack.revision!==wave.revision || pack.retiredAt!==null || pack.check!==null) {
    clash("pack_frozen","仅未核验的当前包装组可以登记结果");
  }
  const expected=goodsGrams(desk,pack.serials)+pack.tare;
  // Approved samples use a tolerance defined by this office's fixture contract.
  const tolerance=Math.max(50,Math.ceil(expected/100));
  const result=outcome==="accepted" && Math.abs(actual-expected)<=tolerance ? "accepted" : "rejected";
  if(desk.list("packs").some(x=>x.check?.reference===reference)) {
    clash("pack_reference_reused","称重复核凭据已用于另一包装组");
  }
  pack.check={result,at:now,grams:actual,reference};
  return {pack:desk.save("packs",pack),expected,tolerance};
}

export function voidPack(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","reason"]);
  const pack=desk.need("packs",key(b.id,"包装"));
  const wave=desk.need("waves",pack.wave);
  const reason=text(b.reason,"拆组原因");
  if(wave.status!=="draft" || pack.revision!==wave.revision || pack.retiredAt!==null) {
    clash("pack_frozen","只有当前草稿能拆组");
  }
  pack.retiredAt=now;
  return {pack:desk.save("packs",pack),reason};
}

export function packingProof(desk:Desk,wave:Wave,required:boolean) {
  const packs=packsFor(desk,wave);
  if(!required && !packs.length) {
    return [];
  }
  const covered=new Set(packs.flatMap(x=>x.serials));
  const remaining=manifest(desk,wave).filter(serial=>!covered.has(serial));
  const rejected=packs.filter(x=>x.check?.result!=="accepted");
  if(remaining.length || rejected.length || !packs.length) {
    clash("packing_incomplete","货物尚未全部经过当前版本包装核对",
      {unpacked:remaining,rejected:rejected.map(x=>x.id)});
  }
  return packs.map(x=>({id:x.id,serials:x.serials,reference:x.check!.reference,grams:x.check!.grams}));
}

export function packingExtraGrams(desk:Desk,wave:Wave) {
  const members=packsFor(desk,wave);
  return sum(members,x=>x.check?.result==="accepted" ?
    Math.max(x.tare,x.check.grams-goodsGrams(desk,x.serials)) : x.tare);
}

export function packingView(desk:Desk,id:string) {
  const wave=desk.need("waves",id);
  const old=desk.match("packs","wave",wave.id).filter(x=>x.revision!==wave.revision || x.retiredAt!==null);
  const current=packsFor(desk,wave);
  const exactMembers=new Set(current.flatMap(x=>x.serials));
  return {
    wave:wave.id,revision:wave.revision,history:old,current,
    pending:manifest(desk,wave).filter(x=>!exactMembers.has(x)),
    verifiedWeight:sum(current.filter(p=>p.check?.result==="accepted"),p=>p.check!.grams),
  };
}

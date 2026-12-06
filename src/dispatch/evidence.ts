import type { Desk } from "../core/database.js";
import { evidenceTypes,type Evidence,type Wave } from "../core/entities.js";
import { clash,fields,fingerprint,invalid,key,one,text,timestamp } from "../core/input.js";

export function putDocument(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","wave","type","digest","validUntil"]);
  const wave=desk.need("waves",key(b.wave,"装运单"));
  const type=one(b.type,evidenceTypes,"文件用途");
  const digest=text(b.digest,"文件摘要",64);
  const validUntil=timestamp(b.validUntil,"证据有效期");
  if(!/^[a-f0-9]{64}$/.test(digest)) {
    invalid("仅接受小写十六进制 SHA-256 文件摘要");
  }
  if(wave.status!=="draft" || validUntil<=now) {
    clash("wave_documents_locked","仅草稿可登记未过期的文件");
  }
  const active=activeDocuments(desk,wave,now).find(x=>x.type===type);
  if(active) {
    clash("document_type_exists","同一版本一个文件类型只接受一份有效依据",{document:active.id});
  }
  const row:Evidence={
    id:key(b.id,"文件批件"),wave:wave.id,type,digest,validUntil,revision:wave.revision,
    addedAt:now,withdrawnAt:null,
  };
  return desk.add("evidence",row);
}

export function activeDocuments(desk:Desk,wave:Wave,at:number) {
  return desk.match("evidence","wave",wave.id)
    .filter(row=>row.revision===wave.revision && row.withdrawnAt===null && row.addedAt<=at && row.validUntil>at)
    .sort((a,b)=>a.type.localeCompare(b.type)||a.id.localeCompare(b.id));
}

export function retractDocument(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","reason"]);
  const doc=desk.need("evidence",key(b.id,"文件"));
  const reason=text(b.reason,"撤回原因");
  const wave=desk.need("waves",doc.wave);
  if(doc.withdrawnAt!==null || !["draft","cleared"].includes(wave.status) || doc.revision!==wave.revision) {
    clash("document_inactive","该文件版本已经停止变更");
  }
  doc.withdrawnAt=now;
  return {document:desk.save("evidence",doc),reason};
}

export function documentSeal(desk:Desk,wave:Wave,at:number,inspections:string[],packing:unknown) {
  const contract=desk.need("agreements",desk.need("orders",wave.order).agreement);
  const documents=activeDocuments(desk,wave,at);
  const missing=contract.require.filter(kind=>!documents.some(doc=>doc.type===kind));
  if(missing.length) {
    clash("documents_missing","有文件未登记、过期或已经撤回",{missing});
  }
  const list=documents.map(d=>[d.id,d.type,d.digest,d.validUntil]);
  const seal=fingerprint({
    wave:wave.id,slot:wave.slot,revision:wave.revision,order:wave.order,
    reservations:wave.reservations,list,inspections,packing,
  });
  return {seal,documents:documents.map(x=>x.id)};
}

export function archivedDocuments(desk:Desk,wave:Wave) {
  return desk.match("evidence","wave",wave.id)
    .sort((a,b)=>a.revision-b.revision || a.type.localeCompare(b.type) || a.addedAt-b.addedAt);
}

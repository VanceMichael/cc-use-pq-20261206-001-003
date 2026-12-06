import { journeyForWave,receivingAllowed } from "../dispatch/tracking.js";
import type { Desk } from "../core/database.js";
import type { ContractOrder, Dispute, Offer, ReceiverNotice, Wave } from "../core/entities.js";
import { clash,day,denied,fields,key,one,text,timestamp } from "../core/input.js";

export function recordOffer(desk:Desk,wave:Wave,order:ContractOrder,serials:string[],now:number,receipt:string) {
  const terms=desk.need("agreements",order.agreement);
  const sent:Offer={
    id:wave.id,wave:wave.id,order:order.id,customer:order.customer,market:order.market,carrierReceipt:receipt,
    serials,shippedAt:now,amount:terms.unit*serials.length,currency:terms.currency,
  };
  desk.add("offers",sent);
  desk.add("postings",{
    id:"charge."+wave.id,order:sent.order,wave:sent.wave,customer:sent.customer,
    caseId:null,kind:"charge",amount:sent.amount,currency:sent.currency,at:now,batch:null,
  });
  return sent;
}

export function isCustomer(desk:Desk,wave:string,customer:string) {
  const shipped=desk.need("offers",wave);
  if(shipped.customer!==customer) {
    denied();
  }
  return shipped;
}

export function reportReceipt(desk:Desk,input:unknown,now:number,customer:string) {
  const b=fields(input,["id","wave","serial","grade","at","reference"]);
  const shipped=isCustomer(desk,key(b.wave,"交运记录"),customer);
  const serial=key(b.serial,"设备序列号");
  const time=timestamp(b.at,"收件点实际办理时间");
  if(!shipped.serials.includes(serial) || time<shipped.shippedAt || time>now || now>=shipped.shippedAt+30*day) {
    clash("receipt_outside_shipment","货物不在交运记录中，或签收时间不符合凭据");
  }
  receivingAllowed(desk,shipped.wave,time);
  const notice=desk.match("notices","wave",shipped.wave).find(x=>x.serial===serial);
  if(notice) {
    clash("receipt_recorded","该货物已有正式收件说明",{notice:notice.id});
  }
  const record:ReceiverNotice={
    id:key(b.id,"收件记录"),wave:shipped.id,customer,serial,at:time,
    grade:one(b.grade,["accepted","missing","unusable"] as const,"收件情况"),
    reference:key(b.reference,"收件凭据"),
  };
  desk.add("notices",record);
  if(record.grade==="accepted") {
    return {record,dispute:null};
  }
  const order=desk.need("orders",shipped.order);
  const terms=desk.need("agreements",order.agreement);
  const dispute:Dispute={
    id:record.id,notice:record.id,wave:shipped.id,order:order.id,serial,state:"open",
    amount:terms.unit,currency:shipped.currency,openedAt:now,closedAt:null,decision:null,
  };
  return {record,dispute:desk.add("disputes",dispute)};
}

export function resolveClaim(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","resolution","decision"]);
  const issue=desk.need("disputes",key(b.id,"售后记录"));
  const resolution=one(b.resolution,["credit","reject"] as const,"处理结论");
  const decision=text(b.decision,"处理依据");
  if(issue.state!=="open" || now<issue.openedAt) {
    clash("claim_decided","此事项已有审定结果");
  }
  const offer=desk.need("offers",issue.wave);
  issue.state=resolution==="credit" ? "credited" : "rejected";
  issue.closedAt=now;
  issue.decision=decision;
  desk.save("disputes",issue);
  const credit=resolution==="credit" ? desk.add("postings",{
    id:"credit."+issue.id,order:issue.order,wave:issue.wave,customer:offer.customer,
    caseId:issue.id,kind:"credit",amount:-issue.amount,currency:issue.currency,at:now,batch:null,
  }) : null;
  return {issue,credit};
}

export function customerShipment(desk:Desk,id:string,customer:string) {
  const offer=isCustomer(desk,id,customer);
  const recorded=desk.match("notices","wave",offer.wave);
  const cases=desk.match("disputes","order",offer.order).filter(x=>x.wave===offer.wave);
  return {
    offer,
    shipping:journeyForWave(desk,offer.wave)?.points??null,
    receipts:offer.serials.map(serial=>{
      const notice=recorded.find(x=>x.serial===serial);
      const dispute=cases.find(x=>x.serial===serial);
      return {serial,notice:notice??null,dispute:dispute??null};
    }),
  };
}

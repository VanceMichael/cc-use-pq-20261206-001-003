import type { Desk } from "../core/database.js";
import type { Bill,Posting } from "../core/entities.js";
import { businessDay,clash,day,denied,fields,key,one,sum,timestamp,within } from "../core/input.js";

function matchDay(desk:Desk,customer:string,currency:string,at:number) {
  if(at!==businessDay(at)) {
    clash("not_business_day","结算日以北京时间零点为边界");
  }
  return desk.match("postings","customer",customer)
    .filter(row=>row.currency===currency && within(row.at,at,at+day))
    .sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id));
}

export function statementDay(desk:Desk,customer:string,currency:string,at:number) {
  const entries=matchDay(desk,customer,currency,at);
  const bills=desk.match("bills","customer",customer).filter(row=>row.day===at && row.currency===currency);
  return {customer,currency,day:at,entries,bills,net:sum(entries,x=>x.amount),
    waiting:sum(entries.filter(x=>x.batch===null),x=>x.amount)};
}

export function issueBill(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","customer","currency","day"]);
  const customer=key(b.customer,"客户");
  const currency=one(b.currency,["CNY","USD","EUR"] as const,"币种");
  const cycle=timestamp(b.day,"账期");
  if(cycle+day>now) {
    clash("day_open","记账日尚未结束");
  }
  const entries=matchDay(desk,customer,currency,cycle).filter(row=>row.batch===null);
  if(!entries.length) {
    clash("statement_empty","这一天没有可出单的分录");
  }
  const bill:Bill={
    id:key(b.id,"清单"),customer,currency,day:cycle,issuedAt:now,acknowledgedAt:null,
    amounts:entries.map(x=>x.id),net:sum(entries,x=>x.amount),
  };
  desk.add("bills",bill);
  for(const row of entries) {
    row.batch=bill.id;
    desk.save("postings",row);
  }
  return bill;
}

export function verifyBill(bill:Bill,entries:Posting[]) {
  return bill.amounts.length===entries.length && sum(entries,x=>x.amount)===bill.net
    && entries.every((entry,i)=>entry.id===bill.amounts[i] && entry.customer===bill.customer &&
      entry.currency===bill.currency && entry.batch===bill.id && businessDay(entry.at)===bill.day);
}

export function billDetail(desk:Desk,id:string,customer?:string) {
  const bill=desk.need("bills",id);
  if(customer && bill.customer!==customer) {
    denied();
  }
  const entries=bill.amounts.map(x=>desk.need("postings",x));
  return {bill,entries,balanced:verifyBill(bill,entries)};
}

export function acknowledgeBill(desk:Desk,input:unknown,now:number,customer:string) {
  const b=fields(input,["id"]);
  const result=billDetail(desk,key(b.id,"清单"),customer);
  if(!result.balanced || now<result.bill.issuedAt) {
    clash("statement_inconsistent","清单明细或签收时间不能核对");
  }
  if(result.bill.acknowledgedAt===null) {
    result.bill.acknowledgedAt=now;
    desk.save("bills",result.bill);
  }
  return result;
}

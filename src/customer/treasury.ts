import type { Desk } from "../core/database.js";
import type { Bill,PaymentAllocation,Remittance } from "../core/entities.js";
import { clash,fields,key,number,one,sum,text,timestamp,within } from "../core/input.js";
import { billDetail } from "./billing.js";

const currencies=["CNY","USD","EUR"] as const;

function applied(entries:PaymentAllocation[]) {
  return sum(entries.filter(row=>row.releasedAt===null),row=>row.cents);
}
function uses(desk:Desk,cash:Remittance) {
  return desk.match("allocations","remittance",cash.id);
}
function appliedToBill(desk:Desk,bill:Bill) {
  return applied(desk.match("allocations","bill",bill.id));
}

export function receivePayment(desk:Desk,input:unknown,now:number) {
  const body=fields(input,["id","customer","currency","cents","creditedAt","transferReference"]);
  const customer=key(body.customer,"付款方");
  const currency=one(body.currency,currencies,"到账币种");
  const credited=timestamp(body.creditedAt,"银行到账时点");
  const transfer=key(body.transferReference,"银行收款凭证");
  if(!desk.match("agreements","customer",customer).some(x=>x.currency===currency)) {
    clash("unknown_payment_scope","付款方或币种没有已登记贸易约定");
  }
  if(credited>now || desk.list("remittances").some(x=>x.transferReference===transfer)) {
    clash("payment_duplicate","银行凭证已登记或到账时点在未来");
  }
  const row:Remittance={
    id:key(body.id,"收款记录"),customer,currency,cents:number(body.cents,"到账金额",1,100_000_000_000),
    creditedAt:credited,receivedAt:now,transferReference:transfer,revokedAt:null,
  };
  return desk.add("remittances",row);
}

export function applyPayment(desk:Desk,input:unknown,now:number) {
  const body=fields(input,["id","remittance","bill","cents"]);
  const remit=desk.need("remittances",key(body.remittance,"收款记录"));
  const {bill,balanced}=billDetail(desk,key(body.bill,"清单"));
  const cents=number(body.cents,"冲抵金额",1,100_000_000_000);
  if(!balanced || remit.revokedAt!==null || bill.customer!==remit.customer || bill.currency!==remit.currency ||
      bill.acknowledgedAt===null || bill.acknowledgedAt>now || remit.receivedAt>now) {
    clash("payment_incompatible","仅可冲抵同客户同币种且已确认的有效清单");
  }
  const balance=remit.cents-applied(uses(desk,remit));
  const outstanding=bill.net-appliedToBill(desk,bill);
  if(cents>balance || cents>outstanding) {
    clash("payment_limit","所报金额超过实收余额或清单待收金额",{balance,outstanding});
  }
  const entry:PaymentAllocation={
    id:key(body.id,"冲抵记录"),remittance:remit.id,bill:bill.id,cents,enteredAt:now,releasedAt:null,reason:null,
  };
  desk.add("allocations",entry);
  return {entry,unapplied:balance-cents,outstanding:outstanding-cents};
}

export function unapplyPayment(desk:Desk,input:unknown,now:number) {
  const body=fields(input,["id","reason"]);
  const row=desk.need("allocations",key(body.id,"冲抵记录"));
  const remit=desk.need("remittances",row.remittance);
  const bill=desk.need("bills",row.bill);
  const reason=text(body.reason,"冲抵更正依据");
  if(row.releasedAt!==null || remit.revokedAt!==null || now<row.enteredAt) {
    clash("cannot_unapply","这笔冲抵已经撤回、到账已撤销或时间无效");
  }
  row.releasedAt=now;
  row.reason=reason;
  desk.save("allocations",row);
  return {entry:row,outstanding:bill.net-appliedToBill(desk,bill),unapplied:remit.cents-applied(uses(desk,remit))};
}

export function revokePayment(desk:Desk,input:unknown,now:number) {
  const body=fields(input,["id","reason"]);
  const row=desk.need("remittances",key(body.id,"收款记录"));
  const reason=text(body.reason,"银行撤回证明");
  if(row.revokedAt!==null || now<row.receivedAt || applied(uses(desk,row))!==0) {
    clash("payment_already_allocated","实际到账已经撤回或者需要逐笔撤回冲抵");
  }
  row.revokedAt=now;
  return {payment:desk.save("remittances",row),reason};
}

function paymentSummary(desk:Desk,row:Remittance) {
  const allocations=uses(desk,row).sort((a,b)=>a.enteredAt-b.enteredAt || a.id.localeCompare(b.id));
  const total=applied(allocations);
  return {payment:row,allocations,applied:total,unapplied:row.revokedAt===null ? row.cents-total : 0};
}

export function openBalances(desk:Desk,customer:string,currency:string,from:number,until:number) {
  const payments=desk.match("remittances","customer",customer).filter(row=>row.currency===currency);
  const signed=desk.match("bills","customer",customer).filter(x=>x.currency===currency && x.acknowledgedAt!==null);
  const balances=signed.map(bill=>{
    const covered=appliedToBill(desk,bill);
    return {bill:bill.id,issuedAt:bill.issuedAt,signAt:bill.acknowledgedAt,charge:bill.net,
      applied:covered,outstanding:Math.max(0,bill.net-covered),credit:Math.max(0,-bill.net)};
  }).sort((a,b)=>a.issuedAt-b.issuedAt || a.bill.localeCompare(b.bill));
  const items=payments.filter(row=>within(row.creditedAt,from,until)).map(row=>paymentSummary(desk,row));
  const available=payments.filter(row=>row.revokedAt===null).map(row=>paymentSummary(desk,row));
  return {customer,currency,from,until,balances,periodRemittances:items,
    outstanding:sum(balances,x=>x.outstanding),unassigned:sum(available,x=>x.unapplied)};
}

export function moneyChecks(desk:Desk) {
  const issues:Array<{subject:string;reason:string;observed:number}>=[];
  for(const remittance of desk.list("remittances")) {
    const rows=uses(desk,remittance);
    const total=applied(rows);
    if(total>remittance.cents || remittance.revokedAt!==null && total!==0) {
      issues.push({subject:remittance.id,reason:"汇款分摊超出实际到账",observed:total});
    }
    for(const row of rows.filter(x=>x.releasedAt===null)) {
      const bill=desk.need("bills",row.bill);
      if(bill.customer!==remittance.customer || bill.currency!==remittance.currency ||
          bill.acknowledgedAt===null || row.enteredAt<bill.acknowledgedAt) {
        issues.push({subject:row.id,reason:"冲抵对象、币种或清单确认有误",observed:row.cents});
      }
    }
  }
  for(const bill of desk.list("bills")) {
    const total=appliedToBill(desk,bill);
    if(total>Math.max(0,bill.net)) {
      issues.push({subject:bill.id,reason:"已冲抵超出签收清单",observed:total});
    }
  }
  return issues;
}

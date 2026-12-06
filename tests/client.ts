import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync,rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Desk } from "../src/core/database.js";
import { hour,day } from "../src/core/input.js";
import { serve } from "../src/server.js";

export const start=Date.parse("2026-12-10T08:00:00+08:00");
export const midnight=start-8*hour;
export const tomorrow=midnight+day;
export const departure=start+hour;
export const deadline=start+8*hour;
export const hash="a".repeat(64);
type Role="sales"|"floor"|"dispatch"|"documents"|"customer"|"finance"|"other";
const roles:Role[]=["sales","floor","dispatch","documents","customer","finance","other"];
const credentials=roles.map(role=>({
  id:role==="customer"?"importer-eu":role==="other"?"importer-other":role,
  role:role==="other"?"customer":role,token:"only-for-test-frozen-"+role,
}));
type Input=Record<string,unknown>;
type Options={key?:string;raw?:string;contentType?:string;method?:string};

export async function office() {
  const directory=mkdtempSync(join(tmpdir(),"export-desk-test-"));
  const path=join(directory,"cargo.sqlite");
  let desk:Desk;
  let app:ReturnType<typeof serve>;
  let address:string;
  let now=start;
  let serial=0;

  async function open() {
    desk=new Desk(path);
    app=serve(desk,credentials,()=>now);
    app.listen(0,"127.0.0.1");
    await once(app,"listening");
    address="http://127.0.0.1:"+(app.address() as AddressInfo).port;
  }
  async function stop() {
    await new Promise<void>((resolve,reject)=>app.close(error=>error ? reject(error) : resolve()));
    desk.close();
  }
  async function send(route:string,who?:Role,body?:Input,options:Options={}) {
    const headers:Record<string,string>={};
    if(who) headers.Authorization="Bearer only-for-test-frozen-"+who;
    const post=body!==undefined || options.raw!==undefined || options.method==="POST";
    if(post) {
      headers["Idempotency-Key"]=options.key??"operation-"+ ++serial;
      headers["Content-Type"]=options.contentType??"application/json";
    }
    const result=await fetch(address+route,{method:options.method??(post?"POST":"GET"),
      headers,body:options.raw??(body===undefined?undefined:JSON.stringify(body))});
    return {code:result.status,body:await result.json()};
  }
  await open();
  return {
    send,
    async get(route:string,who?:Role):Promise<any> {
      const result=await send(route,who);
      assert.equal(result.code,200,JSON.stringify(result.body));
      return result.body;
    },
    async create(route:string,who:Role,value:Input,key?:string):Promise<any> {
      const result=await send(route,who,value,{key});
      assert.equal(result.code,201,JSON.stringify(result.body));
      assert.equal(result.body.replay,false);
      return result.body.data;
    },
    async reject(route:string,who:Role,value:Input,error:string,code=409):Promise<any> {
      const result=await send(route,who,value);
      assert.equal(result.code,code,JSON.stringify(result.body));
      assert.equal(result.body.error,error);
      return result.body;
    },
    async close() {
      await stop();
      rmSync(directory,{recursive:true,force:true});
    },
    async restart() {
      await stop();
      await open();
    },
    advance(time:number) {
      assert.ok(time>=now);
      now=time;
    },
  };
}
export type Office=Awaited<ReturnType<typeof office>>;

export function product(id="eu-1",extra:Input={}) {
  return {id,family:"portable",configuration:"便携款欧版",grams:8000,stages:["normal"],markets:["eu"],...extra};
}
export function inspection(serial:string,id=serial+"-good",result="usable") {
  return {id,serial,result,reference:id+"-test",notes:result==="usable"?"复核合格":"保留待查"};
}
export function term(id="eu-standard",extra:Input={}) {
  return {id,customer:"importer-eu",market:"eu",product:"eu-1",starts:start-10*hour,ends:tomorrow,
    currency:"EUR",unit:130000,require:["market"],...extra};
}
export function order(id="order-1",extra:Input={}) {
  return {id,agreement:"eu-standard",count:2,partial:true,due:deadline,...extra};
}
export function window(id="window-1",extra:Input={}) {
  return {id,dock:"east-1",plant:"shenzhen",route:"coastal-eu",markets:["eu"],stage:"normal",
    from:departure,until:departure+hour,maxGrams:48000,maxUnits:6,...extra};
}
export function reserve(id="hold",orderId="order-1",extra:Input={}) {
  return {id,order:orderId,plant:"shenzhen",count:2,expires:deadline,...extra};
}
export function document(id:string,wave:string,type="market",extra:Input={}) {
  return {id,wave,type,digest:hash,validUntil:deadline,...extra};
}
export async function seed(client:Office,options:{serials?:string[];rule?:Input;contract?:Input}={}) {
  const serials=options.serials??["desk-1","desk-2","desk-3","desk-4"];
  await client.create("/sales/products","sales",product());
  await client.create("/sales/agreements","sales",term("eu-standard",options.rule));
  await client.create("/sales/orders","sales",order("order-1",options.contract));
  await client.create("/floor/receive","floor",{lot:"lot-A",product:"eu-1",plant:"shenzhen",serials});
  for(const serial of serials) {
    await client.create("/floor/inspect","floor",inspection(serial));
  }
  return serials;
}

export async function wave(client:Office,options:{slot?:Input;hold?:Input;ids?:string[];attach?:boolean}={}) {
  await client.create("/dispatch/slots","dispatch",window("window-1",options.slot));
  const held=await client.create("/floor/reserve","floor",reserve("hold","order-1",options.hold));
  const ids=options.ids??held.map((x:{id:string})=>x.id);
  const draft=await client.create("/dispatch/waves","dispatch",{id:"wave-1",order:"order-1",slot:"window-1",reservations:ids});
  if(options.attach!==false) {
    await client.create("/documents/register","documents",document("market-first","wave-1"));
  }
  return {draft,held,ids};
}

export async function shipped(client:Office,serials=["desk-1","desk-2"]) {
  await wave(client);
  const cleared=await client.create("/dispatch/clear","dispatch",{id:"wave-1"});
  client.advance(departure);
  return client.create("/dispatch/handover","dispatch",{
    id:"wave-1",seal:cleared.wave.seal,receipt:"carrier-final",serials,
  });
}

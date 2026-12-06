import { createHash,timingSafeEqual } from "node:crypto";
import { denied,Fault,fields,key,one,sequence,text } from "./input.js";

export const roles=["sales","floor","dispatch","documents","customer","finance"] as const;
export type Role=typeof roles[number];
export interface Actor {
  id:string;
  role:Role;
}
function digest(input:string) {
  return createHash("sha256").update(input).digest();
}

export function access(source:unknown) {
  const credentials=sequence(source,1000,value=>{
    const data=fields(value,["id","role","token"]);
    const token=text(data.token,"凭据",128);
    if(!/^[a-zA-Z0-9_.~-]{24,128}$/.test(token)) {
      throw new Error("凭据格式无效");
    }
    return {id:key(data.id),role:one(data.role,roles,"岗位"),digest:digest(token)};
  },0);
  if(new Set(credentials.map(x=>x.digest.toString("hex"))).size!==credentials.length) {
    throw new Error("凭据重复");
  }

  return function authenticate(raw:string|undefined):Actor {
    const header=/^Bearer ([A-Za-z0-9_.~-]{24,128})$/.exec(raw??"");
    const token=header && digest(header[1]);
    const item=token && credentials.find(x=>timingSafeEqual(x.digest,token));
    if(!item) {
      throw new Fault(401,"not_authenticated","请提供相应岗位凭据");
    }
    return {id:item.id,role:item.role};
  };
}

export function allow(actor:Actor,groups:Role[]) {
  if(!groups.includes(actor.role)) {
    denied();
  }
}

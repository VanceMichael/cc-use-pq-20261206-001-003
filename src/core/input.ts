import { createHash } from "node:crypto";

export class Fault extends Error {
  constructor(public status: number, public code: string, message: string, public detail?: unknown) {
    super(message);
  }
}
export function invalid(message: string): never {
  throw new Fault(422,"invalid_input",message);
}
export function clash(code: string,message: string,detail?: unknown): never {
  throw new Fault(409,code,message,detail);
}
export function missing(label: string,key: string): never {
  throw new Fault(404,"missing",label+"不存在",{key});
}
export function denied(): never {
  throw new Fault(403,"forbidden","当前岗位或合作方不能办理此事项");
}
export const hour=60*60*1000;
export const day=24*hour;
export const maxTime=Date.UTC(2100,0,1);

export type Body=Record<string,unknown>;
export function fields(input: unknown, allowed?: readonly string[]): Body {
  if(input===null || typeof input!=="object" || Array.isArray(input)) {
    invalid("请求需要 JSON 对象");
  }
  const body=input as Body;
  if(allowed && Object.keys(body).some(x=>!allowed.includes(x))) {
    invalid("有意外的字段");
  }
  return body;
}
export function number(value: unknown,label: string,min: number,max: number): number {
  if(typeof value!=="number" || !Number.isSafeInteger(value) || value<min || value>max) {
    invalid(label+"需要范围内的整数");
  }
  return value;
}
export function timestamp(value: unknown,label="时间") {
  return number(value,label,1,maxTime);
}
export function key(value: unknown,label="编号"): string {
  if(typeof value!=="string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value)) {
    invalid(label+"格式无效");
  }
  return value;
}
export function text(value: unknown,label: string,max=240): string {
  if(typeof value!=="string" || !value.trim() || value.trim().length>max) {
    invalid(label+"需要有效文字");
  }
  return value.trim();
}
export function one<T extends string>(value: unknown,possible: readonly T[],label: string): T {
  if(typeof value!=="string" || !possible.includes(value as T)) {
    invalid(label+"不支持");
  }
  return value as T;
}
export function flag(value: unknown,label: string): boolean {
  if(typeof value!=="boolean") {
    invalid(label+"须为布尔值");
  }
  return value;
}
export function sequence<T>(x: unknown,max:number,read:(entry: unknown)=>T,min=1): T[] {
  if(!Array.isArray(x) || x.length<min || x.length>max) {
    invalid("列表长度超出允许范围");
  }
  return x.map(read);
}
export function different<T>(xs: T[],label: string): T[] {
  if(xs.length!==new Set(xs).size) {
    invalid(label+"存在重复");
  }
  return xs;
}
export function keys(input: unknown,label: string,max=100,min=1) {
  return different(sequence(input,max,x=>key(x,label),min),label);
}
export function period(start: unknown,end: unknown) {
  const from=timestamp(start,"起时");
  const until=timestamp(end,"止时");
  if(from>=until) {
    invalid("止时须晚于起时");
  }
  return {from,until};
}
export function overlap(a:number,b:number,c:number,d:number) {
  return a<d && c<b;
}
export function within(at:number,from:number,until:number) {
  return at>=from && at<until;
}
export function businessDay(at:number) {
  const shift=8*hour;
  return Math.floor((at+shift)/day)*day-shift;
}
export function sum<T>(values:readonly T[],size:(line:T)=>number) {
  return values.reduce((n,line)=>n+size(line),0);
}
function stable(input: unknown): unknown {
  if(input===null || typeof input!=="object") {
    return input;
  }
  if(Array.isArray(input)) {
    return input.map(stable);
  }
  const body=input as Body;
  return Object.fromEntries(Object.keys(body).sort().map(name=>[name,stable(body[name])]));
}
export function fingerprint(input: unknown) {
  return createHash("sha256").update(JSON.stringify(stable(input))).digest("hex");
}

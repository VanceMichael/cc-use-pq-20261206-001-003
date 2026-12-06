import type { Desk } from "../core/database.js";
import type { Journey,TransitEvent } from "../core/entities.js";
import { clash,different,fields,key,one,period,sequence,text,timestamp } from "../core/input.js";

function itinerary(value:unknown) {
  const checkpoints=sequence(value,12,raw=>{
    const b=fields(raw,["place","from","until"]);
    return {place:key(b.place,"中转节点"),...period(b.from,b.until)};
  },2);
  different(checkpoints.map(row=>row.place),"中转节点");
  for(let i=1;i<checkpoints.length;i++) {
    if(checkpoints[i-1].until>checkpoints[i].from) {
      clash("overlap_checkpoints","后续节点须在上一节点承诺窗结束后开始");
    }
  }
  return checkpoints;
}

export function establishJourney(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","wave","carrier","checkpoints"]);
  const offer=desk.need("offers",key(b.wave,"已交运装运单"));
  const checkpoints=itinerary(b.checkpoints);
  if(checkpoints[0].from<offer.shippedAt || desk.match("journeys","wave",offer.wave).length) {
    clash("journey_conflict","路线须在交运后开始且每笔交运只登记一条路线");
  }
  if(desk.match("notices","wave",offer.wave).length) {
    clash("already_received","不可在客户已经签收后添加生效的到货门槛");
  }
  const row:Journey={
    id:key(b.id,"路线"),wave:offer.wave,carrier:key(b.carrier,"承运方"),publishedAt:now,checkpoints,
  };
  return desk.add("journeys",row);
}

function history(desk:Desk,id:string) {
  return desk.match("transitEvents","journey",id).sort((a,b)=>a.at-b.at || a.recordedAt-b.recordedAt || a.id.localeCompare(b.id));
}

function locationRecord(history:TransitEvent[],place:string) {
  return history.filter(x=>x.place===place);
}

export function recordTransitEvent(desk:Desk,input:unknown,now:number) {
  const b=fields(input,["id","journey","place","progress","at","reference","reason"]);
  const journey=desk.need("journeys",key(b.journey));
  const offer=desk.need("offers",journey.wave);
  const at=timestamp(b.at,"运输节点发生时点");
  const place=key(b.place,"节点");
  const index=journey.checkpoints.findIndex(x=>x.place===place);
  const event=one(b.progress,["arrival","release","exception","resume"] as const,"运输进展");
  const reference=key(b.reference,"运输凭据");
  if(index<0 || at<offer.shippedAt || at>now) {
    clash("bad_transit_reference","节点须来自当前路线，时间须落在交运到当前之间");
  }
  if(desk.list("transitEvents").some(x=>x.reference===reference)) {
    clash("transit_reference_reused","运输凭据已经入档");
  }
  const ordered=history(desk,journey.id);
  if(ordered.length && at<=ordered.at(-1)!.at) {
    clash("transit_out_of_order","节点事件须晚于已经登记的全程最新事实");
  }
  const current=locationRecord(ordered,place);
  const last=current.at(-1);
  if(event==="arrival") {
    const prior=journey.checkpoints[index-1];
    if(last || (prior && !locationRecord(ordered,prior.place).some(x=>x.progress==="release"))) {
      clash("checkpoint_previous_open","到达前须完成前站且当前点尚未开始");
    }
  } else if(!last || last.progress==="release") {
    clash("checkpoint_closed","只有已到达且未交出的节点开放办理");
  }
  if((event==="release" || event==="exception") && last?.progress==="exception") {
    clash("checkpoint_on_hold","运输争议待恢复，不能重复登记或交出");
  }
  if(event==="resume" && last?.progress!=="exception") {
    clash("checkpoint_not_paused","只有异常挂起的节点可记录恢复");
  }
  const needed=event==="exception" || event==="resume";
  const row:TransitEvent={
    id:key(b.id,"运输事件"),journey:journey.id,place,progress:event,at,recordedAt:now,reference,
    reason:needed ? text(b.reason,"说明") : null,
  };
  return desk.add("transitEvents",row);
}

export function receivingAllowed(desk:Desk,wave:string,at:number) {
  const journey=desk.match("journeys","wave",wave)[0];
  if(!journey) {
    return;
  }
  const final=journey.checkpoints.at(-1)!;
  const completion=locationRecord(history(desk,journey.id),final.place).find(x=>x.progress==="release");
  if(!completion || completion.at>at) {
    clash("transport_open","末站交付尚未完成或收件早于运输交付",{final:final.place});
  }
}

export function journeyForWave(desk:Desk,wave:string) {
  const journey=desk.match("journeys","wave",wave)[0];
  if(!journey) {
    return null;
  }
  const events=history(desk,journey.id);
  const points=journey.checkpoints.map(x=>{
    const rows=locationRecord(events,x.place);
    const arrival=rows.find(e=>e.progress==="arrival");
    const release=rows.find(e=>e.progress==="release");
    const latest=rows.at(-1);
    return {
      place:x.place,from:x.from,until:x.until,
      state:release ? "released" : latest?.progress==="exception" ? "on_hold" : arrival ? "handling" : "awaiting",
      actualArrival:arrival?.at??null,actualRelease:release?.at??null,
      late:release ? release.at>=x.until : null,
    };
  });
  return {id:journey.id,wave,carrier:journey.carrier,points,events};
}

export function carrierDesk(desk:Desk,carrier:string,now:number,from:number,until:number) {
  const active=desk.match("journeys","carrier",carrier).filter(route=>
    route.checkpoints.some(x=>x.from<until && x.until>from));
  const rows=active.map(route=>journeyForWave(desk,route.wave)!);
  const statistics=rows.reduce((count,route)=>{
    const pending=route.points.find(point=>point.state!=="released");
    if(!pending) {
      count.finished++;
    } else if(pending.state==="on_hold") {
      count.paused++;
    } else if(pending.until<=now) {
      count.overdue++;
    } else {
      count.onTime++;
    }
    return count;
  },{finished:0,paused:0,overdue:0,onTime:0});
  return {carrier,from,until,asOf:now,statistics,rows};
}

export function trackingIssues(desk:Desk,now:number) {
  return desk.list("journeys").flatMap(plan=>{
    const journey=journeyForWave(desk,plan.wave)!;
    const next=journey.points.find(x=>x.state!=="released");
    if(!next || (next.state!=="on_hold" && next.until>now)) {
      return [];
    }
    const offer=desk.need("offers",plan.wave);
    const complete=journey.points.filter(x=>x.state==="released").length;
    return [{wave:plan.wave,order:offer.order,carrier:plan.carrier,
      completedStops:complete,lastParty:journey.points[complete-1]?.place??null,
      pendingStop:next.place,status:next.state,overdue:next.until<=now,customer:offer.customer}];
  }).sort((a,b)=>a.wave.localeCompare(b.wave));
}

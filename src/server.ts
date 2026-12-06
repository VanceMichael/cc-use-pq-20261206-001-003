import { readFileSync } from "node:fs";
import { createServer,type IncomingMessage,type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { access,allow } from "./core/access.js";
import { Desk } from "./core/database.js";
import { Fault,fields,key,number,timestamp } from "./core/input.js";
import { lookups,mutations,mutationSubject } from "./http-routes.js";

function output(response:ServerResponse,status:number,data:unknown) {
  const payload=Buffer.from(JSON.stringify(data));
  response.writeHead(status,{"Content-Type":"application/json; charset=utf-8",
    "Content-Length":payload.length,"Cache-Control":"no-store"});
  response.end(payload);
}

async function readBody(request:IncomingMessage) {
  if(!/^application\/json(?:;|$)/i.test(request.headers["content-type"]??"")) {
    request.resume();
    throw new Fault(415,"content_type","请求须使用 JSON");
  }
  const limit=512*1024;
  if(Number(request.headers["content-length"])>limit) {
    request.resume();
    throw new Fault(413,"too_large","请求超出所允许大小");
  }
  const chunks:Buffer[]=[];
  let seen=0;
  for await(const entry of request) {
    const chunk=Buffer.from(entry);
    seen+=chunk.length;
    if(seen<=limit) {
      chunks.push(chunk);
    }
  }
  if(seen>limit) {
    throw new Fault(413,"too_large","请求超出所允许大小");
  }
  try {
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))) as unknown;
  } catch {
    throw new Fault(400,"malformed_json","请求不是有效的 UTF-8 JSON");
  }
}

export function serve(desk:Desk,credentials:unknown,time:()=>number=Date.now) {
  const authenticate=access(credentials);
  return createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    try {
      const url=new URL(req.url??"/","http://localhost");
      if(req.method==="GET" && url.pathname==="/health") {
        desk.read(()=>desk.counts());
        output(res,200,{ok:true});
      } else if(req.method==="GET") {
        const lookup=lookups.get(url.pathname);
        if(!lookup) {
          throw new Fault(404,"route","没有这个查询");
        }
        const actor=authenticate(req.headers.authorization);
        allow(actor,lookup.roles);
        const data=desk.read(()=>lookup.run(desk,url.searchParams,timestamp(time()),actor));
        output(res,200,data);
      } else if(req.method==="POST") {
        const operation=mutations.get(url.pathname);
        if(!operation) {
          throw new Fault(404,"route","没有这项办理");
        }
        const actor=authenticate(req.headers.authorization);
        allow(actor,operation.roles);
        const token=key(req.headers["idempotency-key"],"Idempotency-Key");
        const body=fields(await readBody(req));
        const now=timestamp(time());
        const receipt=desk.change({actor:actor.role+":"+actor.id,route:url.pathname,token,body,now},
          mutationSubject(body,operation),()=>operation.run(desk,body,now,actor));
        output(res,receipt.replay ? 200 : 201,receipt);
      } else {
        res.setHeader("Allow","GET, POST");
        throw new Fault(405,"method","该服务接受 GET 及 POST");
      }
    } catch(error) {
      if(error instanceof Fault) {
        output(res,error.status,{error:error.code,message:error.message,detail:error.detail});
      } else if(error instanceof Error && /database is (?:locked|busy)/i.test(error.message)) {
        res.setHeader("Retry-After","1");
        output(res,503,{error:"busy",message:"请稍后用原凭据重试"});
      } else {
        console.error(error);
        output(res,500,{error:"internal",message:"无法完成办理"});
      }
    }
  });
}

function main() {
  const address=process.env.HOST??"127.0.0.1";
  const credentialFile=process.env.EXPORT_DESK_ACCOUNTS;
  if(!credentialFile && !["127.0.0.1","localhost","::1"].includes(address)) {
    throw new Error("启用外部监听前必须配置岗位凭据");
  }
  const credentials=credentialFile ? JSON.parse(readFileSync(credentialFile,"utf-8")) : [];
  const port=number(Number(process.env.PORT??4173),"端口",0,65535);
  const db=new Desk(process.env.EXPORT_DESK_DB??"office.sqlite");
  try {
    const server=serve(db,credentials);
    server.on("error",error=>{
      console.error(error.message);
      db.close();
      process.exitCode=1;
    });
    server.listen(port,address,()=>console.log("Export desk listening"));
    for(const signal of ["SIGTERM","SIGINT"] as const) {
      process.once(signal,()=>server.close(()=>db.close()));
    }
  } catch(error) {
    db.close();
    throw error;
  }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main();
}

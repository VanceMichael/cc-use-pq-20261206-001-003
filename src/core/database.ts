import { DatabaseSync } from "node:sqlite";
import type { Tables } from "./entities.js";
import { clash, fingerprint, missing } from "./input.js";

type Table=keyof Tables;
const topics:Table[]=[
  "products","agreements","stock","inspections","orders","reservations","slots",
  "waves","evidence","offers","notices","disputes","postings","bills","moves","lotHolds","packs","remittances","allocations","journeys","transitEvents",
];

interface Mutation {
  actor:string;
  route:string;
  token:string;
  body:unknown;
  now:number;
}

export class Desk {
  private storage: DatabaseSync;
  constructor(filename:string) {
    this.storage=new DatabaseSync(filename);
    this.storage.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=3500;
      CREATE TABLE IF NOT EXISTS objects(
        topic TEXT NOT NULL,
        id TEXT NOT NULL,
        content TEXT NOT NULL CHECK(json_valid(content)),
        PRIMARY KEY(topic,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS requests(
        actor TEXT NOT NULL,
        route TEXT NOT NULL,
        token TEXT NOT NULL,
        binding TEXT NOT NULL,
        response TEXT NOT NULL CHECK(json_valid(response)),
        PRIMARY KEY(actor,route,token)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS journal(
        sequence INTEGER PRIMARY KEY,
        subject TEXT NOT NULL,
        actor TEXT NOT NULL,
        route TEXT NOT NULL,
        operated INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS journal_subject ON journal(subject,sequence);
    `);
    const indexes:[Table,string][]=[
      ["slots","plant"],["agreements","customer"],["stock","lot"],["stock","plant"],["inspections","serial"],["reservations","order"],
      ["reservations","serial"],["waves","slot"],["waves","order"],["evidence","wave"],
      ["offers","order"],["notices","wave"],["disputes","order"],["postings","customer"],["bills","customer"],["lotHolds","lot"],["moves","to"],["moves","from"],["packs","wave"],["remittances","customer"],["allocations","remittance"],["allocations","bill"],["journeys","wave"],["journeys","carrier"],["transitEvents","journey"],
    ];
    for(const [topic,attribute] of indexes) {
      this.storage.exec(`CREATE INDEX IF NOT EXISTS ${topic}_${attribute}
        ON objects(topic, json_extract(content,'$.${attribute}'), id)`);
    }
  }

  one<T extends Table>(topic:T,id:string):Tables[T]|undefined {
    const row=this.storage.prepare("SELECT content FROM objects WHERE topic=? AND id=?").get(topic,id);
    return row ? JSON.parse(String(row.content)) as Tables[T] : undefined;
  }

  need<T extends Table>(topic:T,id:string):Tables[T] {
    const row=this.one(topic,id);
    return row??missing(topic,id);
  }

  list<T extends Table>(topic:T):Tables[T][] {
    return this.storage.prepare("SELECT content FROM objects WHERE topic=? ORDER BY id").all(topic)
      .map(row=>JSON.parse(String(row.content)) as Tables[T]);
  }

  match<T extends Table>(topic:T,attribute:keyof Tables[T]& string,criterion:string):Tables[T][] {
    if(!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(attribute)) {
      throw new Error("unsupported property");
    }
    return this.storage.prepare(`SELECT content FROM objects
       WHERE topic=? AND json_extract(content,'$.${attribute}')=? ORDER BY id`).all(topic,criterion)
      .map(row=>JSON.parse(String(row.content)) as Tables[T]);
  }

  add<T extends Table>(topic:T,row:Tables[T]):Tables[T] {
    const change=this.storage.prepare("INSERT OR IGNORE INTO objects VALUES(?,?,?)")
      .run(topic,row.id,JSON.stringify(row));
    if(change.changes!==1) {
      clash("duplicate_id","已存在同编号记录",{topic,id:row.id});
    }
    return row;
  }

  save<T extends Table>(topic:T,row:Tables[T]):Tables[T] {
    const change=this.storage.prepare("UPDATE objects SET content=? WHERE topic=? AND id=?")
      .run(JSON.stringify(row),topic,row.id);
    if(change.changes!==1) {
      missing(topic,row.id);
    }
    return row;
  }

  transaction<T>(action:()=>T):T {
    this.storage.exec("BEGIN IMMEDIATE");
    try {
      const result=action();
      this.storage.exec("COMMIT");
      return result;
    } catch(error) {
      this.storage.exec("ROLLBACK");
      throw error;
    }
  }

  read<T>(action:()=>T):T {
    this.storage.exec("BEGIN");
    try {
      const result=action();
      this.storage.exec("COMMIT");
      return result;
    } catch(error) {
      this.storage.exec("ROLLBACK");
      throw error;
    }
  }

  change(info:Mutation,subject:string,action:()=>unknown) {
    const hash=fingerprint(info.body);
    return this.transaction(()=>{
      const existing=this.storage.prepare("SELECT binding,response FROM requests WHERE actor=? AND route=? AND token=?")
        .get(info.actor,info.route,info.token);
      if(existing) {
        if(existing.binding!==hash) {
          clash("idempotency_mismatch","同一个凭据已用于不同的请求内容");
        }
        return {data:JSON.parse(String(existing.response)) as unknown,replay:true};
      }
      const data=action();
      this.storage.prepare("INSERT INTO requests VALUES(?,?,?,?,?)")
        .run(info.actor,info.route,info.token,hash,JSON.stringify(data));
      this.storage.prepare("INSERT INTO journal(subject,actor,route,operated) VALUES(?,?,?,?)")
        .run(subject,info.actor,info.route,info.now);
      return {data,replay:false};
    });
  }

  history(subject:string,after:number,limit:number) {
    const rows=this.storage.prepare("SELECT * FROM journal WHERE subject=? AND sequence>? ORDER BY sequence LIMIT ?")
      .all(subject,after,limit+1);
    return {items:rows.slice(0,limit),next:rows.length>limit ? rows[limit-1].sequence : null};
  }

  counts() {
    return Object.fromEntries(topics.map(topic=>[topic,this.storage.prepare("SELECT COUNT(*) n FROM objects WHERE topic=?").get(topic)?.n??0]));
  }

  close() {
    this.storage.close();
  }
}

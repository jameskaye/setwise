import {env} from 'cloudflare:workers';
import {starterExercises, type Snapshot} from '@/lib/model';
import {summarizeAllMetrics} from '@/lib/metrics';
import {latestRoutine} from './routine-store';
import {accountInfo} from '@/lib/accounts';
export function database(){if(!env.DB)throw new Error('Workout storage is unavailable');return env.DB;}
export function query(sql:string,...values:unknown[]){return database().prepare(sql).bind(...values);}
const camel=(r:Record<string,unknown>)=>Object.fromEntries(Object.entries(r).filter(([k])=>k!=='owner').map(([k,v])=>[k.replace(/_([a-z])/g,(_,c)=>c.toUpperCase()),v]));
async function ensureCoachRequests(){
  // cf-deploy uploads the worker only and never runs D1 migrations, so the
  // Coach conversation columns must be added lazily to the live table.
  await query(`CREATE TABLE IF NOT EXISTS coach_requests (
    owner TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('processing','proposed','applied','failed')),
    proposal TEXT,
    session_id TEXT,
    response_summary TEXT,
    applied_at INTEGER,
    applied_summary TEXT,
    PRIMARY KEY (owner,id)
  )`).run();
  const columns=async()=>new Set((await query("SELECT name FROM pragma_table_info('coach_requests')").all()).results.map(row=>String(row.name)));
  let names=await columns();
  for(const [name,type] of [['session_id','TEXT'],['response_summary','TEXT'],['applied_at','INTEGER'],['applied_summary','TEXT']] as const){
    if(names.has(name))continue;
    try{await query(`ALTER TABLE coach_requests ADD COLUMN ${name} ${type}`).run();}
    catch(error){
      // A concurrent request may have added the column first.
      names=await columns();
      if(!names.has(name))throw error;
    }
    names.add(name);
  }
  await query('CREATE INDEX IF NOT EXISTS coach_requests_recent ON coach_requests(owner,created_at)').run();
  await query('CREATE INDEX IF NOT EXISTS coach_requests_owner_session_created ON coach_requests(owner,session_id,created_at)').run();
}
export async function initialize(owner:string){
  // New tables are created lazily: cf-deploy uploads the worker only and
  // never runs D1 migrations, so the app must create its own tables.
  await query(`CREATE TABLE IF NOT EXISTS metric_attempts (id text PRIMARY KEY NOT NULL, owner text NOT NULL, metric_id text NOT NULL, session_id text, set_id text, created_at integer NOT NULL, value real NOT NULL, unit text NOT NULL, timing_method text, formal integer NOT NULL DEFAULT 0, side text NOT NULL DEFAULT 'both', note text NOT NULL DEFAULT '')`).run();
  await query(`CREATE INDEX IF NOT EXISTS idx_metric_attempts_owner_metric ON metric_attempts (owner,metric_id,created_at)`).run();
  await query(`CREATE INDEX IF NOT EXISTS idx_metric_attempts_owner_session ON metric_attempts (owner,session_id)`).run();
  await ensureCoachRequests();
  // Link requests made before session_id existed (including earlier in an
  // active workout today) from the session recorded in their proposal.
  await query(`UPDATE coach_requests
    SET session_id = COALESCE(session_id, json_extract(proposal, '$.sessionId')),
        response_summary = COALESCE(response_summary, json_extract(proposal, '$.reply'))
    WHERE owner = ? AND proposal LIKE '{%' AND (session_id IS NULL OR response_summary IS NULL)`,owner).run();
  if(await query('SELECT owner FROM profiles WHERE owner = ?',owner).first())return;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(owner)))).map(x=>x.toString(16).padStart(2,'0')).join('').slice(0,24);
  const p=`seed-${hash}-`,now=Date.now();
  // Variants sharing a base exercise (Dumbbell curl and Hammer curl are
  // both Biceps curl) share one exercise row, keyed by the first variant
  // with that base, so the base list never shows the same name twice.
  const baseId=new Map<string,string>();
  for(const v of starterExercises)if(!baseId.has(v.base))baseId.set(v.base,p+'ex-'+v.key);
  const q=starterExercises.flatMap(v=>[
    query('INSERT OR IGNORE INTO exercises (id,owner,name) VALUES (?,?,?)',baseId.get(v.base)!,owner,v.base),
    query('INSERT OR IGNORE INTO variants (id,owner,exercise_id,name,equipment,unilateral,load_mode,increment,min_reps,max_reps,default_sets) VALUES (?,?,?,?,?,?,?,?,?,?,?)',p+v.key,owner,baseId.get(v.base)!,v.name,v.equipment,v.unilateral,v.loadMode,v.increment,v.minReps,v.maxReps,v.defaultSets)
  ]);
  q.push(query('INSERT OR IGNORE INTO profiles (owner,created_at) VALUES (?,?)',owner,now));
  await database().batch(q);
}
export async function snapshot(owner:string):Promise<Snapshot>{
  const names=['exercises','variants','sessions','sets','coach_messages','progressions','metric_attempts'];
  const rows=await database().batch(names.map(name=>query(`SELECT * FROM ${name} WHERE owner = ?`,owner)));
  const [exercises,variants,sessions,sets,messages,progressions,metricAttempts]=rows.map(r=>r.results.map(x=>camel(x as Record<string,unknown>)));
  const attempts=(metricAttempts as any[]).map(a=>({...a,formal:!!a.formal}));
  return {account:await accountInfo(owner),exercises,variants,sessions:sessions.map(s=>({...s,plan:JSON.parse(s.plan as string),rules:JSON.parse(s.rules as string),prescriptions:JSON.parse((s.prescriptions as string)||'[]')})),sets,messages,progressions:progressions.map(p=>({...p,recommendation:JSON.parse(p.recommendation as string)})),metricAttempts:attempts,metricSummaries:summarizeAllMetrics(attempts as any),routine:await latestRoutine(owner)} as unknown as Snapshot;
}

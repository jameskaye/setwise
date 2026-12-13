import {query} from './store';
import {ApiError} from './routine-store';
import {coachingProfileSchema,emptyCoachingProfile,type CoachingProfile} from '@/lib/coach-context';

async function ensureProfileTable(){
 await query('CREATE TABLE IF NOT EXISTS coach_profiles (owner TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, profile TEXT NOT NULL)').run();
}
export async function readCoachingProfile(owner:string){
 await ensureProfileTable();
 const row=await query('SELECT revision, profile FROM coach_profiles WHERE owner = ?',owner).first();
 return row?{revision:Number(row.revision),profile:coachingProfileSchema.parse(JSON.parse(String(row.profile)))}
  :{revision:0,profile:{...emptyCoachingProfile}};
}
export async function saveCoachingProfile(owner:string,expectedRevision:number,profile:CoachingProfile){
 await ensureProfileTable();
 const body=JSON.stringify(profile);
 const result=expectedRevision===0
  ?await query('INSERT OR IGNORE INTO coach_profiles (owner,revision,profile) VALUES (?,1,?)',owner,body).run()
  :await query('UPDATE coach_profiles SET revision=revision+1, profile=? WHERE owner=? AND revision=?',body,owner,expectedRevision).run();
 if(!result.meta.changes)throw new ApiError(409,'Your coach profile changed on another device. Reload before saving.');
 return {revision:expectedRevision+1,profile};
}

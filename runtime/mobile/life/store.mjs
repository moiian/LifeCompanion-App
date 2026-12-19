import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { initialState,lifeError,normalizeSettings,taskRegistry } from './contract.mjs';
import { migrateAchievementStorage,readAchievementStorage,writeAchievementStorage } from './achievement-storage.mjs';

const SCHEMA_VERSION=3;
function decode(json) {
  const s=JSON.parse(json);
  if(![1,2,SCHEMA_VERSION].includes(s?.version)||!Array.isArray(s.events)||!Array.isArray(s.batches))throw lifeError('LIFE_SCHEMA_UNSUPPORTED');
  s.settings=normalizeSettings(s.settings);
  // Existing pending v7 batches are immediately eligible; retain expiry and claim fences.
  for(const batch of s.batches)if(batch.status==='pending')batch.due=Math.min(batch.due,batch.first);
  // Additive only: old plans, frozen event values and receipts are not rewritten.
  s.version=SCHEMA_VERSION;s.rewards??=[];s.redemptions??=[];s.refunds??=[];
  s.task_registry??=[...taskRegistry(s)].map(([id,sample])=>({id,sample}));
  s.sync??={baselines:[],pending:null,last:null};s.preferences??={layout:'grid',sound:true,haptic:true,animation:true};
  if(!Array.isArray(s.rewards)||!Array.isArray(s.redemptions)||!Array.isArray(s.refunds)||!Array.isArray(s.task_registry)||
    !s.sync||typeof s.sync!=='object'||Array.isArray(s.sync)||!Array.isArray(s.sync.baselines))throw lifeError('LIFE_SCHEMA_UNSUPPORTED');
  return s;
}
export class LifeStore {
  constructor(directory) {
    mkdirSync(directory,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(join(directory,'life.sqlite'));
    let begun=false;
    try {
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;');
      this.db.exec('BEGIN IMMEDIATE');begun=true;
      const v=this.db.prepare('PRAGMA user_version').get().user_version;
      if(![0,1,2,SCHEMA_VERSION].includes(v))throw lifeError('LIFE_SCHEMA_UNSUPPORTED');
      this.db.exec('CREATE TABLE IF NOT EXISTS life_state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL);');
      if(v<SCHEMA_VERSION){
        const row=this.db.prepare('SELECT json FROM life_state WHERE id=1').get();
        const s=row?decode(row.json):initialState();
        migrateAchievementStorage(this.db);
        this.db.prepare('INSERT INTO life_state(id,json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(JSON.stringify(s));
        this.db.exec('PRAGMA user_version=3;');
      }
      this.db.exec('COMMIT');
    }catch(e){if(begun)this.db.exec('ROLLBACK');this.db.close();throw e;}
  }
  read(){
    // All split tables must be read from the same SQLite snapshot even when a
    // second connection commits a check-in/gift on another host.
    this.db.exec('BEGIN');
    try {const state=this.#readSnapshot();this.db.exec('COMMIT');return state;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  #readSnapshot(){
    const row=this.db.prepare('SELECT json FROM life_state WHERE id=1').get();
    if(!row)throw lifeError('LIFE_SCHEMA_UNSUPPORTED');
    const s=decode(row.json);
    s.achievements=readAchievementStorage(this.db);
    return s;
  }
  mutate(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const s=this.#readSnapshot(),result=fn(s);
      if(result&&typeof result.then==='function')throw lifeError('LIFE_INVALID_DOCUMENT');
      const {achievements,...base}=s;
      this.db.prepare('UPDATE life_state SET json=? WHERE id=1').run(JSON.stringify(base));
      writeAchievementStorage(this.db,achievements);
      this.db.exec('COMMIT');return result;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  close(){this.db.close();}
}

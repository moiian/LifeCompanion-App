import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { initialState,lifeError,normalizeSettings,taskRegistry } from './contract.mjs';
export class LifeStore {
  constructor(directory) {
    mkdirSync(directory,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(join(directory,'life.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;');
    const v=this.db.prepare('PRAGMA user_version').get().user_version;
    if(v!==0&&v!==1){this.db.close();throw lifeError('LIFE_SCHEMA_UNSUPPORTED');}
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('CREATE TABLE IF NOT EXISTS life_state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); PRAGMA user_version=1;');
      this.db.prepare('INSERT OR IGNORE INTO life_state(id,json) VALUES(1,?)').run(JSON.stringify(initialState()));
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');this.db.close();throw e;}
  }
  read(){
    const s=JSON.parse(this.db.prepare('SELECT json FROM life_state WHERE id=1').get().json);
    if(![1,2].includes(s.version)||!Array.isArray(s.events)||!Array.isArray(s.batches))throw lifeError('LIFE_SCHEMA_UNSUPPORTED');
    s.settings=normalizeSettings(s.settings);
    // Existing pending v7 batches are immediately eligible; retain expiry and claim fences.
    for(const batch of s.batches)if(batch.status==='pending')batch.due=Math.min(batch.due,batch.first);
    // JSON v1 -> v2 is additive and committed only with the next normal transaction.
    // Preserve all original IDs, event/receipt fields and SQLite table format.
    s.version=2;s.rewards??=[];s.redemptions??=[];s.refunds??=[];
    s.task_registry??=[...taskRegistry(s)].map(([id,sample])=>({id,sample}));
    s.sync??={baselines:[],pending:null,last:null};s.preferences??={layout:'grid',sound:true,haptic:true,animation:true};
    if(!Array.isArray(s.rewards)||!Array.isArray(s.redemptions)||!Array.isArray(s.refunds)||!Array.isArray(s.task_registry)||
      !s.sync||typeof s.sync!=='object'||Array.isArray(s.sync)||!Array.isArray(s.sync.baselines))throw lifeError('LIFE_SCHEMA_UNSUPPORTED');
    return s;
  }
  mutate(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try {const s=this.read(),result=fn(s);this.db.prepare('UPDATE life_state SET json=? WHERE id=1').run(JSON.stringify(s));
      this.db.exec('COMMIT');return result;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  close(){this.db.close();}
}

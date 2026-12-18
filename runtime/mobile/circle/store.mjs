import { randomUUID } from 'node:crypto';
import { circleModelSlot } from './model-slot.mjs';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const CIRCLE_SCHEMA_VERSION = 1;
export const CIRCLE_TABLES = ['posts', 'likes', 'comments', 'notices', 'circle_profiles'];
const SOURCES = new Set(['user', 'circle_ai', 'startup', 'mood']);
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
export function circleError(code, status = 400) {
  return Object.assign(new Error(code), { code, status });
}
export function circleId(v) {
  if (typeof v !== 'string' || !ID.test(v)) throw circleError('CIRCLE_INVALID_ID');
  return v;
}
export function circleText(v, max, empty = false) {
  if (typeof v !== 'string') throw circleError('CIRCLE_INVALID_TEXT');
  const result = v.trim();
  if ((!empty && !result) || [...result].length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(result))
    throw circleError('CIRCLE_INVALID_TEXT');
  return result;
}
function imagesValue(v) {
  if (!Array.isArray(v) || v.length > 9) throw circleError('CIRCLE_INVALID_IMAGES');
  let ids = new Set();
  return v.map(entry => {
    const id = circleId(entry?.id);
    if (ids.has(id)) throw circleError('CIRCLE_INVALID_IMAGES');
    ids.add(id);
    const { mime, bytes, width, height } = entry;
    if (!IMAGE_TYPES.has(mime) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 20 * 1024 ** 2 ||
      (width != null && (!Number.isSafeInteger(width) || width < 1 || width > 32768)) ||
      (height != null && (!Number.isSafeInteger(height) || height < 1 || height > 32768))) throw circleError('CIRCLE_INVALID_IMAGES');
    return { id, mime, bytes, width: width ?? null, height: height ?? null };
  });
}
const pageSize = v => {
  if (v == null) return 20;
  if (!['number', 'string'].includes(typeof v) || !/^\d+$/.test(String(v)) || +v < 1 || +v > 100)
    throw circleError('CIRCLE_INVALID_LIMIT');
  return +v;
};
const pageKey = row => Buffer.from(JSON.stringify([row.created_at, row.id]), 'utf8').toString('base64url');
function pageCursor(v) {
  if (v == null) return [Number.MAX_SAFE_INTEGER, '~'];
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,300}$/.test(v)) throw circleError('CIRCLE_INVALID_CURSOR');
  try {
    const decoded = JSON.parse(Buffer.from(v, 'base64url').toString('utf8'));
    if (!Array.isArray(decoded) || decoded.length !== 2 || !Number.isSafeInteger(decoded[0]) || decoded[0] < 0) throw Error();
    return [decoded[0], circleId(decoded[1])];
  } catch { throw circleError('CIRCLE_INVALID_CURSOR'); }
}

export function openCircleStore({ home, now = Date.now, media, visible = () => true }) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = join(home, 'moments.sqlite');
  const db = new DatabaseSync(file);
  let transactionDepth = 0;
  const tx = cb => {
    const top = transactionDepth === 0, name = 'circle_tx_' + transactionDepth;
    db.exec(top ? 'BEGIN IMMEDIATE' : 'SAVEPOINT ' + name);
    transactionDepth++;
    try {
      const result = cb();
      if (result && typeof result.then === 'function') throw new TypeError('Circle transaction callbacks must be synchronous');
      db.exec(top ? 'COMMIT' : 'RELEASE ' + name);
      return result;
    } catch (error) {
      db.exec(top ? 'ROLLBACK' : 'ROLLBACK TO ' + name + '; RELEASE ' + name);
      throw error;
    } finally { transactionDepth--; }
  };
  try {
    chmodSync(file, 0o600);
    db.exec('PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    tx(() => {
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version !== 0 && version !== CIRCLE_SCHEMA_VERSION) throw circleError('CIRCLE_SCHEMA_UNSUPPORTED', 503);
      db.exec(`
        CREATE TABLE IF NOT EXISTS posts (
          id TEXT PRIMARY KEY, author_id TEXT NOT NULL, text TEXT NOT NULL, images_json TEXT NOT NULL,
          source TEXT NOT NULL, source_id TEXT, created_at INTEGER NOT NULL, deleted_at INTEGER,
          UNIQUE(author_id, source, source_id)
        );
        CREATE INDEX IF NOT EXISTS circle_feed_time ON posts(created_at DESC,id DESC) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS circle_author_time ON posts(author_id,created_at DESC,id DESC) WHERE deleted_at IS NULL;
        CREATE TABLE IF NOT EXISTS likes (
          post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, author_id TEXT NOT NULL, created_at INTEGER NOT NULL,
          PRIMARY KEY(post_id,author_id)
        );
        CREATE TABLE IF NOT EXISTS comments (
          id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, author_id TEXT NOT NULL,
          text TEXT NOT NULL, reply_to_comment_id TEXT REFERENCES comments(id), created_at INTEGER NOT NULL,
          deleted_at INTEGER, source_id TEXT, UNIQUE(author_id,source_id)
        );
        CREATE INDEX IF NOT EXISTS circle_comments_post ON comments(post_id,created_at,id);
        CREATE INDEX IF NOT EXISTS circle_comments_recent ON comments(post_id,created_at DESC,id DESC) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS circle_comments_actor_top ON comments(post_id,author_id)
          WHERE reply_to_comment_id IS NULL AND deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS circle_recent_likes ON likes(post_id,created_at DESC,author_id DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS circle_reply_once ON comments(author_id,reply_to_comment_id)
          WHERE author_id <> 'me' AND reply_to_comment_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS notices (
          id TEXT PRIMARY KEY, type TEXT NOT NULL, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE, actor_id TEXT NOT NULL,
          created_at INTEGER NOT NULL, read_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS circle_notices_time ON notices(created_at DESC,id DESC);
        CREATE TABLE IF NOT EXISTS circle_profiles (
          owner_id TEXT PRIMARY KEY, cover_preset_id TEXT, cover_media_json TEXT, signature TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS circle_post_sources (
          post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, source_id TEXT NOT NULL,
          PRIMARY KEY(post_id,source_id)
        );
        CREATE INDEX IF NOT EXISTS circle_post_source_lookup ON circle_post_sources(source_id);
        CREATE TABLE IF NOT EXISTS circle_forgotten_sources (
          actor_id TEXT NOT NULL, source_id TEXT NOT NULL, PRIMARY KEY(actor_id,source_id)
        );
        CREATE TABLE IF NOT EXISTS circle_public_signatures (
          owner_id TEXT PRIMARY KEY CHECK(owner_id<>'me'), signature TEXT NOT NULL,
          expires_at INTEGER NOT NULL, origin TEXT NOT NULL, source_deps_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS circle_settings (
          id INTEGER PRIMARY KEY CHECK(id=1), backup_model TEXT
        );
        CREATE TABLE IF NOT EXISTS seen_cursors (
          actor_id TEXT PRIMARY KEY, cursor INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS circle_changes (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE, actor_id TEXT NOT NULL, kind TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        PRAGMA user_version=1;
      `);
    });
  } catch (error) { db.close(); throw error; }
  const own = actor => actor === 'me' || visible(actor);
  const active = actor => {
    circleId(actor);
    if (!own(actor)) throw circleError('CIRCLE_AUTHOR_NOT_FOUND', 404);
    return actor;
  };
  const byId = id => db.prepare('SELECT * FROM posts WHERE id=? AND deleted_at IS NULL').get(circleId(id));
  function getPost(id) {
    const row = byId(id);
    if (!row || !own(row.author_id)) throw circleError('CIRCLE_POST_NOT_FOUND', 404);
    return row;
  }
  function getComment(post, id) {
    const row = db.prepare('SELECT * FROM comments WHERE post_id=? AND id=? AND deleted_at IS NULL').get(post.id, circleId(id));
    if (!row || !own(row.author_id)) throw circleError('CIRCLE_COMMENT_NOT_FOUND', 404);
    return row;
  }
  const log = (post, comment, actor, kind, ts) => db.prepare(
    'INSERT INTO circle_changes(post_id,comment_id,actor_id,kind,created_at) VALUES(?,?,?,?,?)'
  ).run(post, comment, actor, kind, ts);
  const notice = (type, postId, commentId, actor, ts) => db.prepare(
    'INSERT INTO notices(id,type,post_id,comment_id,actor_id,created_at,read_at) VALUES(?,?,?,?,?,?,NULL)'
  ).run(randomUUID(), type, postId, commentId, actor, ts);
  const metadata = item => media?.describe?.(item) ?? item;
  const asComment = row => {
    const parent = row.reply_to_comment_id ? db.prepare('SELECT author_id,deleted_at FROM comments WHERE id=?').get(row.reply_to_comment_id) : null;
    const gone = row.reply_to_comment_id != null && (!parent || parent.deleted_at != null || !own(parent.author_id));
    return {
      id: row.id, postId: row.post_id, authorId: row.author_id, text: row.text, replyToCommentId: row.reply_to_comment_id,
      parentDeleted: gone, parentAuthorId: parent && !gone ? parent.author_id : null, createdAt: row.created_at, ownedByMe: row.author_id === 'me'
    };
  };
  const postHead = row => ({
    id: row.id, authorId: row.author_id, text: row.text, images: JSON.parse(row.images_json).map(metadata), source: row.source, createdAt: row.created_at,
  });
  const asPost = row => {
    const likes = db.prepare('SELECT author_id,created_at FROM likes WHERE post_id=? ORDER BY created_at,author_id').all(row.id)
      .filter(item => own(item.author_id)).map(item => ({ authorId: item.author_id, createdAt: item.created_at }));
    const comments = db.prepare('SELECT * FROM comments WHERE post_id=? AND deleted_at IS NULL ORDER BY created_at,id').all(row.id)
      .filter(item => own(item.author_id)).map(asComment);
    return {
      ...postHead(row), likes, comments, likedByMe: likes.some(item => item.authorId === 'me'), ownedByMe: row.author_id === 'me'
    };
  };
  function postHeads(authorId, { limit=3, beforeAt } = {}) {
    active(authorId);
    const n=pageSize(limit), ceiling=beforeAt==null ? Number.MAX_SAFE_INTEGER : timestamp(beforeAt);
    return db.prepare(`SELECT id,author_id,text,images_json,source,created_at FROM posts
      WHERE author_id=? AND deleted_at IS NULL AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT ?`)
      .all(authorId,ceiling,n).map(postHead);
  }
  const hasPost = postId => {
    const p=byId(postId);
    return !!p && own(p.author_id);
  };
  const hasLike = (postId,actor) => hasPost(postId) && own(circleId(actor)) &&
    !!db.prepare('SELECT 1 FROM likes WHERE post_id=? AND author_id=?').get(postId,actor);
  const hasTopLevelComment = (postId,actor) => hasPost(postId) && own(circleId(actor)) &&
    !!db.prepare(`SELECT 1 FROM comments WHERE post_id=? AND author_id=? AND reply_to_comment_id IS NULL
      AND deleted_at IS NULL LIMIT 1`).get(postId,actor);
  const rowOrder = (left,right) => left.created_at-right.created_at || (left.id<right.id?-1:left.id>right.id?1:0);
  function cognitionPost(id,{commentIds=[]}={}) {
    const p=byId(id);
    if(!p||!own(p.author_id))return null;
    const commentById=db.prepare('SELECT * FROM comments WHERE post_id=? AND id=? AND deleted_at IS NULL');
    const picked=new Map();
    const include=row=>{if(row&&own(row.author_id)&&picked.size<48)picked.set(row.id,row);};
    // Claimed batches contain no more than 24 eligible events; both exact
    // comments and their immediate parents survive even in an old long thread.
    const requested=[...new Set(commentIds)].slice(0,24);
    for(const key of requested)include(commentById.get(p.id,circleId(key)));
    for(const row of [...picked.values()])if(row.reply_to_comment_id)include(commentById.get(p.id,row.reply_to_comment_id));
    for(const row of db.prepare(`SELECT * FROM comments WHERE post_id=? AND deleted_at IS NULL
      ORDER BY created_at DESC,id DESC LIMIT 48`).all(p.id))include(row);
    const likes=db.prepare(`SELECT author_id,created_at FROM likes WHERE post_id=?
      ORDER BY created_at DESC,author_id DESC LIMIT 24`).all(p.id)
      .filter(row=>own(row.author_id)).reverse().map(row=>({authorId:row.author_id,createdAt:row.created_at}));
    return {...postHead(p),likes,comments:[...picked.values()].sort(rowOrder).map(asComment),
      likedByMe:hasLike(p.id,'me'),ownedByMe:p.author_id==='me'};
  }
  const timestamp = value => {
    if (!Number.isSafeInteger(value) || value < 0) throw circleError('CIRCLE_INVALID_TIMESTAMP');
    return value;
  };
  function post({ actor = 'me', text = '', images = [], source = actor === 'me' ? 'user' : 'circle_ai', sourceId = null, createdAt = now() } = {}) {
    active(actor); text = circleText(text, 2000, true); images = imagesValue(images); createdAt = timestamp(createdAt);
    if (!text && !images.length) throw circleError('CIRCLE_EMPTY_POST');
    if (!SOURCES.has(source) || (actor === 'me') !== (source === 'user')) throw circleError('CIRCLE_INVALID_SOURCE');
    if (sourceId != null) sourceId = circleText(sourceId, 300);
    return tx(() => {
      if (sourceId != null) {
        if (db.prepare('SELECT 1 FROM circle_forgotten_sources WHERE actor_id=? AND source_id=?').get(actor, sourceId)) return null;
        const old = db.prepare('SELECT * FROM posts WHERE author_id=? AND source=? AND source_id=?').get(actor, source, sourceId);
        if (old) return old.deleted_at == null ? asPost(old) : null;
      }
      const id = randomUUID();
      db.prepare('INSERT INTO posts(id,author_id,text,images_json,source,source_id,created_at,deleted_at) VALUES(?,?,?,?,?,?,?,NULL)')
        .run(id, actor, text, JSON.stringify(images), source, sourceId, createdAt);
      log(id, null, actor, 'post', createdAt);
      return asPost(getPost(id));
    });
  }
  function validateReply(actor, p, parent) {
    if (actor === 'me' || !parent) return;
    if (parent.author_id === actor) throw circleError('CIRCLE_REPLY_SELF', 409);
    if (parent.author_id === 'me') {
      const target = parent.reply_to_comment_id && db.prepare(
        'SELECT author_id FROM comments WHERE post_id=? AND id=? AND deleted_at IS NULL'
      ).get(p.id, parent.reply_to_comment_id);
      if (target?.author_id !== actor && (parent.reply_to_comment_id != null || p.author_id !== actor))
        throw circleError('CIRCLE_USER_REPLY_NOT_GRANTED', 409);
    } else if (replyCount(p.id) >= 4) throw circleError('CIRCLE_REPLY_LIMIT', 409);
    if (db.prepare('SELECT 1 FROM comments WHERE author_id=? AND reply_to_comment_id=?').get(actor, parent.id))
      throw circleError('CIRCLE_DUPLICATE_REPLY', 409);
  }
  function canReply(actor, postId, commentId) {
    try { active(actor); const post = getPost(postId); validateReply(actor, post, getComment(post, commentId)); return true; }
    catch (error) { if (typeof error.status === 'number') return false; throw error; }
  }
  function comment({ actor = 'me', postId, text, replyToCommentId = null, sourceId = null, createdAt = now() } = {}) {
    active(actor); text = circleText(text, 500); createdAt = timestamp(createdAt);
    if (sourceId != null) sourceId = circleText(sourceId, 300);
    return tx(() => {
      const p = getPost(postId);
      if (sourceId != null) {
        const prior = db.prepare('SELECT * FROM comments WHERE author_id=? AND source_id=?').get(actor, sourceId);
        if (prior) {
          if (prior.post_id !== p.id) throw circleError('CIRCLE_ACTION_CONFLICT', 409);
          return prior.deleted_at == null ? asComment(prior) : null;
        }
      }
      const parent = replyToCommentId == null ? null : getComment(p, replyToCommentId);
      validateReply(actor, p, parent);
      const id = randomUUID();
      db.prepare('INSERT INTO comments(id,post_id,author_id,text,reply_to_comment_id,created_at,deleted_at,source_id) VALUES(?,?,?,?,?,?,NULL,?)')
        .run(id, p.id, actor, text, parent?.id ?? null, createdAt, sourceId);
      log(p.id, id, actor, 'comment', createdAt);
      if (actor !== 'me' && (p.author_id === 'me' || parent?.author_id === 'me'))
        notice(parent?.author_id === 'me' ? 'reply' : 'comment', p.id, id, actor, createdAt);
      return asComment(getComment(p, id));
    });
  }
  function like({ actor = 'me', postId, liked = true, includePost = true } = {}) {
    active(actor);
    if (typeof liked !== 'boolean') throw circleError('CIRCLE_INVALID_LIKE');
    return tx(() => {
      const p = getPost(postId);
      if (liked) {
        const ts = timestamp(now());
        const result = db.prepare('INSERT OR IGNORE INTO likes(post_id,author_id,created_at) VALUES(?,?,?)').run(p.id, actor, ts);
        if (result.changes && actor !== 'me' && p.author_id === 'me') notice('like', p.id, null, actor, ts);
      } else {
        db.prepare('DELETE FROM likes WHERE post_id=? AND author_id=?').run(p.id, actor);
        db.prepare("DELETE FROM notices WHERE type='like' AND post_id=? AND actor_id=?").run(p.id, actor);
      }
      return includePost ? { liked, post: asPost(p) } : { liked };
    });
  }
  function tombstonePost(id, ts) {
    db.prepare("UPDATE posts SET deleted_at=COALESCE(deleted_at,?),text='',images_json='[]' WHERE id=?").run(ts, id);
    db.prepare('DELETE FROM notices WHERE post_id=?').run(id);
    db.prepare('DELETE FROM likes WHERE post_id=?').run(id);
    db.prepare("UPDATE comments SET text='',deleted_at=COALESCE(deleted_at,?) WHERE post_id=?").run(ts, id);
  }
  function bindSources(postId, deps = []) {
    const p = byId(postId);
    if (!p || !['startup','mood'].includes(p.source)) return false;
    if (!Array.isArray(deps) || deps.length > 128 || deps.some(d => typeof d !== 'string' || !/^[a-f0-9]{64}$/.test(d)))
      throw circleError('CIRCLE_INVALID_SOURCE');
    return tx(() => {
      for (const digest of new Set(deps)) {
        if (db.prepare('SELECT 1 FROM circle_forgotten_sources WHERE actor_id=? AND source_id=?').get(p.author_id,digest)) {
          tombstonePost(p.id,timestamp(now()));
          return false;
        }
        db.prepare('INSERT OR IGNORE INTO circle_post_sources(post_id,source_id) VALUES(?,?)').run(p.id,digest);
      }
      return true;
    });
  }
  function forgetSources(actor, digests = []) {
    circleId(actor);
    if (!Array.isArray(digests) || digests.some(d => typeof d !== 'string' || !/^[a-f0-9]{64}$/.test(d)))
      throw circleError('CIRCLE_INVALID_SOURCE');
    return tx(() => {
      for (const digest of new Set(digests)) forgetSource(actor,digest);
    });
  }
  function forgetSource(actor, sourceId) {
    circleId(actor); circleText(sourceId, 300);
    return tx(() => {
      db.prepare('INSERT OR IGNORE INTO circle_forgotten_sources(actor_id,source_id) VALUES(?,?)').run(actor, sourceId);
      const affected = db.prepare(`SELECT DISTINCT p.id FROM posts p LEFT JOIN circle_post_sources x ON x.post_id=p.id
        WHERE p.author_id=? AND p.source IN ('startup','mood') AND (p.source_id=? OR x.source_id=?)`).all(actor,sourceId,sourceId);
      for (const { id } of affected) tombstonePost(id, timestamp(now()));
      const known = db.prepare('SELECT origin,source_deps_json FROM circle_public_signatures WHERE owner_id=?').get(actor);
      if (known && (known.origin === sourceId || JSON.parse(known.source_deps_json).includes(sourceId)))
        db.prepare('DELETE FROM circle_public_signatures WHERE owner_id=?').run(actor);
    });
  }
  function withdrawDynamic(actor, postIdOrOrigin) {
    circleId(actor);
    if (actor === 'me') throw circleError('CIRCLE_INVALID_ID');
    const ref = circleText(postIdOrOrigin,300);
    return tx(() => {
      const rows = db.prepare(`SELECT id,source_id FROM posts WHERE author_id=? AND source IN ('startup','mood')
        AND deleted_at IS NULL AND (id=? OR source_id=?)`).all(actor,ref,ref);
      for (const row of rows) {
        if (row.source_id != null) forgetSource(actor,row.source_id);
        else tombstonePost(row.id,timestamp(now()));
      }
      return rows.length > 0;
    });
  }
  function reconcileDynamics(actor, rows = [], { forgetSourceIds = [] } = {}) {
    return tx(() => {
      for (const id of forgetSourceIds) forgetSource(actor, id);
      return rows.filter(row => row?.sourceId && ['startup','mood'].includes(row.source))
        .map(row => {
          const archived = post({ ...row, actor, images:[] });
          return archived && (!row.deps || bindSources(archived.id, row.deps)) ? archived : null;
        }).filter(Boolean);
    });
  }
  function forgetActor(actor) {
    circleId(actor);
    if (actor === 'me') throw circleError('CIRCLE_INVALID_ID');
    return tx(() => {
      const ts = timestamp(now());
      for (const row of db.prepare('SELECT id,source_id,source FROM posts WHERE author_id=?').all(actor)) {
        if (row.source_id && ['startup','mood'].includes(row.source)) db.prepare(
          'INSERT OR IGNORE INTO circle_forgotten_sources(actor_id,source_id) VALUES(?,?)'
        ).run(actor, row.source_id);
        tombstonePost(row.id, ts);
      }
      db.prepare("UPDATE comments SET text='',deleted_at=COALESCE(deleted_at,?) WHERE author_id=?").run(ts,actor);
      db.prepare('DELETE FROM notices WHERE actor_id=? OR comment_id IN (SELECT id FROM comments WHERE author_id=?)').run(actor,actor);
      db.prepare('DELETE FROM likes WHERE author_id=?').run(actor);
      const sign=db.prepare('SELECT origin FROM circle_public_signatures WHERE owner_id=?').get(actor);
      if(sign)forgetSource(actor,sign.origin);
      db.prepare('DELETE FROM circle_profiles WHERE owner_id=?').run(actor);
      clearActor(actor);
    });
  }
  function deletePost({ actor = 'me', postId } = {}) {
    active(actor);
    return tx(() => {
      const p = getPost(postId);
      if (actor !== 'me' || p.author_id !== 'me') throw circleError('CIRCLE_NOT_OWNER', 403);
      tombstonePost(p.id, timestamp(now()));
      return { deleted: true };
    });
  }
  function deleteComment({ actor = 'me', postId, commentId } = {}) {
    active(actor);
    return tx(() => {
      const c = getComment(getPost(postId), commentId);
      if (actor !== 'me' || c.author_id !== 'me') throw circleError('CIRCLE_NOT_OWNER', 403);
      db.prepare("UPDATE comments SET text='',deleted_at=? WHERE id=?").run(timestamp(now()), c.id);
      db.prepare('DELETE FROM notices WHERE comment_id=? OR comment_id IN (SELECT id FROM comments WHERE reply_to_comment_id=?)').run(c.id, c.id);
      return { deleted: true };
    });
  }
  function unreadCount() {
    return db.prepare(`SELECT n.actor_id,p.author_id FROM notices n JOIN posts p ON p.id=n.post_id
      WHERE n.read_at IS NULL AND p.deleted_at IS NULL`).all().filter(x => own(x.actor_id) && own(x.author_id)).length;
  }
  // Keyset ordering applies before visibility filtering; walk pages without dropping eligible rows.
  function paginate({ limit, cursor }, query, pick, project) {
    const n = pageSize(limit);
    let [time, id] = pageCursor(cursor), found = [];
    while (found.length <= n) {
      const batch = query(time, id, Math.max(n + 1, 32));
      for (const row of batch) {
        if (!pick(row)) continue;
        found.push(row);
        if (found.length > n) break;
      }
      if (found.length > n || batch.length < Math.max(n + 1, 32)) break;
      const tail = batch.at(-1); time = tail.created_at; id = tail.id;
    }
    return { rows: found.slice(0, n).map(project), nextCursor: found.length > n ? pageKey(found[n - 1]) : null };
  }
  function feed({ authorId = null, limit, cursor } = {}) {
    if (authorId != null) active(authorId);
    const q = db.prepare(`SELECT * FROM posts WHERE deleted_at IS NULL AND (created_at,id)<(?,?)
      ${authorId != null ? 'AND author_id=?' : ''}
      ORDER BY created_at DESC,id DESC LIMIT ?`);
    const page = paginate({ limit, cursor }, (t,i,n) => q.all(...(authorId == null ? [t,i,n] : [t,i,authorId,n])),
      row => own(row.author_id), asPost);
    return { posts: page.rows, nextCursor: page.nextCursor, unreadNoticeCount: unreadCount() };
  }
  function notices({ limit, cursor } = {}) {
    const query = db.prepare(`SELECT n.*,p.author_id,p.text AS post_text,p.images_json,c.text AS comment_text
      FROM notices n JOIN posts p ON p.id=n.post_id LEFT JOIN comments c ON c.id=n.comment_id
      WHERE p.deleted_at IS NULL AND (n.created_at,n.id)<(?,?) AND (c.id IS NULL OR c.deleted_at IS NULL)
      ORDER BY n.created_at DESC,n.id DESC LIMIT ?`);
    const page = paginate({ limit, cursor }, (...args) => query.all(...args),
      row => own(row.actor_id) && own(row.author_id), row => ({
        id: row.id, type: row.type, postId: row.post_id, commentId: row.comment_id, authorId: row.actor_id,
        createdAt: row.created_at, readAt: row.read_at, commentText: row.comment_text ?? null,
        postText: [...row.post_text].slice(0, 100).join(''),
        thumbnail: JSON.parse(row.images_json)[0] ? metadata(JSON.parse(row.images_json)[0]) : null
      }));
    return { notices: page.rows, nextCursor: page.nextCursor, unreadNoticeCount: unreadCount() };
  }
  function readNotices() {
    db.prepare('UPDATE notices SET read_at=? WHERE read_at IS NULL').run(timestamp(now()));
    return { unreadNoticeCount: 0 };
  }
  const digest = x => typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
  function fencedSignature(actor,origin,deps=[]) {
    const hashes=[...new Set([origin,...deps])];
    return Boolean(db.prepare(`SELECT 1 FROM circle_forgotten_sources WHERE actor_id=?
      AND source_id IN (${hashes.map(()=>'?').join(',')}) LIMIT 1`).get(actor,...hashes));
  }
  function setPublicSignature(actor,{signature,expiresAt,origin,sourceDeps=[]}={}) {
    active(actor);
    if(actor==='me')throw circleError('CIRCLE_NOT_OWNER',403);
    if(typeof signature!=='string'||!digest(origin)||!Array.isArray(sourceDeps)||sourceDeps.length>128||sourceDeps.some(x=>!digest(x)))
      throw circleError('CIRCLE_INVALID_SOURCE');
    signature=circleText([...signature.trim()].slice(0,80).join(''),80);
    expiresAt=timestamp(expiresAt);
    if(expiresAt<=now())return false;
    const deps=[...new Set(sourceDeps)].sort();
    return tx(()=>{
      if(fencedSignature(actor,origin,deps))return false;
      db.prepare(`INSERT INTO circle_public_signatures(owner_id,signature,expires_at,origin,source_deps_json) VALUES(?,?,?,?,?)
        ON CONFLICT(owner_id) DO UPDATE SET signature=excluded.signature,expires_at=excluded.expires_at,
        origin=excluded.origin,source_deps_json=excluded.source_deps_json
        WHERE signature<>excluded.signature OR expires_at<>excluded.expires_at OR origin<>excluded.origin OR source_deps_json<>excluded.source_deps_json`)
        .run(actor,signature,expiresAt,origin,JSON.stringify(deps));
      return true;
    });
  }
  function withdrawPublicSignature(actor,origin) {
    circleId(actor);
    if(actor==='me')throw circleError('CIRCLE_NOT_OWNER',403);
    if(!digest(origin))throw circleError('CIRCLE_INVALID_SOURCE');
    return tx(()=>{
      const activeBefore=db.prepare('SELECT 1 FROM circle_public_signatures WHERE owner_id=? AND origin=?').get(actor,origin);
      forgetSource(actor,origin);
      return Boolean(activeBefore);
    });
  }
  function profile(id) {
    active(id);
    const r = db.prepare('SELECT * FROM circle_profiles WHERE owner_id=?').get(id);
    const sign = id==='me' ? null : db.prepare('SELECT * FROM circle_public_signatures WHERE owner_id=? AND expires_at>?')
      .get(id,timestamp(now()));
    const signature = id==='me' ? r?.signature ?? '' :
      sign&&!fencedSignature(id,sign.origin,JSON.parse(sign.source_deps_json)) ? sign.signature : '';
    return { ownerId: id, coverPresetId: r?.cover_preset_id ?? null,
      coverMedia: r?.cover_media_json ? metadata(JSON.parse(r.cover_media_json)) : null, signature };
  }
  function profiles() {
    return db.prepare('SELECT owner_id FROM circle_profiles UNION SELECT owner_id FROM circle_public_signatures ORDER BY owner_id').all()
      .filter(row => own(row.owner_id)).map(row => profile(row.owner_id));
  }
  function patchProfile(id, patch = {}) {
    active(id);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw circleError('CIRCLE_INVALID_PROFILE');
    if (Object.keys(patch).some(k => !['coverPresetId', 'coverMedia', 'signature'].includes(k))) throw circleError('CIRCLE_INVALID_PROFILE');
    if (Object.hasOwn(patch, 'signature') && id !== 'me') throw circleError('CIRCLE_NOT_OWNER', 403);
    if (patch.coverPresetId != null && patch.coverMedia != null) throw circleError('CIRCLE_INVALID_PROFILE');
    return tx(() => {
      const r = db.prepare('SELECT * FROM circle_profiles WHERE owner_id=?').get(id);
      let preset = r?.cover_preset_id ?? null, cover = r?.cover_media_json ?? null, signature = r?.signature ?? '';
      if (Object.hasOwn(patch, 'coverPresetId')) { preset = patch.coverPresetId == null ? null : circleId(patch.coverPresetId); cover = null; }
      if (Object.hasOwn(patch, 'coverMedia')) { cover = patch.coverMedia == null ? null : JSON.stringify(imagesValue([patch.coverMedia])[0]); if (cover != null) preset = null; }
      if (Object.hasOwn(patch, 'signature')) signature = circleText(patch.signature, 80, true);
      db.prepare(`INSERT INTO circle_profiles(owner_id,cover_preset_id,cover_media_json,signature) VALUES(?,?,?,?)
        ON CONFLICT(owner_id) DO UPDATE SET cover_preset_id=excluded.cover_preset_id,
        cover_media_json=excluded.cover_media_json,signature=excluded.signature`).run(id, preset, cover, signature);
      return profile(id);
    });
  }
  const settings = () => {
    const model = db.prepare('SELECT backup_model FROM circle_settings WHERE id=1').get()?.backup_model;
    return { backupModel: model ? JSON.parse(model) : null };
  };
  function modelSlot(value) {
    try { const clean=circleModelSlot(value);return clean?JSON.stringify(clean):null; }
    catch { throw circleError('CIRCLE_INVALID_MODEL'); }
  }
  function patchSettings(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(key => key !== 'backupModel'))
      throw circleError('CIRCLE_INVALID_SETTINGS');
    if (!Object.hasOwn(patch, 'backupModel')) return settings();
    const model = modelSlot(patch.backupModel);
    db.prepare('INSERT INTO circle_settings(id,backup_model) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET backup_model=excluded.backup_model').run(model);
    return settings();
  }
  const highWater = () => db.prepare("SELECT seq FROM sqlite_sequence WHERE name='circle_changes'").get()?.seq ?? 0;
  const seen = actor => db.prepare('SELECT cursor FROM seen_cursors WHERE actor_id=?').get(circleId(actor))?.cursor ?? 0;
  function markSeen(actor, cursor, {allowInactive=false} = {}) {
    if (allowInactive) circleId(actor); else active(actor);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > highWater()) throw circleError('CIRCLE_INVALID_CURSOR');
    db.prepare(`INSERT INTO seen_cursors(actor_id,cursor) VALUES(?,?)
      ON CONFLICT(actor_id) DO UPDATE SET cursor=max(cursor,excluded.cursor)`).run(actor, cursor);
  }
  const clearActor = actor => db.prepare('DELETE FROM seen_cursors WHERE actor_id=?').run(circleId(actor));
  function pending(actor, { limit = 6, eligiblePost = () => true, limitThrough = highWater() } = {}) {
    active(actor);
    const previous = seen(actor), ceiling = Math.min(highWater(), Number.isSafeInteger(limitThrough) ? limitThrough : highWater());
    if (ceiling <= previous) return { posts: [], cursor: previous, events: [] };
    limit = Math.min(6, pageSize(limit));
    let cursor = previous, selected = new Map(), events = [], checked = 0;
    const result = () => {
      const ids=new Map();
      for(const evt of events)if(evt.commentId){if(!ids.has(evt.postId))ids.set(evt.postId,[]);ids.get(evt.postId).push(evt.commentId);}
      return {posts:[...selected.keys()].map(id=>cognitionPost(id,{commentIds:ids.get(id)??[]})).filter(Boolean),cursor,events};
    };
    const changes = db.prepare(`SELECT ch.seq,ch.post_id,ch.comment_id,ch.actor_id,ch.kind,ch.created_at,
      c.reply_to_comment_id,c.deleted_at AS comment_deleted
      FROM circle_changes ch LEFT JOIN comments c ON ch.comment_id=c.id
      WHERE ch.seq > ? AND ch.seq <= ? ORDER BY ch.seq LIMIT 128`);
    while (cursor < ceiling) {
      const batch = changes.all(cursor, ceiling);
      if (!batch.length) { cursor = ceiling; break; }
      for (const e of batch) {
        const p = e.actor_id !== actor && own(e.actor_id) && e.comment_deleted == null ? byId(e.post_id) : null;
        const eligibility = p && own(p.author_id) ? eligiblePost(p, e) : false;
        if (eligibility === 'defer') return result();
        if (eligibility) {
          const n=selected.get(p.id)??0;
          if ((!selected.has(p.id) && selected.size >= limit) || n >= 6) return result();
          selected.set(p.id,n+1);
          events.push({ seq: e.seq, postId: p.id, commentId: e.comment_id, actorId: e.actor_id, kind: e.kind,
            replyToCommentId: e.reply_to_comment_id ?? null, createdAt: e.created_at });
        }
        cursor = e.seq;
        if (events.length >= 24 || ++checked >= 512) return result();
      }
    }
    return result();
  }
  const replyCount = postId => db.prepare(`SELECT COUNT(*) AS n FROM comments c JOIN comments p ON p.id=c.reply_to_comment_id
    WHERE c.post_id=? AND c.author_id<>'me' AND p.author_id<>'me'`).get(circleId(postId)).n;
  const backupFields = {
    posts: ['id','author_id','text','images_json','source','source_id','created_at','deleted_at'],
    comments: ['id','post_id','author_id','text','reply_to_comment_id','created_at','deleted_at','source_id'],
    likes: ['post_id','author_id','created_at'],
    notices: ['id','type','post_id','comment_id','actor_id','created_at','read_at'],
    circle_profiles: ['owner_id','cover_preset_id','cover_media_json','signature'],
  };
  function exportData() {
    const data = {};
    for (const [table,cols] of Object.entries(backupFields)) {
      const rows = db.prepare('SELECT '+cols.join(',')+' FROM '+table+' ORDER BY '+cols.slice(0,2).join(',')).all();
      data[table] = rows.map(row => {
        const copy = { ...row };
        if (table === 'posts' && ['startup','mood'].includes(copy.source) && !/^[a-f0-9]{64}$/.test(copy.source_id ?? '')) copy.source_id = null;
        return copy;
      });
    }
    return data;
  }
  function backupError() { return circleError('CIRCLE_INVALID_SNAPSHOT'); }
  function restoreData(data, { inTransaction = false } = {}) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw backupError();
    const input = {};
    const nullable = (v, validate) => v == null ? null : validate(v);
    for (const [t, cols] of Object.entries(backupFields)) {
      if (!Array.isArray(data[t]) || data[t].length > 50000) throw backupError();
      input[t] = data[t].map(row => {
        if (!row || typeof row !== 'object' || Array.isArray(row) ||
            cols.some(k => !Object.hasOwn(row, k)) || Object.keys(row).length !== cols.length) throw backupError();
        const r = { ...row };
        for (const key of ['id','post_id','author_id','actor_id','owner_id']) if (Object.hasOwn(r,key)) circleId(r[key]);
        for (const key of ['reply_to_comment_id','comment_id','cover_preset_id']) if (Object.hasOwn(r,key)) r[key] = nullable(r[key],circleId);
        for (const key of ['deleted_at','read_at']) if (Object.hasOwn(r,key)) r[key] = nullable(r[key],timestamp);
        if (Object.hasOwn(r, 'created_at')) timestamp(r.created_at);
        if (Object.hasOwn(r, 'source_id')) r.source_id = nullable(r.source_id,x=>circleText(x,300));
        if (t === 'posts') {
          if (!SOURCES.has(r.source) || (r.author_id === 'me') !== (r.source === 'user')) throw backupError();
          if (['startup','mood'].includes(r.source) && r.source_id != null && !/^[a-f0-9]{64}$/.test(r.source_id)) throw backupError();
          r.text = circleText(r.text, 2000, true); r.images_json = JSON.stringify(imagesValue(JSON.parse(r.images_json)));
          if (r.deleted_at != null) { r.text = ''; r.images_json = '[]'; }
          else if (!r.text && r.images_json === '[]') throw backupError();
        }
        if (t === 'comments') {
          r.text = circleText(r.text,500,r.deleted_at != null);
          if (r.deleted_at != null) r.text = '';
        }
        if (t === 'notices' && (!['like','comment','reply'].includes(r.type) || r.actor_id === 'me' ||
            (r.type === 'like') !== (r.comment_id == null))) throw backupError();
        if (t === 'circle_profiles') {
          r.signature = circleText(r.signature,80,true);
          if (r.cover_media_json != null) {
            if (r.cover_preset_id != null) throw backupError();
            r.cover_media_json = JSON.stringify(imagesValue([JSON.parse(r.cover_media_json)])[0]);
          }
        }
        return r;
      });
    }
    const restore = () => {
      if (!transactionDepth && inTransaction) throw new TypeError('restoreData requires a circle transaction');
      db.exec('PRAGMA defer_foreign_keys=ON');
      const postRow = db.prepare('SELECT author_id,source,source_id,deleted_at FROM posts WHERE id=?');
      const commentRow = db.prepare('SELECT post_id,author_id,reply_to_comment_id,deleted_at FROM comments WHERE id=?');
      const insertPost = db.prepare('INSERT INTO posts(id,author_id,text,images_json,source,source_id,created_at,deleted_at) VALUES(?,?,?,?,?,?,?,?)');
      const insertComment = db.prepare('INSERT INTO comments(id,post_id,author_id,text,reply_to_comment_id,created_at,deleted_at,source_id) VALUES(?,?,?,?,?,?,?,?)');
      const insertLike = db.prepare('INSERT OR IGNORE INTO likes(post_id,author_id,created_at) VALUES(?,?,?)');
      const insertNotice = db.prepare('INSERT OR IGNORE INTO notices(id,type,post_id,comment_id,actor_id,created_at,read_at) VALUES(?,?,?,?,?,?,?)');
      const insertProfile = db.prepare('INSERT OR IGNORE INTO circle_profiles(owner_id,cover_preset_id,cover_media_json,signature) VALUES(?,?,?,?)');
      for (const r of input.posts) {
        const local = postRow.get(r.id);
        if (local && (local.author_id !== r.author_id || local.source !== r.source || local.source_id !== r.source_id)) throw backupError();
        if (!local) insertPost.run(...backupFields.posts.map(k=>r[k]));
        if (r.deleted_at != null) tombstonePost(r.id,r.deleted_at);
      }
      const ids = new Set();
      for (const r of input.comments) {
        if (ids.has(r.id) || !postRow.get(r.post_id)) throw backupError();
        ids.add(r.id);
        const local = commentRow.get(r.id);
        if (local && (local.post_id !== r.post_id || local.author_id !== r.author_id || local.reply_to_comment_id !== r.reply_to_comment_id)) throw backupError();
        if (!local) insertComment.run(...backupFields.comments.map(k=>r[k]));
        const ts = r.deleted_at ?? postRow.get(r.post_id).deleted_at;
        if (ts != null) {
          db.prepare("UPDATE comments SET text='',deleted_at=COALESCE(deleted_at,?) WHERE id=?").run(ts,r.id);
          db.prepare('DELETE FROM notices WHERE comment_id=? OR comment_id IN (SELECT id FROM comments WHERE reply_to_comment_id=?)').run(r.id,r.id);
        }
      }
      const visited = new Set();
      for (const id of ids) {
        const chain = new Set(); let current = id;
        while (current != null && !visited.has(current)) {
          if (chain.has(current)) throw backupError();
          chain.add(current);
          const comment = commentRow.get(current);
          const parent = comment?.reply_to_comment_id ? commentRow.get(comment.reply_to_comment_id) : null;
          if (!comment || (comment.reply_to_comment_id && (!parent || parent.post_id !== comment.post_id))) throw backupError();
          current = comment.reply_to_comment_id;
        }
        for (const item of chain) visited.add(item);
      }
      for (const r of input.likes) {
        const p = postRow.get(r.post_id);
        if (!p) throw backupError();
        if (p.deleted_at == null) insertLike.run(...backupFields.likes.map(k=>r[k]));
      }
      for (const r of input.notices) {
        const p = postRow.get(r.post_id), c = r.comment_id == null ? null : commentRow.get(r.comment_id);
        if (!p || (r.comment_id != null && (!c || c.post_id !== r.post_id || c.author_id !== r.actor_id))) throw backupError();
        const parent = c?.reply_to_comment_id ? commentRow.get(c.reply_to_comment_id) : null;
        if (p.deleted_at != null || c?.deleted_at != null || parent?.deleted_at != null) continue;
        insertNotice.run(...backupFields.notices.map(k=>r[k]));
        if (r.read_at != null) db.prepare('UPDATE notices SET read_at=COALESCE(read_at,?) WHERE id=?').run(r.read_at,r.id);
      }
      for (const r of input.circle_profiles) insertProfile.run(...backupFields.circle_profiles.map(k=>r[k]));
      return { restored: true };
    };
    return inTransaction ? restore() : tx(restore);
  }
  const get = id => { const p = byId(id); return p && own(p.author_id) ? asPost(p) : null; };
  return {
    db, tx, close: () => db.close(), post, comment, like, deletePost, deleteComment, feed, get, postHeads, cognitionPost, hasPost, hasLike, hasTopLevelComment,
    notices, readNotices, unreadCount, profile, profiles, patchProfile, setPublicSignature, setPersonaSignature:setPublicSignature, withdrawPublicSignature, settings, patchSettings,
    highWater, seen, markSeen, clearActor, pending, replyCount, canReply, bindSources, forgetSources, forgetSource, forgetActor, reconcileDynamics, withdrawDynamic,
    exportData, restoreData
  };
}

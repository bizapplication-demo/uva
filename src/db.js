'use strict';
// 存储层: 统一的 prepare 风格异步接口 —— prepare(sql) -> { get, all, run } (均返回 Promise)。
//   dev : node:sqlite (同步实现外包 async), SQL 原样。
//   test: pg Pool, SQL 在翻译层做 SQLite -> PostgreSQL 方言转换:
//         datetime('now') / datetime('now','+12 hours') -> to_char(now() ...)(与 SQLite 同文本格式,
//         保证 expires_at 等字符串比较语义不变); MAX(a,55) -> GREATEST(a,55); ? -> $n。
const fs = require('node:fs');
const path = require('node:path');
const { seed } = require('../db/seed');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'uva.db');
const TS_FMT = 'YYYY-MM-DD HH24:MI:SS';

function translatePg(sql) {
  let out = sql.replace(
    /datetime\('now',\s*'([+-]\d+)\s+(minutes?|hours?|days?)'\)/gi,
    (_, n, unit) => `to_char(now() + interval '${n} ${unit}', '${TS_FMT}')`
  );
  out = out.replace(/datetime\('now'\)/gi, `to_char(now(), '${TS_FMT}')`);
  out = out.replace(/\bMAX\((\w+),(\d+)\)/g, 'GREATEST($1,$2)');
  let i = 0;
  let res = '';
  let inStr = false;
  for (const ch of out) {
    if (ch === "'") inStr = !inStr;
    if (ch === '?' && !inStr) { i += 1; res += '$' + i; } else res += ch;
  }
  return res;
}

function sqliteStore() {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8'));
  return {
    dialect: 'sqlite',
    prepare(sql) {
      const st = db.prepare(sql);
      return {
        get: async (...p) => st.get(...p),
        all: async (...p) => st.all(...p),
        run: async (...p) => st.run(...p),
      };
    },
    close: async () => db.close(),
  };
}

async function pgStore(config) {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10))); // int8(COUNT 等) -> number
  const pool = new Pool({ ...config.pg, max: 5, connectionTimeoutMillis: 8000 });
  await pool.query(fs.readFileSync(path.join(ROOT, 'db', 'schema.pg.sql'), 'utf8'));
  const TABLES = ['orgs', 'users', 'devices', 'docks', 'waylines', 'missions', 'flights', 'alerts', 'fences', 'media', 'audit_logs'];
  return {
    dialect: 'pg',
    prepare(sql) {
      const text = translatePg(sql);
      return {
        get: async (...p) => (await pool.query(text, p)).rows[0],
        all: async (...p) => (await pool.query(text, p)).rows,
        run: async (...p) => ({ changes: (await pool.query(text, p)).rowCount }),
      };
    },
    // 种子含显式 id 插入, 播种后把 identity 序列推到 MAX(id), 否则后续自增会撞号
    fixSequences: async () => {
      for (const t of TABLES) {
        await pool.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT MAX(id) FROM ${t}), 1))`);
      }
    },
    close: async () => pool.end(),
  };
}

async function openStore(config) {
  const store = config.isTest ? await pgStore(config) : sqliteStore();
  await seed(store);
  if (store.fixSequences) await store.fixSequences();
  return store;
}

module.exports = { openStore, DB_PATH, translatePg };

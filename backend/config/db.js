const mysql = require('mysql2');
const dotenv = require('dotenv');
const path = require('path');
const { createBridgePool } = require('./bridgeClient');

// Load .env file only in development
if (process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: path.join(__dirname, '../.env') });
}

// DB_MODE=direct (default): connect to MySQL directly (needs Render's IP allowed on Hostinger).
// DB_MODE=bridge: send queries over HTTPS to the Hostinger bridge (works from any Render IP).
const DB_MODE = (process.env.DB_MODE || 'direct').toLowerCase() === 'bridge' ? 'bridge' : 'direct';

let promisePool;
let transactionImpl;
let closeImpl = async () => {};
let bridgeFile = null; // PDF storage on Hostinger (bridge mode only)

if (DB_MODE === 'bridge') {
  const bridge = createBridgePool({
    url: process.env.BRIDGE_URL,
    secret: process.env.BRIDGE_SECRET,
    timeoutMs: parseInt(process.env.BRIDGE_TIMEOUT_MS, 10) || 20000,
  });
  promisePool = bridge.pool;
  transactionImpl = bridge.transaction;
  bridgeFile = bridge.file;
} else {
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    connectTimeout: 10000,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    debug: false // Disable debug to reduce console noise
  });
  promisePool = pool.promise();
  closeImpl = () => promisePool.end();

  // Same contract as the bridge: run all steps in ONE transaction (optionally under a named
  // lock). A step with expectEmpty fails the whole save if it returns any row.
  transactionImpl = async ({ lock, steps, onLockBusy }) => {
    const conn = await promisePool.getConnection();
    let locked = false;
    try {
      if (lock) {
        const [[{ got }]] = await conn.query('SELECT GET_LOCK(?, 15) AS got', [String(lock).slice(0, 64)]);
        if (got !== 1) throw onLockBusy ? onLockBusy() : Object.assign(new Error('LOCK_BUSY'), { code: 'LOCK_BUSY' });
        locked = true;
      }
      await conn.beginTransaction();
      const results = [];
      try {
        for (const step of steps) {
          const [res] = await conn.query(step.sql, step.params || []);
          if (step.expectEmpty && Array.isArray(res) && res.length) {
            throw step.onFail ? step.onFail(res) : Object.assign(new Error('CHECK_FAILED'), { code: 'CHECK_FAILED', rows: res });
          }
          results.push(res);
        }
        await conn.commit();
      } catch (e) {
        await conn.rollback().catch(() => {});
        throw e;
      }
      return results;
    } finally {
      let releaseFailed = false;
      if (locked) {
        await conn.query('SELECT RELEASE_LOCK(?)', [String(lock).slice(0, 64)]).catch(() => { releaseFailed = true; });
      }
      // A connection that may still hold the named lock must not go back to the pool.
      if (releaseFailed) conn.destroy(); else conn.release();
    }
  };
}

/**
 * Run several statements as one all-or-nothing save.
 *   transaction({ lock: 'name', onLockBusy: () => err, steps: [
 *     { sql, params },
 *     { sql, params, expectEmpty: true, onFail: rows => err },   // check: must return no rows
 *   ] })
 * Works the same in direct and bridge mode.
 */
const transaction = opts => transactionImpl(opts);

const testConnection = async (retries = 3) => {
  for (let i = 0; i < retries; i++) {
    try {
      console.log(`🔄 Testing database connection (attempt ${i + 1}/${retries})...`);
      if (DB_MODE === 'bridge') {
        console.log(`Mode: bridge -> ${String(process.env.BRIDGE_URL).replace(/\?.*$/, '')}`);
      } else {
        console.log(`Mode: direct -> ${process.env.DB_HOST}:${process.env.DB_PORT}`);
      }
      await promisePool.query('SELECT 1');
      console.log('✅ Database connected successfully');
      return true;
    } catch (err) {
      console.error(`❌ Database connection attempt ${i + 1} failed:`, err.message);
      console.error(`Error code: ${err.code}, Error number: ${err.errno}`);

      if (i === retries - 1) {
        console.error('❌ All database connection attempts failed');
        console.error('Environment check:', DB_MODE === 'bridge'
          ? { DB_MODE, BRIDGE_URL: process.env.BRIDGE_URL ? 'set' : 'MISSING', BRIDGE_SECRET: process.env.BRIDGE_SECRET ? 'set' : 'MISSING' }
          : {
            DB_MODE,
            DB_HOST: process.env.DB_HOST || 'MISSING',
            DB_PORT: process.env.DB_PORT || 'MISSING',
            DB_USER: process.env.DB_USER || 'MISSING',
            DB_NAME: process.env.DB_NAME || 'MISSING'
          });
        return false;
      }

      console.log(`⏳ Waiting 5 seconds before retry...`);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
};

const executeQuery = async (query, params = [], retries = 2) => {
  for (let i = 0; i < retries; i++) {
    try {
      return await promisePool.query(query, params);
    } catch (error) {
      console.error(`Query attempt ${i + 1} failed:`, error.message);

      if (error.code === 'ETIMEDOUT' && i < retries - 1) {
        console.log(`🔄 Retrying query due to timeout... (${i + 1}/${retries})`);
        await new Promise(resolve => setTimeout(resolve, 2000));
        continue;
      }

      throw error;
    }
  }
};

// For one-off scripts: close database connections so the process can end by itself.
const close = () => closeImpl();

module.exports = {
  pool: promisePool,
  transaction,
  bridgeFile,
  close,
  testConnection,
  executeQuery,
  DB_MODE
};

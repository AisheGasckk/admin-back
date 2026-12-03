#!/usr/bin/env node
/*
 * One-time cleanup of DUPLICATE count rows (caused by the old "Submit twice" bug).
 *
 * Every cell (dept + academic year + degree + year [+ result type] + category + subcategory
 * + gender) must be ONE row. When a cell has several rows, the screens show their SUM,
 * i.e. doubled (or tripled) counts. This script keeps the NEWEST row of each cell (the
 * highest id = the last thing the department submitted) and deletes the older copies.
 *
 * Works in both DB modes (same settings as the server):
 *   DB_MODE=direct  + DB_HOST / DB_PORT / DB_USER / DB_PASS / DB_NAME
 *   DB_MODE=bridge  + BRIDGE_URL / BRIDGE_SECRET   (through the Hostinger bridge)
 *
 * Usage (from the backend folder):
 *   node scripts/dedupe-counts.js            -> DRY RUN: only prints what would change
 *   node scripts/dedupe-counts.js --apply    -> backs up the affected rows to a JSON file, then deletes the old copies
 *
 * Safe to run more than once. Nothing is changed without --apply.
 */
const fs = require('fs');
const path = require('path');
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (e) { /* optional */ }
const { pool, transaction, close, DB_MODE } = require('../config/db');

const APPLY = process.argv.includes('--apply');

const TABLES = [
  { table: 'student_enrollment', key: ['dept_id', 'academic_year', 'degree_level', 'year', 'category_id', 'subcategory_id', 'gender_id'] },
  { table: 'student_examination', key: ['dept_id', 'academic_year', 'degree_level', 'year', 'result_type', 'category_id', 'subcategory_id', 'gender_id'] },
];

(async () => {
  const target = DB_MODE === 'bridge' ? `bridge ${process.env.BRIDGE_URL}` : `${process.env.DB_HOST}/${process.env.DB_NAME}`;
  console.log(`Connected to ${target}  mode: ${APPLY ? 'APPLY' : 'DRY RUN (no changes)'}\n`);

  const backup = {};
  let totalDelete = 0;
  for (const { table, key } of TABLES) {
    const k = key.join(', ');
    const [groups] = await pool.query(
      `SELECT ${k}, COUNT(*) AS copies, MAX(id) AS keep_id, SUM(count) AS shown_now,
              CAST(SUBSTRING_INDEX(GROUP_CONCAT(count ORDER BY id DESC), ',', 1) AS UNSIGNED) AS after_fix
         FROM ${table}
        GROUP BY ${k}
       HAVING COUNT(*) > 1
        ORDER BY dept_id, academic_year, degree_level, year`
    );
    const extra = groups.reduce((a, g) => a + Number(g.copies) - 1, 0);
    totalDelete += extra;
    console.log(`== ${table}: ${groups.length} cell(s) with duplicates, ${extra} extra row(s)`);

    // per department / year impact
    const impact = {};
    for (const g of groups) {
      const id = [g.dept_id, g.academic_year, g.degree_level, g.year, g.result_type].filter(Boolean).join(' | ');
      impact[id] = impact[id] || { shown_now: 0, after_fix: 0 };
      impact[id].shown_now += Number(g.shown_now);
      impact[id].after_fix += Number(g.after_fix);
    }
    for (const [id, v] of Object.entries(impact)) {
      console.log(`   ${id}: duplicated cells currently add up to ${v.shown_now}, after cleanup ${v.after_fix}`);
    }

    if (groups.length) {
      const [rows] = await pool.query(
        `SELECT t.* FROM ${table} t
           JOIN (SELECT ${k} FROM ${table} GROUP BY ${k} HAVING COUNT(*) > 1) d
             ON ${key.map(c => `t.${c} <=> d.${c}`).join(' AND ')}
          ORDER BY t.id`
      );
      backup[table] = rows;
    }
  }

  if (!totalDelete) {
    console.log('\nNo duplicates found. Nothing to do.');
    { process.exitCode = 0; await close(); return; }
  }
  if (!APPLY) {
    console.log(`\nDRY RUN: ${totalDelete} old duplicate row(s) WOULD be deleted (newest copy of each cell is kept).`);
    console.log('Run again with --apply to do it (a backup JSON of the affected rows is written first).');
    { process.exitCode = 0; await close(); return; }
  }

  const file = path.join(__dirname, `dedupe-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(backup, null, 2));
  console.log(`\nBackup of all affected rows written to ${file}`);

  try {
    // both deletes in ONE all-or-nothing transaction
    const results = await transaction({
      steps: TABLES.map(({ table, key }) => {
        const k = key.join(', ');
        return {
          sql: `DELETE t FROM ${table} t
           JOIN (SELECT ${k}, MAX(id) AS keep_id FROM ${table} GROUP BY ${k} HAVING COUNT(*) > 1) d
             ON ${key.map(c => `t.${c} <=> d.${c}`).join(' AND ')}
          WHERE t.id < d.keep_id`,
        };
      }),
    });
    let deleted = 0;
    results.forEach((r, i) => {
      console.log(`${TABLES[i].table}: deleted ${r.affectedRows} old duplicate row(s)`);
      deleted += r.affectedRows;
    });
    console.log(`\nDone. ${deleted} row(s) removed.`);
    { process.exitCode = 0; await close(); return; }
  } catch (e) {
    console.error('Cleanup failed, nothing was changed:', e.message);
    { process.exitCode = 1; await close(); return; }
  }
})().catch(async e => { console.error(e.message); process.exitCode = 1; await close().catch(() => {}); });

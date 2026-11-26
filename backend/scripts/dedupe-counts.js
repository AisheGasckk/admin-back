#!/usr/bin/env node
/*
 * One-time cleanup of DUPLICATE count rows (caused by the old "Submit twice" bug).
 *
 * Every cell (dept + academic year + degree + year [+ result type] + category + subcategory
 * + gender) must be ONE row. When a cell has several rows, the screens show their SUM,
 * i.e. doubled (or tripled) counts. This script keeps the NEWEST row of each cell (the
 * highest id = the last thing the department submitted) and deletes the older copies.
 *
 * Usage (from the backend folder, with the same DB_* variables the server uses):
 *   node scripts/dedupe-counts.js            -> DRY RUN: only prints what would change
 *   node scripts/dedupe-counts.js --apply    -> backs up the affected rows to a JSON file, then deletes the old copies
 *
 * Safe to run more than once. Nothing is changed without --apply.
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (e) { /* optional */ }

const APPLY = process.argv.includes('--apply');

const TABLES = [
  { table: 'student_enrollment', key: ['dept_id', 'academic_year', 'degree_level', 'year', 'category_id', 'subcategory_id', 'gender_id'] },
  { table: 'student_examination', key: ['dept_id', 'academic_year', 'degree_level', 'year', 'result_type', 'category_id', 'subcategory_id', 'gender_id'] },
];

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT, 10) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });
  console.log(`Connected to ${process.env.DB_HOST}/${process.env.DB_NAME}  mode: ${APPLY ? 'APPLY' : 'DRY RUN (no changes)'}\n`);

  const backup = {};
  let totalDelete = 0;
  for (const { table, key } of TABLES) {
    const k = key.join(', ');
    const [groups] = await conn.query(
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
      const [rows] = await conn.query(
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
    await conn.end();
    return;
  }
  if (!APPLY) {
    console.log(`\nDRY RUN: ${totalDelete} old duplicate row(s) WOULD be deleted (newest copy of each cell is kept).`);
    console.log('Run again with --apply to do it (a backup JSON of the affected rows is written first).');
    await conn.end();
    return;
  }

  const file = path.join(__dirname, `dedupe-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(backup, null, 2));
  console.log(`\nBackup of all affected rows written to ${file}`);

  await conn.beginTransaction();
  try {
    let deleted = 0;
    for (const { table, key } of TABLES) {
      const k = key.join(', ');
      const [r] = await conn.query(
        `DELETE t FROM ${table} t
           JOIN (SELECT ${k}, MAX(id) AS keep_id FROM ${table} GROUP BY ${k} HAVING COUNT(*) > 1) d
             ON ${key.map(c => `t.${c} <=> d.${c}`).join(' AND ')}
          WHERE t.id < d.keep_id`
      );
      console.log(`${table}: deleted ${r.affectedRows} old duplicate row(s)`);
      deleted += r.affectedRows;
    }
    await conn.commit();
    console.log(`\nDone. ${deleted} row(s) removed.`);
  } catch (e) {
    await conn.rollback();
    console.error('Cleanup failed, nothing was changed:', e.message);
    process.exitCode = 1;
  }
  await conn.end();
})().catch(e => { console.error(e.message); process.exit(1); });

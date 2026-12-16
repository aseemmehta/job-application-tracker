/* Browser-side SQLite engine via sql.js (WebAssembly).
   Manages both current and archive SQLite databases with indexed pagination and fast analytics queries. */
import initSqlJsModule from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { MAX_DESCRIPTION, PAGE_SIZE, STATUSES, buildCadenceSeries, normalizeCompany, normalizeUrl, now, periodStartTs, uid } from './data.js';

const initSqlJs = typeof initSqlJsModule === 'function' ? initSqlJsModule : initSqlJsModule.default;

let sqlPromise = null;

export function getSQL() {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({ locateFile: () => wasmUrl });
  }
  return sqlPromise;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  applied_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Applied',
  description TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_applications_applied_at ON applications(applied_at DESC);
CREATE INDEX IF NOT EXISTS idx_applications_company ON applications(company COLLATE NOCASE, applied_at DESC);
`;

function mapRow(row) {
  return {
    id: row.id,
    company: row.company,
    title: row.title,
    location: row.location || '',
    url: row.url || '',
    appliedAt: Number(row.applied_at),
    updatedAt: Number(row.updated_at),
    status: STATUSES.includes(row.status) ? row.status : 'Applied',
    description: row.description || '',
  };
}

function queryAll(db, sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function queryOne(db, sql, params = []) {
  const rows = queryAll(db, sql, params);
  return rows[0] || null;
}

function execSql(db, sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.run(params);
  } finally {
    stmt.free();
  }
}

/** Open a SQLite Database from raw bytes (or create an empty initialized DB). */
export async function openDatabase(bytes = null) {
  const SQL = await getSQL();
  const db = bytes && bytes.byteLength > 0 ? new SQL.Database(new Uint8Array(bytes)) : new SQL.Database();
  db.run(SCHEMA);
  return db;
}

/** Export a Database to raw SQLite bytes for IndexedDB cache & Google Drive sync. */
export function exportDatabase(db) {
  return db.export();
}

export function closeDatabase(db) {
  if (db) {
    try { db.close(); } catch { /* ignore */ }
  }
}

export function countAll(db) {
  if (!db) return 0;
  const row = queryOne(db, 'SELECT COUNT(*) AS cnt FROM applications');
  return row ? Number(row.cnt) : 0;
}

export function companyExists(db, companyName) {
  if (!db || !companyName) return false;
  const row = queryOne(db, 'SELECT 1 AS found FROM applications WHERE company = ? COLLATE NOCASE LIMIT 1', [companyName]);
  return Boolean(row);
}

export function listCompanies(db) {
  if (!db) return [];
  const rows = queryAll(
    db,
    'SELECT MIN(company) AS company FROM applications GROUP BY LOWER(company) ORDER BY LOWER(company) ASC'
  );
  return rows.map(r => r.company);
}

export function getApplicationById(db, id) {
  if (!db || !id) return null;
  const row = queryOne(db, 'SELECT * FROM applications WHERE id = ?', [id]);
  return row ? mapRow(row) : null;
}

/** Paginated list query for Applied and Archive tabs (10 rows per page by default). */
export function queryApplicationsPage(db, { search = '', company = '', status = '', page = 1, pageSize = PAGE_SIZE } = {}) {
  if (!db) return { items: [], total: 0, page: 1, totalPages: 1 };

  const where = [];
  const params = [];

  const q = search.trim().toLowerCase();
  if (q) {
    const like = `%${q}%`;
    where.push('(LOWER(company) LIKE ? OR LOWER(title) LIKE ? OR LOWER(location) LIKE ? OR LOWER(status) LIKE ?)');
    params.push(like, like, like, like);
  }
  if (company.trim()) {
    where.push('LOWER(company) = LOWER(?)');
    params.push(company.trim());
  }
  if (status.trim()) {
    where.push('status = ?');
    params.push(status.trim());
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countRow = queryOne(db, `SELECT COUNT(*) AS cnt FROM applications ${clause}`, params);
  const total = countRow ? Number(countRow.cnt) : 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;

  const rows = queryAll(
    db,
    `SELECT * FROM applications ${clause} ORDER BY applied_at DESC, updated_at DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  return {
    items: rows.map(mapRow),
    total,
    page: safePage,
    totalPages,
  };
}

export function insertApplication(db, payload) {
  const company = normalizeCompany(payload.company);
  if (!company) throw new Error('Enter the company name.');
  const ts = now();
  const record = {
    id: payload.id || uid(),
    company,
    title: (payload.title || '').trim().slice(0, 200) || `Role at ${company}`,
    location: (payload.location || '').trim().slice(0, 160),
    url: normalizeUrl(payload.url || ''),
    appliedAt: Number.isFinite(payload.appliedAt) ? Math.round(payload.appliedAt) : ts,
    updatedAt: Number.isFinite(payload.updatedAt) ? Math.round(payload.updatedAt) : ts,
    status: STATUSES.includes(payload.status) ? payload.status : 'Applied',
    description: (payload.description || '').trim().slice(0, MAX_DESCRIPTION),
  };

  execSql(
    db,
    `INSERT OR REPLACE INTO applications (id, company, title, location, url, applied_at, updated_at, status, description)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.company,
      record.title,
      record.location,
      record.url,
      record.appliedAt,
      record.updatedAt,
      record.status,
      record.description,
    ]
  );
  return record;
}

export function updateApplication(db, id, patch) {
  const existing = getApplicationById(db, id);
  if (!existing) return null;

  const company = patch.company !== undefined ? normalizeCompany(patch.company) : existing.company;
  if (!company) throw new Error('Company name cannot be empty.');

  const updated = {
    ...existing,
    company,
    title: patch.title !== undefined ? ((patch.title || '').trim().slice(0, 200) || `Role at ${company}`) : existing.title,
    location: patch.location !== undefined ? (patch.location || '').trim().slice(0, 160) : existing.location,
    url: patch.url !== undefined ? normalizeUrl(patch.url || '') : existing.url,
    appliedAt: patch.appliedAt !== undefined && Number.isFinite(patch.appliedAt) ? Math.round(patch.appliedAt) : existing.appliedAt,
    status: patch.status !== undefined && STATUSES.includes(patch.status) ? patch.status : existing.status,
    description: patch.description !== undefined ? (patch.description || '').trim().slice(0, MAX_DESCRIPTION) : existing.description,
    updatedAt: now(),
  };

  execSql(
    db,
    `UPDATE applications
     SET company = ?, title = ?, location = ?, url = ?, applied_at = ?, updated_at = ?, status = ?, description = ?
     WHERE id = ?`,
    [
      updated.company,
      updated.title,
      updated.location,
      updated.url,
      updated.appliedAt,
      updated.updatedAt,
      updated.status,
      updated.description,
      id,
    ]
  );
  return updated;
}

export function deleteApplication(db, id) {
  execSql(db, 'DELETE FROM applications WHERE id = ?', [id]);
}

export function countBeforeDate(db, cutoffTs) {
  if (!db || !cutoffTs) return 0;
  const row = queryOne(db, 'SELECT COUNT(*) AS cnt FROM applications WHERE applied_at < ?', [cutoffTs]);
  return row ? Number(row.cnt) : 0;
}

/** Move rows older than cutoffTs from sourceDb into targetDb and compact sourceDb. */
export function moveOlderThan(sourceDb, targetDb, cutoffTs) {
  const rows = queryAll(sourceDb, 'SELECT * FROM applications WHERE applied_at < ?', [cutoffTs]).map(mapRow);
  if (rows.length === 0) return 0;

  targetDb.run('BEGIN TRANSACTION');
  try {
    for (const r of rows) {
      insertApplication(targetDb, r);
    }
    targetDb.run('COMMIT');
  } catch (err) {
    targetDb.run('ROLLBACK');
    throw err;
  }

  execSql(sourceDb, 'DELETE FROM applications WHERE applied_at < ?', [cutoffTs]);
  sourceDb.run('VACUUM');
  return rows.length;
}

/** Move a single application by id from sourceDb into targetDb (e.g. Restore from Archive). */
export function moveOneById(sourceDb, targetDb, id) {
  const row = getApplicationById(sourceDb, id);
  if (!row) return null;
  insertApplication(targetDb, { ...row, updatedAt: now() });
  deleteApplication(sourceDb, id);
  return row;
}

/** Permanently delete rows older than cutoffTs and compact the SQLite file. */
export function deleteOlderThan(db, cutoffTs) {
  const count = countBeforeDate(db, cutoffTs);
  if (count === 0) return 0;
  execSql(db, 'DELETE FROM applications WHERE applied_at < ?', [cutoffTs]);
  db.run('VACUUM');
  return count;
}

/** Merge rows from another SQLite Database into targetDb, keeping the newer updated_at per id. */
export function mergeDatabases(targetDb, incomingDb) {
  const incomingRows = queryAll(incomingDb, 'SELECT * FROM applications').map(mapRow);
  if (incomingRows.length === 0) return 0;

  let mergedCount = 0;
  targetDb.run('BEGIN TRANSACTION');
  try {
    for (const row of incomingRows) {
      const existing = getApplicationById(targetDb, row.id);
      if (!existing || row.updatedAt > existing.updatedAt) {
        insertApplication(targetDb, row);
        mergedCount += 1;
      }
    }
    targetDb.run('COMMIT');
  } catch (err) {
    targetDb.run('ROLLBACK');
    throw err;
  }
  return mergedCount;
}

/** Import parsed JSON application rows into targetDb (keeps newer updatedAt on id conflict). */
export function upsertMany(db, records) {
  if (!records || records.length === 0) return 0;
  let count = 0;
  db.run('BEGIN TRANSACTION');
  try {
    for (const rec of records) {
      const existing = getApplicationById(db, rec.id);
      if (!existing || rec.updatedAt >= existing.updatedAt) {
        insertApplication(db, rec);
        count += 1;
      }
    }
    db.run('COMMIT');
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  }
  return count;
}

/** Export all rows from a SQLite DB as plain objects for JSON backup. */
export function exportAllRows(db) {
  if (!db) return [];
  return queryAll(db, 'SELECT * FROM applications ORDER BY applied_at DESC').map(mapRow);
}

/** Analytics query: computes KPIs & cadence across the full active dataset for the chosen period,
    and returns paginated recent applications (10 per page) + paginated company totals (10 per page). */
export function queryAnalytics(db, { periodId = '1m', recentPage = 1, companyPage = 1, companySearch = '', pageSize = PAGE_SIZE } = {}) {
  if (!db) {
    return {
      totalAll: 0,
      periodTotal: 0,
      totalCompanies: 0,
      periodCompanies: 0,
      activePipeline: 0,
      cadence: buildCadenceSeries([], periodId),
      recent: { items: [], total: 0, page: 1, totalPages: 1 },
      companies: { items: [], total: 0, page: 1, totalPages: 1 },
    };
  }

  const startTs = periodStartTs(periodId);

  const totalsRow = queryOne(
    db,
    `SELECT
       COUNT(*) AS total_all,
       COUNT(DISTINCT LOWER(company)) AS total_companies,
       SUM(CASE WHEN status IN ('Screening', 'Interview', 'Offer') THEN 1 ELSE 0 END) AS active_pipeline
     FROM applications`
  );

  const periodRow = queryOne(
    db,
    `SELECT
       COUNT(*) AS period_total,
       COUNT(DISTINCT LOWER(company)) AS period_companies
     FROM applications
     WHERE applied_at >= ?`,
    [startTs]
  );

  const tsRows = queryAll(db, 'SELECT applied_at FROM applications WHERE applied_at >= ?', [startTs]);
  const cadence = buildCadenceSeries(
    tsRows.map(r => Number(r.applied_at)),
    periodId
  );

  // Recent applications submitted (last 10 per page, without descriptions)
  const totalAll = totalsRow ? Number(totalsRow.total_all) : 0;
  const recentTotalPages = Math.max(1, Math.ceil(totalAll / pageSize));
  const safeRecentPage = Math.min(Math.max(1, recentPage), recentTotalPages);
  const recentOffset = (safeRecentPage - 1) * pageSize;

  const recentRows = queryAll(
    db,
    `SELECT id, company, title, location, url, applied_at, updated_at, status
     FROM applications
     ORDER BY applied_at DESC, updated_at DESC
     LIMIT ? OFFSET ?`,
    [pageSize, recentOffset]
  ).map(r => ({
    id: r.id,
    company: r.company,
    title: r.title,
    location: r.location || '',
    url: r.url || '',
    appliedAt: Number(r.applied_at),
    updatedAt: Number(r.updated_at),
    status: r.status,
  }));

  // Company breakdown across full active dataset (paginated 10 per page)
  const q = companySearch.trim().toLowerCase();
  const cWhere = q ? 'WHERE LOWER(company) LIKE ?' : '';
  const cParams = q ? [`%${q}%`] : [];

  const companyCountRow = queryOne(
    db,
    `SELECT COUNT(*) AS cnt FROM (SELECT 1 FROM applications ${cWhere} GROUP BY LOWER(company))`,
    cParams
  );
  const companyTotal = companyCountRow ? Number(companyCountRow.cnt) : 0;
  const companyTotalPages = Math.max(1, Math.ceil(companyTotal / pageSize));
  const safeCompanyPage = Math.min(Math.max(1, companyPage), companyTotalPages);
  const companyOffset = (safeCompanyPage - 1) * pageSize;

  const companyRows = queryAll(
    db,
    `SELECT
       MIN(company) AS company,
       COUNT(*) AS count,
       MAX(applied_at) AS latest_at
     FROM applications
     ${cWhere}
     GROUP BY LOWER(company)
     ORDER BY count DESC, latest_at DESC, LOWER(company) ASC
     LIMIT ? OFFSET ?`,
    [...cParams, pageSize, companyOffset]
  ).map(r => ({
    company: r.company,
    count: Number(r.count),
    latestAt: Number(r.latest_at),
  }));

  return {
    totalAll,
    periodTotal: periodRow ? Number(periodRow.period_total) : 0,
    totalCompanies: totalsRow ? Number(totalsRow.total_companies) : 0,
    periodCompanies: periodRow ? Number(periodRow.period_companies) : 0,
    activePipeline: totalsRow && totalsRow.active_pipeline != null ? Number(totalsRow.active_pipeline) : 0,
    cadence,
    recent: {
      items: recentRows,
      total: totalAll,
      page: safeRecentPage,
      totalPages: recentTotalPages,
    },
    companies: {
      items: companyRows,
      total: companyTotal,
      page: safeCompanyPage,
      totalPages: companyTotalPages,
    },
  };
}

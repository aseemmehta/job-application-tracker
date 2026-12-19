/* Browser-side SQLite engine via sql.js (WebAssembly).
   Manages both current and archive SQLite databases with indexed pagination,
   fast analytics queries, Drive-backed resume metadata, and Option A extracted
   text storage (capped at 5 active resumes for lightweight client-side ATS scoring). */
import initSqlJsModule from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import {
  MAX_DESCRIPTION,
  PAGE_SIZE,
  STATUSES,
  buildCadenceSeries,
  normalizeCompany,
  normalizeUrl,
  now,
  periodStartTs,
  uid,
} from './data.js';

const initSqlJs = typeof initSqlJsModule === 'function' ? initSqlJsModule : initSqlJsModule.default;

export const MAX_ATS_RESUMES = 5;
export const MAX_RESUME_TEXT = 60000;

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
  description TEXT NOT NULL DEFAULT '',
  resume_id TEXT NOT NULL DEFAULT '',
  resume_filename TEXT NOT NULL DEFAULT '',
  resume_drive_path TEXT NOT NULL DEFAULT '',
  llm_score_json TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_applications_applied_at ON applications(applied_at DESC);
CREATE INDEX IF NOT EXISTS idx_applications_company ON applications(company COLLATE NOCASE, applied_at DESC);

CREATE TABLE IF NOT EXISTS resumes (
  id TEXT PRIMARY KEY,
  drive_file_id TEXT NOT NULL,
  drive_folder_id TEXT NOT NULL DEFAULT '',
  drive_path TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  uploaded_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ats_active INTEGER NOT NULL DEFAULT 0,
  extracted_text TEXT NOT NULL DEFAULT ''
);
`;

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

function tableExists(db, tableName) {
  const row = queryOne(
    db,
    "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    [tableName]
  );
  return Boolean(row);
}

function getTableColumns(db, tableName) {
  const rows = queryAll(db, `PRAGMA table_info(${tableName})`);
  return new Set(rows.map(r => r.name));
}

function ensureColumn(db, tableName, columnName, definition) {
  const cols = getTableColumns(db, tableName);
  if (!cols.has(columnName)) {
    db.run(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

function clampOptionalScore(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function normalizeLlmScoreObject(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const numericScore = Number(raw.score);
  if (!Number.isFinite(numericScore)) return null;
  return {
    resumeId: typeof raw.resumeId === 'string' ? raw.resumeId.slice(0, 64) : '',
    resumeName: typeof raw.resumeName === 'string' ? raw.resumeName.slice(0, 200) : '',
    resumeLabel: typeof raw.resumeLabel === 'string' ? raw.resumeLabel.slice(0, 120) : '',
    provider: typeof raw.provider === 'string' ? raw.provider.slice(0, 80) : '',
    model: typeof raw.model === 'string' ? raw.model.slice(0, 120) : '',
    score: Math.max(0, Math.min(100, Math.round(numericScore))),
    skillsScore: clampOptionalScore(raw.skillsScore),
    requirementScore: clampOptionalScore(raw.requirementScore),
    titleScore: clampOptionalScore(raw.titleScore),
    experienceScore: clampOptionalScore(raw.experienceScore),
    readabilityScore: clampOptionalScore(raw.readabilityScore),
    experienceNote: typeof raw.experienceNote === 'string' ? raw.experienceNote.slice(0, 240) : '',
    matchedKeywords: Array.isArray(raw.matchedKeywords)
      ? raw.matchedKeywords.map(String).slice(0, 20)
      : [],
    missingKeywords: Array.isArray(raw.missingKeywords)
      ? raw.missingKeywords.map(String).slice(0, 20)
      : [],
    weakRequirements: Array.isArray(raw.weakRequirements)
      ? raw.weakRequirements.map(String).slice(0, 12)
      : [],
    summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 600) : '',
    scoredAt: Number.isFinite(Number(raw.scoredAt)) ? Math.round(Number(raw.scoredAt)) : 0,
  };
}

function parseLlmScoreJson(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return normalizeLlmScoreObject(raw);
  try {
    return normalizeLlmScoreObject(JSON.parse(String(raw)));
  } catch {
    return null;
  }
}

function serializeLlmScoreJson(value) {
  if (!value) return '';
  const obj = typeof value === 'string' ? parseLlmScoreJson(value) : normalizeLlmScoreObject(value);
  return obj ? JSON.stringify(obj) : '';
}

/** Additive migrations so existing Drive SQLite files upgrade cleanly in place. */
function migrateSchema(db) {
  ensureColumn(db, 'applications', 'resume_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'applications', 'resume_filename', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'applications', 'resume_drive_path', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'applications', 'llm_score_json', "TEXT NOT NULL DEFAULT ''");
  db.run('CREATE INDEX IF NOT EXISTS idx_applications_resume_id ON applications(resume_id)');

  ensureColumn(db, 'resumes', 'drive_folder_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resumes', 'drive_path', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resumes', 'label', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resumes', 'mime_type', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resumes', 'size_bytes', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'resumes', 'ats_active', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'resumes', 'extracted_text', "TEXT NOT NULL DEFAULT ''");
  db.run('CREATE INDEX IF NOT EXISTS idx_resumes_uploaded_at ON resumes(uploaded_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_resumes_ats_active ON resumes(ats_active, updated_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_resumes_drive_file_id ON resumes(drive_file_id)');
}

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
    resumeId: row.resume_id || '',
    resumeFilename: row.resume_filename || '',
    resumeDrivePath: row.resume_drive_path || '',
    llmScoreJson: parseLlmScoreJson(row.llm_score_json),
  };
}

function mapResumeRow(row, { includeText = false } = {}) {
  const textLen =
    row.extracted_text_len != null
      ? Number(row.extracted_text_len)
      : typeof row.extracted_text === 'string'
        ? row.extracted_text.length
        : 0;

  const base = {
    id: row.id,
    driveFileId: row.drive_file_id,
    driveFolderId: row.drive_folder_id || '',
    drivePath: row.drive_path || '',
    filename: row.filename,
    label: row.label || '',
    mimeType: row.mime_type || '',
    sizeBytes: Number(row.size_bytes) || 0,
    uploadedAt: Number(row.uploaded_at),
    updatedAt: Number(row.updated_at),
    atsActive: Number(row.ats_active) === 1,
    hasExtractedText: textLen > 0,
    extractedTextLength: textLen,
  };

  if (includeText) {
    base.extractedText = typeof row.extracted_text === 'string' ? row.extracted_text : '';
  }
  return base;
}

function cleanResumeText(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim().slice(0, MAX_RESUME_TEXT);
}

/** Ensure at most MAX_ATS_RESUMES rows stay ats_active (keeps most recently updated). */
function enforceAtsCap(db) {
  const activeRows = queryAll(
    db,
    'SELECT id FROM resumes WHERE ats_active = 1 ORDER BY updated_at DESC, uploaded_at DESC'
  );
  if (activeRows.length <= MAX_ATS_RESUMES) return 0;

  const overflow = activeRows.slice(MAX_ATS_RESUMES);
  for (const r of overflow) {
    execSql(
      db,
      "UPDATE resumes SET ats_active = 0, extracted_text = '' WHERE id = ?",
      [r.id]
    );
  }
  return overflow.length;
}

/** Open a SQLite Database from raw bytes (or create an empty initialized DB). */
export async function openDatabase(bytes = null) {
  const SQL = await getSQL();
  const db = bytes && bytes.byteLength > 0 ? new SQL.Database(new Uint8Array(bytes)) : new SQL.Database();
  db.run(SCHEMA);
  migrateSchema(db);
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

/* ==================== Applications ==================== */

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
    where.push(
      '(LOWER(company) LIKE ? OR LOWER(title) LIKE ? OR LOWER(location) LIKE ? OR LOWER(status) LIKE ? OR LOWER(resume_filename) LIKE ?)'
    );
    params.push(like, like, like, like, like);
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

  const rawResumeId = payload.resumeId !== undefined ? payload.resumeId : payload.resume_id;
  const rawResumeFilename = payload.resumeFilename !== undefined ? payload.resumeFilename : payload.resume_filename;
  const rawResumeDrivePath = payload.resumeDrivePath !== undefined ? payload.resumeDrivePath : payload.resume_drive_path;
  const rawLlmScore = payload.llmScoreJson !== undefined ? payload.llmScoreJson : payload.llm_score_json;
  const parsedLlmScore = parseLlmScoreJson(rawLlmScore);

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
    resumeId: typeof rawResumeId === 'string' ? rawResumeId.trim().slice(0, 64) : '',
    resumeFilename: typeof rawResumeFilename === 'string' ? rawResumeFilename.trim().slice(0, 200) : '',
    resumeDrivePath: typeof rawResumeDrivePath === 'string' ? rawResumeDrivePath.trim().slice(0, 500) : '',
    llmScoreJson: parsedLlmScore,
  };

  execSql(
    db,
    `INSERT OR REPLACE INTO applications (
       id, company, title, location, url, applied_at, updated_at, status, description,
       resume_id, resume_filename, resume_drive_path, llm_score_json
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      record.resumeId,
      record.resumeFilename,
      record.resumeDrivePath,
      serializeLlmScoreJson(record.llmScoreJson),
    ]
  );
  return record;
}

export function updateApplication(db, id, patch) {
  const existing = getApplicationById(db, id);
  if (!existing) return null;

  const company = patch.company !== undefined ? normalizeCompany(patch.company) : existing.company;
  if (!company) throw new Error('Company name cannot be empty.');

  const hasLlmPatch =
    Object.prototype.hasOwnProperty.call(patch, 'llmScoreJson') ||
    Object.prototype.hasOwnProperty.call(patch, 'llm_score_json');
  const rawLlmPatch = Object.prototype.hasOwnProperty.call(patch, 'llmScoreJson')
    ? patch.llmScoreJson
    : patch.llm_score_json;

  const updated = {
    ...existing,
    company,
    title: patch.title !== undefined ? ((patch.title || '').trim().slice(0, 200) || `Role at ${company}`) : existing.title,
    location: patch.location !== undefined ? (patch.location || '').trim().slice(0, 160) : existing.location,
    url: patch.url !== undefined ? normalizeUrl(patch.url || '') : existing.url,
    appliedAt: patch.appliedAt !== undefined && Number.isFinite(patch.appliedAt) ? Math.round(patch.appliedAt) : existing.appliedAt,
    status: patch.status !== undefined && STATUSES.includes(patch.status) ? patch.status : existing.status,
    description: patch.description !== undefined ? (patch.description || '').trim().slice(0, MAX_DESCRIPTION) : existing.description,
    resumeId: patch.resumeId !== undefined ? (patch.resumeId || '').trim().slice(0, 64) : existing.resumeId,
    resumeFilename: patch.resumeFilename !== undefined ? (patch.resumeFilename || '').trim().slice(0, 200) : existing.resumeFilename,
    resumeDrivePath: patch.resumeDrivePath !== undefined ? (patch.resumeDrivePath || '').trim().slice(0, 500) : existing.resumeDrivePath,
    llmScoreJson: hasLlmPatch ? parseLlmScoreJson(rawLlmPatch) : existing.llmScoreJson,
    updatedAt: now(),
  };

  execSql(
    db,
    `UPDATE applications
     SET company = ?, title = ?, location = ?, url = ?, applied_at = ?, updated_at = ?,
         status = ?, description = ?, resume_id = ?, resume_filename = ?, resume_drive_path = ?,
         llm_score_json = ?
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
      updated.resumeId,
      updated.resumeFilename,
      updated.resumeDrivePath,
      serializeLlmScoreJson(updated.llmScoreJson),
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

/** Copy rows older than cutoffTs from sourceDb into targetDb (idempotent upsert). */
export function copyOlderThan(sourceDb, targetDb, cutoffTs) {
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
  return rows.length;
}

/** Move rows older than cutoffTs from sourceDb into targetDb and compact sourceDb. */
export function moveOlderThan(sourceDb, targetDb, cutoffTs) {
  const copied = copyOlderThan(sourceDb, targetDb, cutoffTs);
  if (copied === 0) return 0;
  execSql(sourceDb, 'DELETE FROM applications WHERE applied_at < ?', [cutoffTs]);
  sourceDb.run('VACUUM');
  return copied;
}

/** Copy a single application by id into targetDb (idempotent upsert). */
export function copyOneById(sourceDb, targetDb, id) {
  const row = getApplicationById(sourceDb, id);
  if (!row) return null;
  insertApplication(targetDb, { ...row, updatedAt: now() });
  return row;
}

/** Move a single application by id from sourceDb into targetDb (e.g. Restore from Archive). */
export function moveOneById(sourceDb, targetDb, id) {
  const row = copyOneById(sourceDb, targetDb, id);
  if (!row) return null;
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

/* ==================== Resumes (Drive metadata + Option A ATS text) ==================== */

export function countResumes(db) {
  if (!db) return 0;
  const row = queryOne(db, 'SELECT COUNT(*) AS cnt FROM resumes');
  return row ? Number(row.cnt) : 0;
}

export function countAtsActiveResumes(db, excludeId = '') {
  if (!db) return 0;
  const row = excludeId
    ? queryOne(db, 'SELECT COUNT(*) AS cnt FROM resumes WHERE ats_active = 1 AND id != ?', [excludeId])
    : queryOne(db, 'SELECT COUNT(*) AS cnt FROM resumes WHERE ats_active = 1');
  return row ? Number(row.cnt) : 0;
}

export function countApplicationsUsingResume(db, resumeId) {
  if (!db || !resumeId) return 0;
  const row = queryOne(db, 'SELECT COUNT(*) AS cnt FROM applications WHERE resume_id = ?', [resumeId]);
  return row ? Number(row.cnt) : 0;
}

/** List all saved resumes (lightweight metadata by default; skips transferring extracted_text blobs). */
export function listResumes(db, { includeText = false } = {}) {
  if (!db) return [];
  const cols = includeText
    ? 'id, drive_file_id, drive_folder_id, drive_path, filename, label, mime_type, size_bytes, uploaded_at, updated_at, ats_active, extracted_text'
    : 'id, drive_file_id, drive_folder_id, drive_path, filename, label, mime_type, size_bytes, uploaded_at, updated_at, ats_active, LENGTH(extracted_text) AS extracted_text_len';
  const rows = queryAll(
    db,
    `SELECT ${cols} FROM resumes ORDER BY ats_active DESC, uploaded_at DESC, updated_at DESC`
  );
  return rows.map(r => mapResumeRow(r, { includeText }));
}

/** Return the <= 5 resumes marked active for ATS scoring, including Option A extracted plain text. */
export function getResumesForAts(db) {
  if (!db) return [];
  const rows = queryAll(
    db,
    `SELECT * FROM resumes
     WHERE ats_active = 1
     ORDER BY updated_at DESC, uploaded_at DESC
     LIMIT ?`,
    [MAX_ATS_RESUMES]
  );
  return rows.map(r => mapResumeRow(r, { includeText: true }));
}

export function getResumeById(db, id, { includeText = true } = {}) {
  if (!db || !id) return null;
  const cols = includeText
    ? '*'
    : 'id, drive_file_id, drive_folder_id, drive_path, filename, label, mime_type, size_bytes, uploaded_at, updated_at, ats_active, LENGTH(extracted_text) AS extracted_text_len';
  const row = queryOne(db, `SELECT ${cols} FROM resumes WHERE id = ?`, [id]);
  return row ? mapResumeRow(row, { includeText }) : null;
}

export function getResumeByDriveFileId(db, driveFileId, { includeText = false } = {}) {
  if (!db || !driveFileId) return null;
  const cols = includeText
    ? '*'
    : 'id, drive_file_id, drive_folder_id, drive_path, filename, label, mime_type, size_bytes, uploaded_at, updated_at, ats_active, LENGTH(extracted_text) AS extracted_text_len';
  const row = queryOne(db, `SELECT ${cols} FROM resumes WHERE drive_file_id = ? LIMIT 1`, [driveFileId]);
  return row ? mapResumeRow(row, { includeText }) : null;
}

/** Insert or replace a resume record. Enforces MAX_ATS_RESUMES and clears extracted_text when inactive. */
export function insertResume(db, payload, { bypassCapCheck = false } = {}) {
  const driveFileId = String(payload.driveFileId ?? payload.drive_file_id ?? '').trim().slice(0, 200);
  const filename = String(payload.filename ?? '').trim().slice(0, 200);
  if (!driveFileId) throw new Error('Missing Google Drive file reference for resume.');
  if (!filename) throw new Error('Enter a filename for the resume.');

  const id = String(payload.id || uid()).trim().slice(0, 64);
  const atsActive = Boolean(payload.atsActive ?? payload.ats_active);

  if (atsActive && !bypassCapCheck && countAtsActiveResumes(db, id) >= MAX_ATS_RESUMES) {
    throw new Error(
      `You can mark up to ${MAX_ATS_RESUMES} resumes active for ATS scoring. Turn off one active resume first.`
    );
  }

  const ts = now();
  // Keep extracted text cached even when not ATS-active so non-active resumes can be scored on demand
  // without repeated Drive downloads/parsing. MAX_RESUME_TEXT caps size.
  const extractedText = cleanResumeText(payload.extractedText ?? payload.extracted_text ?? '');

  const record = {
    id,
    driveFileId,
    driveFolderId: String(payload.driveFolderId ?? payload.drive_folder_id ?? '').trim().slice(0, 200),
    drivePath: String(payload.drivePath ?? payload.drive_path ?? '').trim().slice(0, 500),
    filename,
    label: String(payload.label ?? '').trim().slice(0, 120),
    mimeType: String(payload.mimeType ?? payload.mime_type ?? '').trim().slice(0, 160),
    sizeBytes: Math.max(0, Math.round(Number(payload.sizeBytes ?? payload.size_bytes ?? 0) || 0)),
    uploadedAt: Number.isFinite(payload.uploadedAt ?? payload.uploaded_at)
      ? Math.round(payload.uploadedAt ?? payload.uploaded_at)
      : ts,
    updatedAt: Number.isFinite(payload.updatedAt ?? payload.updated_at)
      ? Math.round(payload.updatedAt ?? payload.updated_at)
      : ts,
    atsActive,
    extractedText,
  };

  execSql(
    db,
    `INSERT OR REPLACE INTO resumes (
       id, drive_file_id, drive_folder_id, drive_path, filename, label, mime_type,
       size_bytes, uploaded_at, updated_at, ats_active, extracted_text
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.driveFileId,
      record.driveFolderId,
      record.drivePath,
      record.filename,
      record.label,
      record.mimeType,
      record.sizeBytes,
      record.uploadedAt,
      record.updatedAt,
      record.atsActive ? 1 : 0,
      record.extractedText,
    ]
  );

  return {
    id: record.id,
    driveFileId: record.driveFileId,
    driveFolderId: record.driveFolderId,
    drivePath: record.drivePath,
    filename: record.filename,
    label: record.label,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    uploadedAt: record.uploadedAt,
    updatedAt: record.updatedAt,
    atsActive: record.atsActive,
    hasExtractedText: record.extractedText.length > 0,
    extractedTextLength: record.extractedText.length,
    extractedText: record.extractedText,
  };
}

/** Update resume metadata, ATS active flag, or Option A extracted text.
    Automatically drops extracted_text when atsActive is set to false. */
export function updateResume(db, id, patch, { syncApplicationSnapshots = true } = {}) {
  const existing = getResumeById(db, id, { includeText: true });
  if (!existing) return null;

  const nextAtsActive = patch.atsActive !== undefined ? Boolean(patch.atsActive) : existing.atsActive;
  if (nextAtsActive && !existing.atsActive && countAtsActiveResumes(db, id) >= MAX_ATS_RESUMES) {
    throw new Error(
      `You can mark up to ${MAX_ATS_RESUMES} resumes active for ATS scoring. Turn off one active resume first.`
    );
  }

  const nextFilename = patch.filename !== undefined ? String(patch.filename || '').trim().slice(0, 200) : existing.filename;
  if (!nextFilename) throw new Error('Resume filename cannot be empty.');

  const nextDrivePath = patch.drivePath !== undefined ? String(patch.drivePath || '').trim().slice(0, 500) : existing.drivePath;
  // Preserve cached extracted text across ATS toggles; only replace when explicitly provided.
  const nextText =
    patch.extractedText !== undefined ? cleanResumeText(patch.extractedText) : existing.extractedText;

  const updated = {
    ...existing,
    driveFileId: patch.driveFileId !== undefined ? String(patch.driveFileId || '').trim().slice(0, 200) : existing.driveFileId,
    driveFolderId: patch.driveFolderId !== undefined ? String(patch.driveFolderId || '').trim().slice(0, 200) : existing.driveFolderId,
    drivePath: nextDrivePath,
    filename: nextFilename,
    label: patch.label !== undefined ? String(patch.label || '').trim().slice(0, 120) : existing.label,
    mimeType: patch.mimeType !== undefined ? String(patch.mimeType || '').trim().slice(0, 160) : existing.mimeType,
    sizeBytes: patch.sizeBytes !== undefined ? Math.max(0, Math.round(Number(patch.sizeBytes) || 0)) : existing.sizeBytes,
    atsActive: nextAtsActive,
    extractedText: nextText,
    updatedAt: now(),
  };

  execSql(
    db,
    `UPDATE resumes
     SET drive_file_id = ?, drive_folder_id = ?, drive_path = ?, filename = ?, label = ?,
         mime_type = ?, size_bytes = ?, updated_at = ?, ats_active = ?, extracted_text = ?
     WHERE id = ?`,
    [
      updated.driveFileId,
      updated.driveFolderId,
      updated.drivePath,
      updated.filename,
      updated.label,
      updated.mimeType,
      updated.sizeBytes,
      updated.updatedAt,
      updated.atsActive ? 1 : 0,
      updated.extractedText,
      id,
    ]
  );

  if (
    syncApplicationSnapshots &&
    (nextFilename !== existing.filename || nextDrivePath !== existing.drivePath)
  ) {
    execSql(
      db,
      `UPDATE applications
       SET resume_filename = ?, resume_drive_path = ?, updated_at = ?
       WHERE resume_id = ?`,
      [nextFilename, nextDrivePath, updated.updatedAt, id]
    );
  }

  return {
    ...updated,
    hasExtractedText: updated.extractedText.length > 0,
    extractedTextLength: updated.extractedText.length,
  };
}

/** Toggle a resume's ATS scoring slot (max 5). Keeps cached extracted_text for reuse. */
export function setResumeAtsActive(db, id, active, extractedText = undefined) {
  const patch = { atsActive: Boolean(active) };
  if (active && extractedText !== undefined) {
    patch.extractedText = extractedText;
  }
  return updateResume(db, id, patch, { syncApplicationSnapshots: false });
}

/** Delete a resume record. Historical applications keep their resume_filename & resume_drive_path snapshots. */
export function deleteResume(db, id, { unlinkApplications = true } = {}) {
  const existing = getResumeById(db, id, { includeText: false });
  if (!existing) return null;

  if (unlinkApplications) {
    execSql(
      db,
      "UPDATE applications SET resume_id = '', updated_at = ? WHERE resume_id = ?",
      [now(), id]
    );
  }
  execSql(db, 'DELETE FROM resumes WHERE id = ?', [id]);
  return existing;
}

export function exportAllResumes(db, { includeText = false } = {}) {
  return listResumes(db, { includeText });
}

/** Import resume metadata rows from a JSON backup without exceeding MAX_ATS_RESUMES. */
export function upsertManyResumes(db, records) {
  if (!records || records.length === 0) return { imported: 0, cappedCount: 0 };
  let imported = 0;
  let cappedCount = 0;

  db.run('BEGIN TRANSACTION');
  try {
    for (const rec of records) {
      if (!rec || typeof rec !== 'object') continue;
      const driveFileId = String(rec.driveFileId ?? rec.drive_file_id ?? '').trim();
      const filename = String(rec.filename ?? '').trim();
      if (!driveFileId || !filename) continue;

      const id = String(rec.id || uid()).trim().slice(0, 64);
      const existing = getResumeById(db, id, { includeText: false });
      const incomingUpdated = Number(rec.updatedAt ?? rec.updated_at ?? rec.uploadedAt ?? rec.uploaded_at ?? 0) || 0;
      if (existing && incomingUpdated < existing.updatedAt) continue;

      let atsActive = Boolean(rec.atsActive ?? rec.ats_active);
      if (atsActive && countAtsActiveResumes(db, id) >= MAX_ATS_RESUMES) {
        atsActive = false;
        cappedCount += 1;
      }

      insertResume(
        db,
        {
          ...rec,
          id,
          driveFileId,
          filename,
          atsActive,
          extractedText: atsActive ? (rec.extractedText ?? rec.extracted_text ?? '') : '',
        },
        { bypassCapCheck: true }
      );
      imported += 1;
    }
    enforceAtsCap(db);
    db.run('COMMIT');
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  }

  return { imported, cappedCount };
}

/* ==================== Sync / Backup / Analytics ==================== */

/** Merge applications and resumes from another SQLite Database into targetDb,
    keeping the newer updated_at per id and preserving the 5-resume ATS cap. */
export function mergeDatabases(targetDb, incomingDb) {
  let mergedCount = 0;

  targetDb.run('BEGIN TRANSACTION');
  try {
    if (tableExists(incomingDb, 'applications')) {
      const incomingApps = queryAll(incomingDb, 'SELECT * FROM applications').map(mapRow);
      for (const row of incomingApps) {
        const existing = getApplicationById(targetDb, row.id);
        if (!existing || row.updatedAt > existing.updatedAt) {
          insertApplication(targetDb, row);
          mergedCount += 1;
        }
      }
    }

    if (tableExists(incomingDb, 'resumes')) {
      const incomingResumes = queryAll(incomingDb, 'SELECT * FROM resumes').map(r =>
        mapResumeRow(r, { includeText: true })
      );
      for (const res of incomingResumes) {
        const existing = getResumeById(targetDb, res.id, { includeText: false });
        if (!existing || res.updatedAt > existing.updatedAt) {
          insertResume(targetDb, res, { bypassCapCheck: true });
          mergedCount += 1;
        }
      }
      enforceAtsCap(targetDb);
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

/** Export all application rows from a SQLite DB as plain objects for JSON backup. */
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

  const totalAll = totalsRow ? Number(totalsRow.total_all) : 0;
  const recentTotalPages = Math.max(1, Math.ceil(totalAll / pageSize));
  const safeRecentPage = Math.min(Math.max(1, recentPage), recentTotalPages);
  const recentOffset = (safeRecentPage - 1) * pageSize;

  const recentRows = queryAll(
    db,
    `SELECT id, company, title, location, url, applied_at, updated_at, status,
            resume_id, resume_filename, resume_drive_path, llm_score_json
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
    resumeId: r.resume_id || '',
    resumeFilename: r.resume_filename || '',
    resumeDrivePath: r.resume_drive_path || '',
    llmScoreJson: parseLlmScoreJson(r.llm_score_json),
  }));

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
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cutoffDateToTs, dayKey, formatBytes, now } from '../lib/data.js';
import { countBeforeDate } from '../lib/db.js';
import { DRIVE_FILES } from '../lib/storage.js';
import { PrivacyPanel } from './Consent.jsx';

function monthsAgoDate(months) {
  const d = new Date(now());
  d.setMonth(d.getMonth() - months);
  return dayKey(d.getTime());
}

export function Settings({
  currentDb,
  archiveDb,
  revision,
  totalActive,
  totalArchived,
  storageInfo,
  storageLoading,
  syncErr,
  onRefreshStorage,
  onSyncNow,
  onSignOut,
  onRequestArchive,
  onRequestCleanup,
  onEnsureArchiveLoaded,
  onExportJson,
  onImportJson,
  theme,
  onThemeChange,
}) {
  const [archiveCutoff, setArchiveCutoff] = useState(() => monthsAgoDate(3));
  const [cleanupCutoff, setCleanupCutoff] = useState(() => monthsAgoDate(6));
  const [cleanupScope, setCleanupScope] = useState('archive'); // 'current' | 'archive' | 'both'
  const [importMsg, setImportMsg] = useState('');
  const [importErr, setImportErr] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const fileRef = useRef(null);

  useEffect(() => {
    onRefreshStorage();
  }, [onRefreshStorage]);

  useEffect(() => {
    if ((cleanupScope === 'archive' || cleanupScope === 'both') && !archiveDb) {
      onEnsureArchiveLoaded();
    }
  }, [cleanupScope, archiveDb, onEnsureArchiveLoaded]);

  const archiveCutoffTs = useMemo(() => cutoffDateToTs(archiveCutoff), [archiveCutoff]);
  const cleanupCutoffTs = useMemo(() => cutoffDateToTs(cleanupCutoff), [cleanupCutoff]);

  const archiveMatchCount = useMemo(
    () => countBeforeDate(currentDb, archiveCutoffTs),
    [currentDb, revision, archiveCutoffTs]
  );

  const cleanupMatchCount = useMemo(() => {
    let total = 0;
    if (cleanupScope === 'current' || cleanupScope === 'both') {
      total += countBeforeDate(currentDb, cleanupCutoffTs);
    }
    if ((cleanupScope === 'archive' || cleanupScope === 'both') && archiveDb) {
      total += countBeforeDate(archiveDb, cleanupCutoffTs);
    }
    return total;
  }, [currentDb, archiveDb, revision, cleanupScope, cleanupCutoffTs]);

  const quotaPct =
    storageInfo && storageInfo.limit && storageInfo.usage != null
      ? Math.min(100, Math.round((storageInfo.usage / storageInfo.limit) * 1000) / 10)
      : null;

  async function handleImportFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportMsg('');
    setImportErr('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const count = onImportJson(parsed);
      setImportMsg(`Imported ${count} application${count === 1 ? '' : 's'} into Active applications.`);
    } catch (err) {
      setImportErr(err.message || 'Could not read that JSON file.');
    }
  }

  return (
    <div className="stack-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Google Account &amp; Storage</h2>
            <p className="muted">Your applications sync automatically to two SQLite files in your Google Drive.</p>
          </div>
          <div className="row-actions">
            <button type="button" onClick={onSyncNow}>Sync now</button>
            <button type="button" className="danger-ghost" onClick={onSignOut}>Sign out</button>
          </div>
        </div>

        {syncErr && <div className="banner banner-error">{syncErr}</div>}

        <div className="storage-box">
          <div className="storage-head">
            <strong>Google Account storage</strong>
            <span className="muted">
              {storageLoading
                ? 'Checking...'
                : storageInfo && storageInfo.usage != null
                ? storageInfo.limit
                  ? `${formatBytes(storageInfo.usage)} of ${formatBytes(storageInfo.limit)} used (${quotaPct}%)`
                  : `${formatBytes(storageInfo.usage)} used`
                : 'Unavailable'}
            </span>
          </div>
          {quotaPct != null && (
            <div className="quota-track" role="progressbar" aria-valuenow={quotaPct} aria-valuemin={0} aria-valuemax={100}>
              <div className="quota-fill" style={{ width: `${Math.max(1, quotaPct)}%` }} />
            </div>
          )}
          <div className="storage-files">
            <div>
              <span className="muted">Active file (<code>{DRIVE_FILES.current}</code>)</span>
              <strong>
                {storageInfo ? formatBytes(storageInfo.currentFileSize) : '—'} &middot; {totalActive} active
              </strong>
            </div>
            <div>
              <span className="muted">Archive file (<code>{DRIVE_FILES.archive}</code>)</span>
              <strong>
                {storageInfo ? formatBytes(storageInfo.archiveFileSize) : '—'}
                {totalArchived != null ? ` · ${totalArchived} archived` : ''}
              </strong>
            </div>
          </div>
          <p className="muted storage-note">
            Google includes 15 GB of free storage across Drive, Gmail, and Photos. Application Tracker charges no storage fee.
          </p>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Archive &amp; Cleanup by Date</h2>
            <p className="muted">Move older applications to Archive or permanently delete old records to shrink file size.</p>
          </div>
        </div>

        {actionMsg && <p className="ok-text">{actionMsg}</p>}

        <div className="setting-row">
          <div>
            <strong>Archive older applications</strong>
            <p className="muted">
              Move active applications dated before this date into <code>{DRIVE_FILES.archive}</code>.
            </p>
          </div>
          <div className="date-action">
            <input
              type="date"
              aria-label="Archive cutoff date"
              value={archiveCutoff}
              onChange={e => setArchiveCutoff(e.target.value)}
            />
            <button
              type="button"
              disabled={archiveMatchCount === 0}
              onClick={() => {
                setActionMsg('');
                onRequestArchive({
                  cutoffDate: archiveCutoff,
                  cutoffTs: archiveCutoffTs,
                  count: archiveMatchCount,
                  onDone: n => setActionMsg(`Archived ${n} application${n === 1 ? '' : 's'}.`),
                });
              }}
            >
              Archive ({archiveMatchCount})
            </button>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>Permanent cleanup</strong>
            <p className="muted">
              Permanently delete applications dated before this date and compact the SQLite file.
            </p>
          </div>
          <div className="date-action">
            <select
              aria-label="Cleanup target"
              value={cleanupScope}
              onChange={e => setCleanupScope(e.target.value)}
            >
              <option value="archive">Archive only</option>
              <option value="current">Active only</option>
              <option value="both">Active + Archive</option>
            </select>
            <input
              type="date"
              aria-label="Cleanup cutoff date"
              value={cleanupCutoff}
              onChange={e => setCleanupCutoff(e.target.value)}
            />
            <button
              type="button"
              className="danger-ghost"
              disabled={cleanupMatchCount === 0}
              onClick={() => {
                setActionMsg('');
                onRequestCleanup({
                  scope: cleanupScope,
                  cutoffDate: cleanupCutoff,
                  cutoffTs: cleanupCutoffTs,
                  count: cleanupMatchCount,
                  onDone: n => setActionMsg(`Permanently deleted ${n} application${n === 1 ? '' : 's'}.`),
                });
              }}
            >
              Delete ({cleanupMatchCount})
            </button>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Backup &amp; Import</h2>
            <p className="muted">Download a JSON copy anytime, or import an existing backup or job-radar export.</p>
          </div>
          <div className="row-actions">
            <button type="button" onClick={onExportJson}>Export JSON</button>
            <button type="button" onClick={() => fileRef.current?.click()}>Import JSON</button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={handleImportFile}
            />
          </div>
        </div>
        {importMsg && <p className="ok-text">{importMsg}</p>}
        {importErr && <p className="error-text">{importErr}</p>}
      </section>

      <PrivacyPanel />

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Appearance</h2>
            <p className="muted">Choose light or dark theme for this browser.</p>
          </div>
          <div className="pill-tabs" role="radiogroup" aria-label="Theme">
            {[
              ['light', 'Light'],
              ['dark', 'Dark'],
              ['system', 'System'],
            ].map(([val, label]) => (
              <button
                key={val}
                type="button"
                role="radio"
                aria-checked={theme === val}
                className={theme === val ? 'pill-tab on' : 'pill-tab'}
                onClick={() => onThemeChange(val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="card security-card">
        <h2>Security &amp; Data Handling</h2>
        <ul className="security-list">
          <li><strong>Limited Drive scope:</strong> Uses <code>drive.file</code> so the app can access only its own two SQLite files, never your other Drive files.</li>
          <li><strong>In-memory session token:</strong> Your Google access token stays in browser memory only and expires after about 1 hour.</li>
          <li><strong>Shared devices:</strong> Clicking <strong>Sign out</strong> revokes the session token and clears all local app data from this browser.</li>
          <li><strong>No data harvesting:</strong> Job links and descriptions never leave your browser and Google Drive.</li>
        </ul>
      </section>
    </div>
  );
}

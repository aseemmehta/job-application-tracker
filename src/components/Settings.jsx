import React, { useEffect, useMemo, useState } from 'react';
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
  theme,
  onThemeChange,
}) {
  const [archiveCutoff, setArchiveCutoff] = useState(() => monthsAgoDate(3));
  const [cleanupCutoff, setCleanupCutoff] = useState(() => monthsAgoDate(6));
  const [archiveMsg, setArchiveMsg] = useState('');
  const [cleanupMsg, setCleanupMsg] = useState('');

  useEffect(() => {
    onRefreshStorage();
  }, [onRefreshStorage]);

  useEffect(() => {
    if (!archiveDb) {
      onEnsureArchiveLoaded();
    }
  }, [archiveDb, onEnsureArchiveLoaded]);

  const archiveCutoffTs = useMemo(() => cutoffDateToTs(archiveCutoff), [archiveCutoff]);
  const cleanupCutoffTs = useMemo(() => cutoffDateToTs(cleanupCutoff), [cleanupCutoff]);

  const archiveMatchCount = useMemo(
    () => countBeforeDate(currentDb, archiveCutoffTs),
    [currentDb, revision, archiveCutoffTs]
  );

  const cleanupMatchCount = useMemo(() => {
    let total = countBeforeDate(currentDb, cleanupCutoffTs);
    if (archiveDb) {
      total += countBeforeDate(archiveDb, cleanupCutoffTs);
    }
    return total;
  }, [currentDb, archiveDb, revision, cleanupCutoffTs]);

  const appStorageBytes =
    storageInfo != null
      ? (storageInfo.currentFileSize || 0) + (storageInfo.archiveFileSize || 0)
      : null;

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
            <strong>Storage used by Application Tracker</strong>
            <span className="muted">
              {storageLoading
                ? 'Checking...'
                : appStorageBytes != null
                ? formatBytes(appStorageBytes)
                : 'Unavailable'}
            </span>
          </div>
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
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Archive</h2>
            <p className="muted">
              Move older active applications into <code>{DRIVE_FILES.archive}</code> without deleting them.
            </p>
          </div>
        </div>

        {archiveMsg && <p className="ok-text">{archiveMsg}</p>}

        <div className="setting-row">
          <div>
            <strong>Archive older applications</strong>
            <p className="muted">
              Move active applications dated before this date into Archive.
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
                setArchiveMsg('');
                onRequestArchive({
                  cutoffDate: archiveCutoff,
                  cutoffTs: archiveCutoffTs,
                  count: archiveMatchCount,
                  onDone: n => setArchiveMsg(`Archived ${n} application${n === 1 ? '' : 's'}.`),
                });
              }}
            >
              Archive ({archiveMatchCount})
            </button>
          </div>
        </div>
      </section>

      <section className="card card-danger">
        <div className="card-head">
          <div>
            <h2>Cleanup</h2>
            <p className="muted">Applies to both Active and Archive records.</p>
          </div>
        </div>

        {cleanupMsg && <p className="ok-text">{cleanupMsg}</p>}

        <div className="setting-row">
          <div>
            <strong>Permanent cleanup (Active + Archive)</strong>
            <p className="danger-note">
              Danger: This action will permanently delete your data. Archiving might be better.
            </p>
          </div>
          <div className="date-action">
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
                setCleanupMsg('');
                onRequestCleanup({
                  scope: 'both',
                  cutoffDate: cleanupCutoff,
                  cutoffTs: cleanupCutoffTs,
                  count: cleanupMatchCount,
                  onDone: n => setCleanupMsg(`Permanently deleted ${n} application${n === 1 ? '' : 's'}.`),
                });
              }}
            >
              Delete ({cleanupMatchCount})
            </button>
          </div>
        </div>
      </section>

      <PrivacyPanel />

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Appearance</h2>
            <p className="muted">Choose light, dark, or system theme for this browser.</p>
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
    </div>
  );
}
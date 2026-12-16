import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Analytics } from './components/Analytics.jsx';
import { Applied } from './components/Applied.jsx';
import { Archive } from './components/Archive.jsx';
import { ConfirmDialog } from './components/ConfirmDialog.jsx';
import { ConsentBanner } from './components/Consent.jsx';
import { Login } from './components/Login.jsx';
import { Settings } from './components/Settings.jsx';
import { initAnalytics, trackPageView, trackSaveApplication } from './lib/analytics.js';
import { parseImportPayload } from './lib/data.js';
import {
  closeDatabase,
  companyExists,
  countAll,
  deleteApplication,
  deleteOlderThan,
  exportAllRows,
  insertApplication,
  listCompanies,
  moveOlderThan,
  moveOneById,
  updateApplication,
  upsertMany,
} from './lib/db.js';
import { Drive, LS, NeedAuth } from './lib/storage.js';

const TABS = [
  { id: 'applied', label: 'Applied' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'archive', label: 'Archive' },
  { id: 'settings', label: 'Settings' },
];

function parseHashTab() {
  const cleaned = window.location.hash.replace(/^#\/?/, '').split(/[/?#]/)[0].toLowerCase();
  return TABS.some(t => t.id === cleaned) ? cleaned : 'applied';
}

function resolveTheme(mode) {
  if (mode === 'light' || mode === 'dark') return mode;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export default function App() {
  const [signedIn, setSignedIn] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState('');

  const currentDbRef = useRef(null);
  const archiveDbRef = useRef(null);
  const [revision, setRevision] = useState(0);
  const bump = useCallback(() => setRevision(r => r + 1), []);

  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveErr, setArchiveErr] = useState('');

  const [tab, setTab] = useState(parseHashTab);
  const [theme, setTheme] = useState(() => LS.get('at-theme') || 'light');

  const [syncState, setSyncState] = useState('idle'); // 'idle' | 'syncing' | 'saved' | 'need-auth' | 'error'
  const [syncErr, setSyncErr] = useState('');

  const [storageInfo, setStorageInfo] = useState(null);
  const [storageLoading, setStorageLoading] = useState(false);

  const [dialog, setDialog] = useState(null);

  useEffect(() => {
    initAnalytics();
  }, []);

  useEffect(() => {
    const apply = () => {
      document.documentElement.setAttribute('data-theme', resolveTheme(theme));
    };
    apply();
    LS.set('at-theme', theme);
    if (theme !== 'system' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    const onHash = () => setTab(parseHashTab());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback(nextTab => {
    setTab(nextTab);
    const target = `#/${nextTab}`;
    if (window.location.hash !== target) {
      window.location.hash = target;
    }
    trackPageView(nextTab);
  }, []);

  const refreshStorageInfo = useCallback(async () => {
    if (!Drive.hasActiveToken()) return;
    setStorageLoading(true);
    try {
      const info = await Drive.getStorageInfo();
      setStorageInfo(info);
    } catch (e) {
      if (e instanceof NeedAuth) {
        setSyncState('need-auth');
        setSyncErr('Session expired. Sign in to resume syncing.');
      }
    } finally {
      setStorageLoading(false);
    }
  }, []);

  // Lazy-load archive SQLite database from Drive only when needed
  const ensureArchiveLoaded = useCallback(async ({ createIfMissing = false } = {}) => {
    if (archiveDbRef.current) return archiveDbRef.current;
    setArchiveLoading(true);
    setArchiveErr('');
    try {
      const { db } = await Drive.loadSlot('archive', { createIfMissing });
      archiveDbRef.current = db;
      bump();
      return db;
    } catch (e) {
      if (e instanceof NeedAuth) {
        setSyncState('need-auth');
        setArchiveErr('Session expired. Sign in with Google to open Archive.');
      } else {
        setArchiveErr(e.message || 'Could not load Archive from Google Drive.');
      }
      return null;
    } finally {
      setArchiveLoading(false);
    }
  }, [bump]);

  useEffect(() => {
    if (signedIn && tab === 'archive' && !archiveDbRef.current && !archiveLoading) {
      ensureArchiveLoaded({ createIfMissing: false });
    }
  }, [signedIn, tab, archiveLoading, ensureArchiveLoaded]);

  // Persist a slot via silent write-through cache -> Google Drive
  const syncSlot = useCallback(
    slot => {
      const ref = slot === 'archive' ? archiveDbRef : currentDbRef;
      if (!ref.current) return Promise.resolve();
      setSyncState('syncing');
      setSyncErr('');
      return Drive.saveSlot(slot, () => ref.current, bump)
        .then(() => {
          setSyncState('saved');
        })
        .catch(e => {
          if (e instanceof NeedAuth) {
            setSyncState('need-auth');
            setSyncErr('Session expired. Sign in with Google to save changes to Drive.');
          } else {
            setSyncState('error');
            setSyncErr(e.message || 'Could not sync to Google Drive.');
          }
        });
    },
    [bump]
  );

  // Google Login -> automatically opens/creates application-tracker-current.sqlite on Drive
  const handleSignIn = useCallback(async () => {
    setAuthBusy(true);
    setAuthErr('');
    setSyncErr('');
    try {
      await Drive.signIn();
      if (!currentDbRef.current) {
        const { db } = await Drive.loadSlot('current', { createIfMissing: true });
        currentDbRef.current = db;
        bump();
      } else {
        // Re-auth after token expiry: flush any pending writes cleanly
        await syncSlot('current');
        if (archiveDbRef.current) {
          await syncSlot('archive');
        }
      }
      setSignedIn(true);
      setSyncState('saved');
      trackPageView(parseHashTab());
    } catch (e) {
      setAuthErr(e.message || 'Could not sign in with Google.');
    } finally {
      setAuthBusy(false);
    }
  }, [bump, syncSlot]);

  // Re-pull remote changes on window focus
  const pullRemote = useCallback(async () => {
    if (!signedIn || !Drive.hasActiveToken() || !currentDbRef.current) return;
    try {
      const updatedCurrent = await Drive.pullIfChanged('current', currentDbRef.current);
      if (updatedCurrent) {
        closeDatabase(currentDbRef.current);
        currentDbRef.current = updatedCurrent;
        bump();
      }
      if (archiveDbRef.current) {
        const updatedArchive = await Drive.pullIfChanged('archive', archiveDbRef.current);
        if (updatedArchive) {
          closeDatabase(archiveDbRef.current);
          archiveDbRef.current = updatedArchive;
          bump();
        }
      }
    } catch (e) {
      if (e instanceof NeedAuth) {
        setSyncState('need-auth');
        setSyncErr('Session expired. Sign in with Google to sync.');
      }
    }
  }, [signedIn, bump]);

  useEffect(() => {
    if (!signedIn) return undefined;
    const onFocus = () => {
      if (document.visibilityState === 'visible') pullRemote();
    };
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('focus', onFocus);
    };
  }, [signedIn, pullRemote]);

  const handleSyncNow = useCallback(async () => {
    if (!Drive.hasActiveToken()) {
      await handleSignIn();
      return;
    }
    await pullRemote();
    await syncSlot('current');
    if (archiveDbRef.current) {
      await syncSlot('archive');
    }
    await refreshStorageInfo();
  }, [handleSignIn, pullRemote, syncSlot, refreshStorageInfo]);

  const handleSignOut = useCallback(async () => {
    closeDatabase(currentDbRef.current);
    closeDatabase(archiveDbRef.current);
    currentDbRef.current = null;
    archiveDbRef.current = null;
    await Drive.signOut();
    setSignedIn(false);
    setStorageInfo(null);
    setSyncState('idle');
    setSyncErr('');
    setArchiveErr('');
    bump();
  }, [bump]);

  // Applied CRUD
  const handleAdd = useCallback(
    payload => {
      const db = currentDbRef.current;
      if (!db) return;
      const isNewCompany = !companyExists(db, payload.company);
      const saved = insertApplication(db, payload);
      bump();
      syncSlot('current');
      trackSaveApplication({
        companyName: saved.company,
        isNewCompany,
        action: 'create',
        hasDescription: Boolean(saved.description),
      });
    },
    [bump, syncSlot]
  );

  const handleUpdate = useCallback(
    (id, patch, { trackSave = false } = {}) => {
      const db = currentDbRef.current;
      if (!db) return;
      const isNewCompany = patch.company ? !companyExists(db, patch.company) : false;
      const updated = updateApplication(db, id, patch);
      if (!updated) return;
      bump();
      syncSlot('current');
      if (trackSave) {
        trackSaveApplication({
          companyName: updated.company,
          isNewCompany,
          action: 'update',
          hasDescription: Boolean(updated.description),
        });
      }
    },
    [bump, syncSlot]
  );

  const handleRequestDeleteActive = useCallback(app => {
    setDialog({
      title: 'Delete application?',
      message: `Remove ${app.company} — ${app.title}? Its saved job description will also be deleted.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        deleteApplication(currentDbRef.current, app.id);
        bump();
        syncSlot('current');
        setDialog(null);
      },
    });
  }, [bump, syncSlot]);

  // Archive actions
  const handleRestoreFromArchive = useCallback(
    app => {
      if (!archiveDbRef.current || !currentDbRef.current) return;
      moveOneById(archiveDbRef.current, currentDbRef.current, app.id);
      bump();
      syncSlot('current');
      syncSlot('archive');
    },
    [bump, syncSlot]
  );

  const handleRequestDeleteArchive = useCallback(app => {
    setDialog({
      title: 'Delete archived application?',
      message: `Permanently delete ${app.company} — ${app.title} from Archive?`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        deleteApplication(archiveDbRef.current, app.id);
        bump();
        syncSlot('archive');
        setDialog(null);
      },
    });
  }, [bump, syncSlot]);

  // Settings: Archive by date & Cleanup by date
  const handleRequestArchiveByDate = useCallback(
    ({ cutoffDate, cutoffTs, count, onDone }) => {
      setDialog({
        title: 'Archive older applications?',
        message: `Move ${count} active application${count === 1 ? '' : 's'} dated before ${cutoffDate} into Archive?`,
        confirmLabel: `Archive ${count}`,
        danger: false,
        onConfirm: async () => {
          setDialog(null);
          const archDb = await ensureArchiveLoaded({ createIfMissing: true });
          if (!archDb || !currentDbRef.current) return;
          const moved = moveOlderThan(currentDbRef.current, archDb, cutoffTs);
          bump();
          await Promise.all([syncSlot('current'), syncSlot('archive')]);
          await refreshStorageInfo();
          if (onDone) onDone(moved);
        },
      });
    },
    [ensureArchiveLoaded, bump, syncSlot, refreshStorageInfo]
  );

  const handleRequestCleanupByDate = useCallback(
    ({ scope, cutoffDate, cutoffTs, count, onDone }) => {
      const scopeLabel =
        scope === 'both' ? 'Active and Archive' : scope === 'current' ? 'Active' : 'Archive';
      setDialog({
        title: 'Permanently delete applications?',
        message: `Delete ${count} application${count === 1 ? '' : 's'} from ${scopeLabel} dated before ${cutoffDate}? This cannot be undone.`,
        confirmLabel: `Delete ${count}`,
        danger: true,
        onConfirm: async () => {
          setDialog(null);
          let deleted = 0;
          const syncTasks = [];
          if ((scope === 'current' || scope === 'both') && currentDbRef.current) {
            deleted += deleteOlderThan(currentDbRef.current, cutoffTs);
            syncTasks.push(syncSlot('current'));
          }
          if (scope === 'archive' || scope === 'both') {
            const archDb = await ensureArchiveLoaded({ createIfMissing: false });
            if (archDb) {
              deleted += deleteOlderThan(archDb, cutoffTs);
              syncTasks.push(syncSlot('archive'));
            }
          }
          bump();
          await Promise.all(syncTasks);
          await refreshStorageInfo();
          if (onDone) onDone(deleted);
        },
      });
    },
    [ensureArchiveLoaded, bump, syncSlot, refreshStorageInfo]
  );

  // JSON Export & Import
  const handleExportJson = useCallback(() => {
    const payload = {
      v: 2,
      exportedAt: new Date().toISOString(),
      applications: exportAllRows(currentDbRef.current),
      archivedApplications: archiveDbRef.current ? exportAllRows(archiveDbRef.current) : undefined,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `application-tracker-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleImportJson = useCallback(
    parsed => {
      const rows = parseImportPayload(parsed);
      if (!rows) {
        throw new Error('File does not look like an Application Tracker or job-radar JSON export.');
      }
      const imported = upsertMany(currentDbRef.current, rows);
      bump();
      syncSlot('current');
      return imported;
    },
    [bump, syncSlot]
  );

  const totalActive = useMemo(() => countAll(currentDbRef.current), [revision, signedIn]);
  const totalArchived = useMemo(
    () => (archiveDbRef.current ? countAll(archiveDbRef.current) : null),
    [revision, signedIn]
  );
  const activeCompanies = useMemo(() => listCompanies(currentDbRef.current), [revision, signedIn]);

  const effectiveTheme = resolveTheme(theme);

  if (!signedIn) {
    return (
      <>
        <Login
          busy={authBusy}
          error={authErr}
          configured={Drive.isConfigured()}
          onSignIn={handleSignIn}
        />
        <ConsentBanner />
      </>
    );
  }

  const tabIndex = Math.max(0, TABS.findIndex(t => t.id === tab));

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6L9 17l-5-5" />
            </svg>
          </span>
          <h1>Application Tracker</h1>
        </div>

        <nav className="seg-nav" style={{ '--n': TABS.length, '--i': tabIndex }} aria-label="Main sections">
          <span className="seg-thumb" aria-hidden="true" />
          {TABS.map(item => (
            <button
              key={item.id}
              type="button"
              className={`seg-tab ${tab === item.id ? 'on' : ''}`}
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => navigate(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="top-actions">
          <span className={`sync-pill ${syncState === 'error' || syncState === 'need-auth' ? 'warn' : ''}`}>
            <span className={`dot ${syncState === 'saved' ? 'ok' : syncState === 'syncing' ? 'live' : ''}`} />
            {syncState === 'syncing'
              ? 'Syncing...'
              : syncState === 'need-auth'
              ? 'Session expired'
              : syncState === 'error'
              ? 'Sync issue'
              : 'Google Drive'}
            {syncState === 'need-auth' && (
              <button type="button" className="mini-pill-btn" onClick={handleSignIn}>
                Sign in
              </button>
            )}
          </span>

          <button
            type="button"
            className="icon-btn"
            aria-label={`Switch to ${effectiveTheme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${effectiveTheme === 'dark' ? 'light' : 'dark'} theme`}
            onClick={() => setTheme(effectiveTheme === 'dark' ? 'light' : 'dark')}
          >
            {effectiveTheme === 'dark' ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
        </div>
      </header>

      <main className="page">
        {syncErr && tab !== 'settings' && (
          <div className="banner banner-error">
            <span>{syncErr}</span>
            <button type="button" className="mini" onClick={handleSignIn}>
              Sign in with Google
            </button>
          </div>
        )}

        {tab === 'applied' && (
          <Applied
            db={currentDbRef.current}
            revision={revision}
            companies={activeCompanies}
            totalActive={totalActive}
            onAdd={handleAdd}
            onUpdate={handleUpdate}
            onDelete={handleRequestDeleteActive}
          />
        )}

        {tab === 'analytics' && (
          <Analytics db={currentDbRef.current} revision={revision} />
        )}

        {tab === 'archive' && (
          <Archive
            db={archiveDbRef.current}
            revision={revision}
            loading={archiveLoading}
            error={archiveErr}
            onRetry={() => ensureArchiveLoaded({ createIfMissing: false })}
            onRestore={handleRestoreFromArchive}
            onDelete={handleRequestDeleteArchive}
          />
        )}

        {tab === 'settings' && (
          <Settings
            currentDb={currentDbRef.current}
            archiveDb={archiveDbRef.current}
            revision={revision}
            totalActive={totalActive}
            totalArchived={totalArchived}
            storageInfo={storageInfo}
            storageLoading={storageLoading}
            syncErr={syncErr}
            onRefreshStorage={refreshStorageInfo}
            onSyncNow={handleSyncNow}
            onSignOut={handleSignOut}
            onRequestArchive={handleRequestArchiveByDate}
            onRequestCleanup={handleRequestCleanupByDate}
            onEnsureArchiveLoaded={() => ensureArchiveLoaded({ createIfMissing: false })}
            onExportJson={handleExportJson}
            onImportJson={handleImportJson}
            theme={theme}
            onThemeChange={setTheme}
          />
        )}

        <footer className="site-footer">
          <span>Application Tracker</span>
          <span aria-hidden="true">&middot;</span>
          <a href="./privacy.html">Privacy policy</a>
          <span aria-hidden="true">&middot;</span>
          <a href="./terms.html">Terms of service</a>
        </footer>
      </main>

      <ConsentBanner />

      <ConfirmDialog
        open={Boolean(dialog)}
        title={dialog?.title || ''}
        message={dialog?.message || ''}
        confirmLabel={dialog?.confirmLabel || 'Confirm'}
        danger={Boolean(dialog?.danger)}
        onConfirm={() => dialog?.onConfirm && dialog.onConfirm()}
        onCancel={() => setDialog(null)}
      />
    </div>
  );
}

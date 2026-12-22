import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Analytics } from './components/Analytics.jsx';
import { Applied } from './components/Applied.jsx';
import { Archive } from './components/Archive.jsx';
import { ConfirmDialog } from './components/ConfirmDialog.jsx';
import { ConsentBanner } from './components/Consent.jsx';
import Login from './components/Login';
import './components/Login.css';
import OnboardingModal, {
  hasCompletedOnboarding,
  markOnboardingComplete,
} from './components/OnboardingModal.jsx';
import { Resumes } from './components/Resumes.jsx';
import { Settings, readAtsEnabled, readByokConfig, saveByokConfig } from './components/Settings.jsx';
import { initAnalytics, trackPageView, trackSaveApplication } from './lib/analytics.js';
import {
  closeDatabase,
  companyExists,
  countAll,
  countApplicationsUsingResume,
  countResumes,
  copyOlderThan,
  deleteApplication,
  deleteOlderThan,
  deleteResume,
  insertApplication,
  insertResume,
  listCompanies,
  listResumes,
  moveOlderThan,
  moveOneById,
  setResumeAtsActive,
  updateApplication,
  updateResume,
} from './lib/db.js';
import { Drive, LS, NeedAuth } from './lib/storage.js';

const TABS = [
  { id: 'applied', label: 'Applied' },
  { id: 'resumes', label: 'Resumes' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'archive', label: 'Archive' },
  { id: 'settings', label: 'Settings' },
];

const SLOW_RESTORE_MS = 3500;
const RESTORE_TIMEOUT_MS = 8000;

/* All apps on aseemmehta.github.io share the "theme" key. This app also keeps its
   own preference (including "system") so the Settings option still works. */
const THEME_KEY = 'theme';
const THEME_PREF_KEY = 'at-theme';

function initialTheme() {
  const shared = LS.get(THEME_KEY);
  if (shared === 'light' || shared === 'dark') return shared;
  const pref = LS.get(THEME_PREF_KEY);
  return pref === 'light' || pref === 'dark' || pref === 'system' ? pref : 'system';
}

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
  const [restoring, setRestoring] = useState(() => Drive.hasActiveToken());
  const [slowRestore, setSlowRestore] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState('');

  const currentDbRef = useRef(null);
  const archiveDbRef = useRef(null);
  const restoringRef = useRef(false);
  const [revision, setRevision] = useState(0);
  const bump = useCallback(() => setRevision(r => r + 1), []);

  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveErr, setArchiveErr] = useState('');

  const [tab, setTab] = useState(parseHashTab);
  const [theme, setTheme] = useState(initialTheme);
  const [menuOpen, setMenuOpen] = useState(false);

  const [syncState, setSyncState] = useState('idle'); // 'idle' | 'syncing' | 'saved' | 'need-auth' | 'error'
  const [syncErr, setSyncErr] = useState('');
  const pendingSyncCountRef = useRef(0);

  const [storageInfo, setStorageInfo] = useState(null);
  const [storageLoading, setStorageLoading] = useState(false);

  const [dialog, setDialog] = useState(null);

  const [atsEnabled, setAtsEnabled] = useState(() => readAtsEnabled());
  const [byokConfig, setByokConfig] = useState(() => readByokConfig());
  const [driveHydrated, setDriveHydrated] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  useEffect(() => {
    initAnalytics();
  }, []);

  useEffect(() => {
    const apply = () => {
      document.documentElement.setAttribute('data-theme', resolveTheme(theme));
    };
    apply();
    LS.set(THEME_PREF_KEY, theme);
    // Publish the resolved choice for the other sites; "system" clears the shared key.
    LS.set(THEME_KEY, theme === 'system' ? null : theme);
    if (theme !== 'system' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  // Follow theme changes made in another tab or another site on this origin.
  useEffect(() => {
    const onStorage = e => {
      if (e.key !== THEME_KEY) return;
      setTheme(e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'system');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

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
      const resumesMeta = currentDbRef.current ? listResumes(currentDbRef.current, { includeText: false }) : null;
      const info = await Drive.getStorageInfo(resumesMeta);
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

  const syncSlot = useCallback(
    slot => {
      const ref = slot === 'archive' ? archiveDbRef : currentDbRef;
      if (!ref.current) return Promise.resolve();
      pendingSyncCountRef.current += 1;
      setSyncState('syncing');
      setSyncErr('');
      return Drive.saveSlot(slot, () => ref.current, bump)
        .then(() => {
          pendingSyncCountRef.current = Math.max(0, pendingSyncCountRef.current - 1);
          if (pendingSyncCountRef.current === 0) {
            setSyncState('saved');
          }
        })
        .catch(e => {
          pendingSyncCountRef.current = Math.max(0, pendingSyncCountRef.current - 1);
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

  const handleSignIn = useCallback(async () => {
    restoringRef.current = false;
    setRestoring(false);
    setSlowRestore(false);
    setAuthBusy(true);
    setAuthErr('');
    setSyncErr('');
    try {
      await Drive.signIn();
      if (!currentDbRef.current) {
        const { db } = await Drive.loadSlot('current', { createIfMissing: true });
        currentDbRef.current = db;
        setDriveHydrated(true);
        bump();
      } else {
        await syncSlot('current');
        if (archiveDbRef.current) {
          await syncSlot('archive');
        }
        setDriveHydrated(true);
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

  useEffect(() => {
    if (!Drive.hasActiveToken()) {
      restoringRef.current = false;
      setRestoring(false);
      return;
    }

    let cancelled = false;
    let timedOut = false;
    let allowLateCommit = false;
    restoringRef.current = true;
    setRestoring(true);
    setSlowRestore(false);
    setSyncState('syncing');

    const slowTimer = setTimeout(() => {
      if (!cancelled && restoringRef.current) {
        setSlowRestore(true);
      }
    }, SLOW_RESTORE_MS);

    const timeoutTimer = setTimeout(() => {
      if (!cancelled && restoringRef.current) {
        timedOut = true;
        // Keep restore running in background, but only commit its result if the
        // user is still on the pre-sign-in screen (no local DB/session yet).
        allowLateCommit = !currentDbRef.current && !signedIn;
        restoringRef.current = false;
        setRestoring(false);
        if (!allowLateCommit) {
          setSyncState('syncing');
        }
      }
    }, RESTORE_TIMEOUT_MS);

    (async () => {
      let hydratedFromCache = false;
      try {
        const cachedDb = await Drive.loadSlotFromCache('current');
        if (cancelled) {
          closeDatabase(cachedDb);
          return;
        }
        if (cachedDb && !currentDbRef.current) {
          currentDbRef.current = cachedDb;
          hydratedFromCache = true;
          restoringRef.current = false;
          setRestoring(false);
          setSignedIn(true);
          setSyncState('syncing');
          bump();
        }

        const { db } = await Drive.loadSlot('current', { createIfMissing: true });
        if (cancelled) {
          closeDatabase(db);
          return;
        }

        // If the user manually signed in after a timeout, don't clobber that session.
        if (timedOut && !allowLateCommit) {
          closeDatabase(db);
          return;
        }

        if (hydratedFromCache && currentDbRef.current && currentDbRef.current !== db) {
          closeDatabase(currentDbRef.current);
        }
        if (!hydratedFromCache && currentDbRef.current && currentDbRef.current !== db) {
          // A manual sign-in won the race after timeout; keep its DB.
          closeDatabase(db);
          return;
        }

        currentDbRef.current = db;
        setDriveHydrated(true);
        setSignedIn(true);
        setSyncState('saved');
        setSyncErr('');
        bump();
      } catch (e) {
        if (cancelled) return;
        if (timedOut && !allowLateCommit) return;
        if (e instanceof NeedAuth && !hydratedFromCache) {
          setSignedIn(false);
          setSyncState('idle');
        } else if (!hydratedFromCache) {
          setSyncState('error');
          setSyncErr(e.message || 'Could not restore session from Google Drive.');
        } else {
          setSyncState('syncing');
        }
      } finally {
        clearTimeout(slowTimer);
        clearTimeout(timeoutTimer);
        if (!cancelled) {
          restoringRef.current = false;
          if (!timedOut) setRestoring(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      restoringRef.current = false;
      clearTimeout(slowTimer);
      clearTimeout(timeoutTimer);
    };
  }, [bump, signedIn]);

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
    restoringRef.current = false;
    setRestoring(false);
    setSlowRestore(false);
    closeDatabase(currentDbRef.current);
    closeDatabase(archiveDbRef.current);
    currentDbRef.current = null;
    archiveDbRef.current = null;
    await Drive.signOut();
    setSignedIn(false);
    setDriveHydrated(false);
    setStorageInfo(null);
    setSyncState('idle');
    setSyncErr('');
    setArchiveErr('');
    bump();
  }, [bump]);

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

  const handleAddResumeRecord = useCallback(
    payload => {
      const db = currentDbRef.current;
      if (!db) return null;
      const saved = insertResume(db, payload);
      bump();
      syncSlot('current');
      refreshStorageInfo();
      return saved;
    },
    [bump, syncSlot, refreshStorageInfo]
  );

  const handleUpdateResumeRecord = useCallback(
    (id, patch) => {
      const db = currentDbRef.current;
      if (!db) return null;
      const updated = updateResume(db, id, patch);
      if (!updated) return null;
      bump();
      syncSlot('current');
      refreshStorageInfo();
      return updated;
    },
    [bump, syncSlot, refreshStorageInfo]
  );

  const handleToggleResumeAts = useCallback(
    (id, active, extractedText = undefined) => {
      if (!atsEnabled) return null;
      const db = currentDbRef.current;
      if (!db) return null;
      const updated = setResumeAtsActive(db, id, active, extractedText);
      if (!updated) return null;
      bump();
      syncSlot('current');
      return updated;
    },
    [atsEnabled, bump, syncSlot]
  );

  const handleRequestDeleteResume = useCallback(
    resume => {
      const db = currentDbRef.current;
      if (!db || !resume) return;
      const linkedCount = countApplicationsUsingResume(db, resume.id);
      const pathText = resume.drivePath ? ` (${resume.drivePath})` : '';
      const linkedNote =
        linkedCount > 0
          ? ` ${linkedCount} active application${linkedCount === 1 ? '' : 's'} will keep the recorded filename and Drive path snapshot.`
          : '';

      setDialog({
        title: 'Delete resume?',
        message: `Move "${resume.filename}"${pathText} to Google Drive Trash and remove it from your tracker?${linkedNote}`,
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: async () => {
          setDialog(null);
          try {
            if (resume.driveFileId && Drive.hasActiveToken()) {
              await Drive.deleteResumeFile(resume.driveFileId, { permanent: false });
            }
          } catch (e) {
            if (e instanceof NeedAuth) {
              setSyncState('need-auth');
              setSyncErr('Session expired. Sign in with Google to update Google Drive.');
              return;
            }
          }
          deleteResume(currentDbRef.current, resume.id, { unlinkApplications: true });
          bump();
          await syncSlot('current');
          await refreshStorageInfo();
        },
      });
    },
    [bump, syncSlot, refreshStorageInfo]
  );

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
      onConfirm: async () => {
        setDialog(null);
        deleteApplication(archiveDbRef.current, app.id);
        bump();
        try {
          await syncSlot('archive');
        } catch (e) {
          if (e instanceof NeedAuth) {
            setSyncState('need-auth');
            setSyncErr('Session expired. Sign in with Google to sync archive deletion.');
          } else {
            setSyncState('error');
            setSyncErr(e.message || 'Could not sync archive deletion.');
          }
        }
      },
    });
  }, [bump, syncSlot]);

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
          try {
            // Safer two-phase move across two SQLite files:
            // 1) copy into archive and sync archive, 2) delete from active and sync active.
            // If step 2 fails, duplicates may remain (harmless) rather than data loss.
            const copied = copyOlderThan(currentDbRef.current, archDb, cutoffTs);
            if (copied === 0) {
              if (onDone) onDone(0);
              return;
            }
            bump();
            await syncSlot('archive');

            deleteOlderThan(currentDbRef.current, cutoffTs);
            bump();
            await syncSlot('current');
            await refreshStorageInfo();
            if (onDone) onDone(copied);
          } catch (e) {
            if (e instanceof NeedAuth) {
              setSyncState('need-auth');
              setSyncErr('Session expired. Sign in with Google to continue archiving.');
            } else {
              setSyncState('error');
              setSyncErr(e.message || 'Could not archive applications. No data was deleted.');
            }
          }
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

  const totalActive = useMemo(() => countAll(currentDbRef.current), [revision, signedIn]);
  const totalArchived = useMemo(
    () => (archiveDbRef.current ? countAll(archiveDbRef.current) : null),
    [revision, signedIn]
  );
  const totalResumes = useMemo(() => countResumes(currentDbRef.current), [revision, signedIn]);
  const activeCompanies = useMemo(() => listCompanies(currentDbRef.current), [revision, signedIn]);
  const resumes = useMemo(
    () => (currentDbRef.current ? listResumes(currentDbRef.current, { includeText: false }) : []),
    [revision, signedIn]
  );

  const userKey = LS.get('at-user-sub') || LS.get('at-user-email') || 'default-user';

  useEffect(() => {
    if (!signedIn || restoring || !driveHydrated || !userKey) return;

    if (hasCompletedOnboarding(userKey)) {
      setOnboardingOpen(false);
      return;
    }

    if (totalResumes > 0 || totalActive > 0) {
      markOnboardingComplete(userKey);
      setOnboardingOpen(false);
      return;
    }

    if (!onboardingDismissed) {
      setOnboardingOpen(true);
    }
  }, [signedIn, restoring, driveHydrated, userKey, totalResumes, totalActive, onboardingDismissed]);

  const effectiveTheme = resolveTheme(theme);

  if (restoring) {
    return (
      <div className="login-page" data-theme={effectiveTheme}>
        <div className="login-card">
          <div
            className="login-card-inner"
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 14, padding: '44px 32px' }}
          >
            <span
              className="sync-pill"
              style={{ width: 22, height: 22, padding: 0, justifyContent: 'center', border: 'none', background: 'transparent' }}
              aria-hidden="true"
            >
              <span
                className="dot ok"
                style={{ width: 14, height: 14, animationDuration: '1.3s' }}
              />
            </span>
            <h1 className="login-title" style={{ margin: 0, fontSize: 22 }}>Application Tracker</h1>
            <p className="muted" style={{ margin: 0 }}>
              {slowRestore
                ? 'Still checking Google Drive — your connection or file may be slow.'
                : 'Restoring your session from Google Drive...'}
            </p>
            {slowRestore && (
              <button
                type="button"
                className="mini"
                onClick={() => {
                  restoringRef.current = false;
                  setRestoring(false);
                }}
              >
                Go to sign in
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!signedIn) {
    return (
      <>
        <Login
          onSignIn={handleSignIn}
          theme={effectiveTheme}
          onToggleTheme={() => setTheme(effectiveTheme === 'dark' ? 'light' : 'dark')}
          loading={authBusy}
          error={authErr}
        />
        <ConsentBanner />
      </>
    );
  }

  const tabIndex = Math.max(0, TABS.findIndex(t => t.id === tab));

  return (
    <div className="app-shell">
      <header className={`topbar${menuOpen ? ' menu-open' : ''}`}>
        <div className="brand-row">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            </span>
            <h1>Application Tracker</h1>
          </div>
          <button
            type="button"
            className="menu-btn"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="topbar-menu"
            onClick={() => setMenuOpen(v => !v)}
          >
            <span aria-hidden="true">{menuOpen ? '✕' : '☰'}</span>
          </button>
        </div>

        <div className="topbar-menu" id="topbar-menu">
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
                : 'Connected'}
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
              onClick={() => { setTheme(effectiveTheme === 'dark' ? 'light' : 'dark'); setMenuOpen(false); }}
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
            resumes={resumes}
            totalActive={totalActive}
            onAdd={handleAdd}
            onUpdate={handleUpdate}
            onUpdateResume={handleUpdateResumeRecord}
            onDelete={handleRequestDeleteActive}
            onNavigateResumes={() => navigate('resumes')}
            onNavigateSettings={() => navigate('settings')}
            atsEnabled={atsEnabled}
            byokConfig={byokConfig}
            onSaveSessionByokConfig={(cfg) => {
              saveByokConfig(cfg);
              setByokConfig(cfg);
            }}
          />
        )}

        {tab === 'resumes' && (
          <Resumes
            db={currentDbRef.current}
            revision={revision}
            onAddResume={handleAddResumeRecord}
            onUpdateResume={handleUpdateResumeRecord}
            onToggleAts={handleToggleResumeAts}
            onDeleteResume={handleRequestDeleteResume}
            atsEnabled={atsEnabled}
            byokConfig={byokConfig}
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
            totalResumes={totalResumes}
            storageInfo={storageInfo}
            storageLoading={storageLoading}
            syncErr={syncErr}
            onRefreshStorage={refreshStorageInfo}
            onSyncNow={handleSyncNow}
            onSignOut={handleSignOut}
            onRequestArchive={handleRequestArchiveByDate}
            onRequestCleanup={handleRequestCleanupByDate}
            onEnsureArchiveLoaded={() => ensureArchiveLoaded({ createIfMissing: false })}
            theme={theme}
            onThemeChange={setTheme}
            atsEnabled={atsEnabled}
            onAtsEnabledChange={setAtsEnabled}
            byokConfig={byokConfig}
            onByokConfigChange={setByokConfig}
            onOpenOnboarding={() => setOnboardingOpen(true)}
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

      <OnboardingModal
        isOpen={onboardingOpen}
        userKey={userKey}
        atsEnabled={atsEnabled}
        onToggleAts={setAtsEnabled}
        theme={theme}
        onChangeTheme={setTheme}
        resumeCount={totalResumes}
        onUploadResumeClick={() => {
          setOnboardingOpen(false);
          setOnboardingDismissed(true);
          navigate('resumes');
        }}
        onClose={() => {
          setOnboardingOpen(false);
          setOnboardingDismissed(true);
        }}
      />
    </div>
  );
}
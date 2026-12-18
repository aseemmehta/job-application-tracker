import React, { useEffect, useMemo, useState } from 'react';
import { cutoffDateToTs, dayKey, formatBytes, now } from '../lib/data.js';
import { countBeforeDate, countResumes } from '../lib/db.js';
import { DRIVE_FILES, RESUME_FOLDER_NAME } from '../lib/storage.js';
import {
  BYOK_PROVIDERS,
  getProviderMeta,
  scoreResumeWithByok,
} from '../services/llmClient.js';
import { PrivacyPanel } from './Consent.jsx';

export { BYOK_PROVIDERS };

const ATS_ENABLED_STORAGE_KEY = 'job_tracker_ats_enabled';
const BYOK_META_STORAGE_KEY = 'job_tracker_byok_meta';
const BYOK_KEY_STORAGE_KEY = 'job_tracker_byok_api_key';
const BYOK_REDACT_KEY = 'job_tracker_byok_redact_enabled';
const BYOK_CONFIRM_REDACT_KEY = 'job_tracker_byok_confirm_redact';

export function readAtsEnabled() {
  try {
    return window.localStorage.getItem(ATS_ENABLED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function readByokRedactEnabled() {
  try {
    const val = window.localStorage.getItem(BYOK_REDACT_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function readByokConfirmRedact() {
  try {
    const val = window.localStorage.getItem(BYOK_CONFIRM_REDACT_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function readByokConfig() {
  let meta = { provider: '', model: '', baseUrl: '' };
  let apiKey = '';

  try {
    const rawMeta = window.localStorage.getItem(BYOK_META_STORAGE_KEY);
    if (rawMeta) {
      const parsed = JSON.parse(rawMeta);
      if (parsed && typeof parsed === 'object') {
        meta = {
          provider: parsed.provider || '',
          model: parsed.model || '',
          baseUrl: parsed.baseUrl || '',
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }

  // API keys are session-only (never stored in localStorage or synced to Drive)
  try {
    apiKey = window.sessionStorage.getItem(BYOK_KEY_STORAGE_KEY) || '';
    // Best-effort cleanup if an older build stored a key in localStorage
    window.localStorage.removeItem(BYOK_KEY_STORAGE_KEY);
  } catch {
    apiKey = '';
  }

  return {
    provider: meta.provider,
    model: meta.model,
    baseUrl: meta.baseUrl,
    apiKey,
  };
}

export function saveByokConfig({ provider, model, baseUrl, apiKey }) {
  try {
    window.localStorage.setItem(
      BYOK_META_STORAGE_KEY,
      JSON.stringify({
        provider: provider || '',
        model: model || '',
        baseUrl: baseUrl || '',
      })
    );
  } catch {
    // Ignore storage quota/privacy-mode errors
  }

  try {
    if (apiKey) {
      window.sessionStorage.setItem(BYOK_KEY_STORAGE_KEY, apiKey);
    } else {
      window.sessionStorage.removeItem(BYOK_KEY_STORAGE_KEY);
    }
    window.localStorage.removeItem(BYOK_KEY_STORAGE_KEY);
  } catch {
    // Ignore storage quota/privacy-mode errors
  }
}

export function clearByokKey() {
  try {
    window.sessionStorage.removeItem(BYOK_KEY_STORAGE_KEY);
    window.localStorage.removeItem(BYOK_KEY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function SettingsAtsBox({ value, onChange }) {
  const [enabled, setEnabled] = useState(() =>
    typeof value === 'boolean' ? value : readAtsEnabled()
  );

  useEffect(() => {
    if (typeof value === 'boolean') {
      setEnabled(value);
    }
  }, [value]);

  function handleToggle() {
    const next = !enabled;
    setEnabled(next);
    try {
      window.localStorage.setItem(ATS_ENABLED_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage quota/privacy-mode errors
    }
    onChange?.(next);
  }

  return (
    <section className="card ats-settings-box" aria-labelledby="ats-settings-heading">
      <div className="ats-settings-header">
        <div>
          <h2 id="ats-settings-heading">ATS Scoring</h2>
          <p className="ats-settings-status">
            Status: <strong>{enabled ? 'On' : 'Off'}</strong> (Off by default)
          </p>
        </div>

        <button
          type="button"
          className={enabled ? 'primary' : ''}
          role="switch"
          aria-checked={enabled}
          onClick={handleToggle}
        >
          {enabled ? 'Turn ATS Off' : 'Turn ATS On'}
        </button>
      </div>

      <blockquote className="ats-disclaimer" role="note">
        This ATS scorer is rudimentary and should not be considered an actual or
        official ATS score. Use it only for a rough, relative comparison between
        applications. For more accurate scoring, the admin proposes using LLMs.
      </blockquote>
    </section>
  );
}

export function SettingsByokBox({
  value,
  onChange,
  redactEnabled,
  onRedactEnabledChange,
  confirmRedact,
  onConfirmRedactChange,
}) {
  const [config, setConfig] = useState(() => value || readByokConfig());
  const [localRedact, setLocalRedact] = useState(() => readByokRedactEnabled());
  const [localConfirm, setLocalConfirm] = useState(() => readByokConfirmRedact());
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState('');
  const [redactionNotice, setRedactionNotice] = useState('');
  const [testErr, setTestErr] = useState('');

  const activeRedact = redactEnabled !== undefined ? redactEnabled : localRedact;
  const activeConfirm = confirmRedact !== undefined ? confirmRedact : localConfirm;

  useEffect(() => {
    if (value) {
      setConfig(value);
    }
  }, [value]);

  function updateConfig(patch) {
    setConfig(prev => {
      const next = { ...prev, ...patch };
      saveByokConfig(next);
      onChange?.(next);
      return next;
    });
    setTestMsg('');
    setRedactionNotice('');
    setTestErr('');
  }

  function handleRedactToggle(next) {
    setLocalRedact(next);
    try {
      window.localStorage.setItem(BYOK_REDACT_KEY, String(next));
    } catch {
      // Ignore storage quota/privacy-mode errors
    }
    onRedactEnabledChange?.(next);
    if (!next) {
      handleConfirmToggle(false);
    }
  }

  function handleConfirmToggle(next) {
    setLocalConfirm(next);
    try {
      window.localStorage.setItem(BYOK_CONFIRM_REDACT_KEY, String(next));
    } catch {
      // Ignore storage quota/privacy-mode errors
    }
    onConfirmRedactChange?.(next);
  }

  function handleProviderChange(e) {
    const provider = e.target.value;
    const preset = provider ? getProviderMeta(provider) : null;
    updateConfig({
      provider,
      model: preset ? preset.defaultModel : '',
      baseUrl: preset?.requiresBaseUrl ? config.baseUrl || '' : '',
    });
  }

  function handleClearKey() {
    clearByokKey();
    setConfig(prev => {
      const next = { ...prev, apiKey: '' };
      onChange?.(next);
      return next;
    });
    setTestMsg('API key cleared from this tab session.');
    setRedactionNotice('');
    setTestErr('');
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestMsg('');
    setRedactionNotice('');
    setTestErr('');
    try {
      const res = await scoreResumeWithByok({
        config,
        resumeText:
          'Software engineer (test@example.com, +1-555-010-9999, https://github.com/example) experienced with Java, React, and SQL.',
        jobDescription: 'Seeking a software engineer with React and SQL experience.',
        redact: activeRedact,
        onBeforeSend: ({ redaction }) => {
          if (redaction?.summary) {
            setRedactionNotice(`Pre-send check: ${redaction.summary}`);
          }
        },
      });
      setTestMsg(
        `Connected to ${res.providerLabel || config.provider} (${res.model || 'default model'}).`
      );
    } catch (err) {
      setTestErr(
        err?.userMessage ||
          err?.message ||
          'Connection failed. Local app features and Google Drive sync remain unaffected.'
      );
    } finally {
      setTesting(false);
    }
  }

  const activeProvider = config.provider ? getProviderMeta(config.provider) : null;

  return (
    <section className="card" aria-labelledby="byok-settings-heading">
      <div className="card-head">
        <div>
          <h2 id="byok-settings-heading">BYOK LLM Integration (Optional)</h2>
          <p className="muted">
            Use your own API key directly from the browser for single-application LLM ATS
            checks. Keys stay in this tab session (<code>sessionStorage</code>) and never
            sync to Google Drive.
          </p>
        </div>
        <div className="row-actions">
          <button
            type="button"
            disabled={
              testing ||
              !config.provider ||
              !config.apiKey.trim() ||
              (activeProvider?.requiresBaseUrl && !config.baseUrl?.trim())
            }
            onClick={handleTestConnection}
          >
            {testing ? 'Testing...' : 'Test connection'}
          </button>
          <button
            type="button"
            className="danger-ghost"
            disabled={!config.apiKey}
            onClick={handleClearKey}
          >
            Clear key
          </button>
        </div>
      </div>

      {redactionNotice && <p className="muted">{redactionNotice}</p>}
      {testMsg && <p className="ok-text">{testMsg}</p>}
      {testErr && <div className="banner banner-error">{testErr}</div>}

      <div className="setting-row">
        <div>
          <strong>Provider</strong>
          <p className="muted">Direct browser calls depend on each provider&apos;s CORS policy.</p>
        </div>
        <select
          aria-label="LLM provider"
          value={config.provider}
          onChange={handleProviderChange}
        >
          <option value="">No selection</option>
          {BYOK_PROVIDERS.map(p => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      {config.provider && (
        <>
          {activeProvider?.requiresBaseUrl && (
            <div className="setting-row">
              <div>
                <strong>Base URL</strong>
                <p className="muted">
                  OpenAI-compatible endpoint (e.g. <code>https://openrouter.ai/api/v1</code>). Must use{' '}
                  <code>https://</code> (or <code>http://localhost</code>).
                </p>
              </div>
              <input
                type="url"
                aria-label="Custom OpenAI-compatible base URL"
                placeholder="https://openrouter.ai/api/v1"
                value={config.baseUrl || ''}
                onChange={e => updateConfig({ baseUrl: e.target.value })}
              />
            </div>
          )}

          <div className="setting-row">
            <div>
              <strong>Model</strong>
              <p className="muted">
                Default: <code>{activeProvider?.defaultModel || 'enter model ID'}</code>
              </p>
            </div>
            <input
              type="text"
              aria-label="LLM model name"
              placeholder={activeProvider?.defaultModel || 'Model ID'}
              value={config.model}
              onChange={e => updateConfig({ model: e.target.value })}
            />
          </div>

          <div className="setting-row">
            <div>
              <strong>API Key (Session Only)</strong>
              <p className="muted">
                Stored in <code>sessionStorage</code> and cleared automatically when you close this tab.
                Emails, phone numbers, and links are scrubbed on a best-effort basis before sending when redaction is enabled.
              </p>
            </div>
            <div className="date-action">
              <input
                type={showKey ? 'text' : 'password'}
                aria-label="BYOK API key"
                placeholder="Paste your API key"
                autoComplete="off"
                value={config.apiKey}
                onChange={e => updateConfig({ apiKey: e.target.value })}
              />
              <button type="button" onClick={() => setShowKey(s => !s)}>
                {showKey ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div>
              <strong>Redact PII before sending</strong>
              <p className="muted">
                Scrub emails, phone numbers, and links from resume text before sending to your LLM provider.
              </p>
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={activeRedact}
                onChange={e => handleRedactToggle(e.target.checked)}
              />
              <span>{activeRedact ? 'On' : 'Off'}</span>
            </label>
          </div>

          <div className="setting-row">
            <div>
              <strong>Confirm redaction before each LLM Check</strong>
              <p className="muted">
                Show what was redacted (or if no identifiers were found) and ask to acknowledge before sending.
              </p>
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={activeConfirm}
                disabled={!activeRedact}
                onChange={e => handleConfirmToggle(e.target.checked)}
              />
              <span>{activeConfirm ? 'On' : 'Off'}</span>
            </label>
          </div>
        </>
      )}
    </section>
  );
}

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
  totalResumes: totalResumesProp,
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
  atsEnabled,
  onAtsEnabledChange,
  byokConfig,
  onByokConfigChange,
  onOpenOnboarding,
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

  const resumeCount = useMemo(
    () => (totalResumesProp != null ? totalResumesProp : countResumes(currentDb)),
    [totalResumesProp, currentDb, revision]
  );

  const resumesBytes = storageInfo?.resumesTotalBytes ?? null;
  const resumesCount = storageInfo?.resumesCount ?? resumeCount;
  const resumesFolderPath = storageInfo?.resumesFolderPath || `My Drive/${RESUME_FOLDER_NAME}`;

  const appStorageBytes =
    storageInfo != null
      ? (storageInfo.currentFileSize || 0) +
        (storageInfo.archiveFileSize || 0) +
        (storageInfo.resumesTotalBytes || 0)
      : null;

  return (
    <div className="stack-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Google Account &amp; Storage</h2>
            <p className="muted">Your applications and resumes sync automatically to your Google Drive.</p>
          </div>
          <div className="row-actions">
            {onOpenOnboarding && (
              <button type="button" onClick={onOpenOnboarding}>
                Quick setup
              </button>
            )}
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
            <div className="field-wide">
              <span className="muted">Resumes folder (<code>{resumesFolderPath}</code>)</span>
              <strong>
                {resumesBytes != null ? formatBytes(resumesBytes) : '—'} &middot; {resumesCount} resume{resumesCount === 1 ? '' : 's'}
              </strong>
            </div>
          </div>
        </div>
      </section>

      <SettingsAtsBox value={atsEnabled} onChange={onAtsEnabledChange} />

      <SettingsByokBox value={byokConfig} onChange={onByokConfigChange} />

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
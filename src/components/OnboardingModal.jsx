import React, { useEffect, useState } from 'react';

const ONBOARDING_PREFIX = 'job_tracker_onboarded_v1:';
const THEME_KEY = 'job_tracker_theme';
const ATS_KEY = 'job_tracker_ats_enabled';

export function hasCompletedOnboarding(userKey) {
  if (!userKey) return true;
  try {
    return localStorage.getItem(`${ONBOARDING_PREFIX}${userKey}`) === '1';
  } catch {
    return true;
  }
}

export function markOnboardingComplete(userKey) {
  if (!userKey) return;
  try {
    localStorage.setItem(`${ONBOARDING_PREFIX}${userKey}`, '1');
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

export default function OnboardingModal({
  isOpen,
  userKey,
  atsEnabled,
  onToggleAts,
  theme,
  onChangeTheme,
  onUploadResumeClick,
  onClose,
  resumeCount = 0,
}) {
  const [draftTheme, setDraftTheme] = useState(theme || 'system');
  const [draftAts, setDraftAts] = useState(Boolean(atsEnabled));

  useEffect(() => {
    if (!isOpen) return;
    setDraftTheme(theme || 'system');
    setDraftAts(Boolean(atsEnabled));
  }, [isOpen, theme, atsEnabled]);

  if (!isOpen) return null;

  const handleThemeSelect = (nextTheme) => {
    setDraftTheme(nextTheme);
    try {
      localStorage.setItem(THEME_KEY, nextTheme);
    } catch {}
    onChangeTheme?.(nextTheme);
  };

  const handleAtsToggle = (e) => {
    const next = e.target.checked;
    setDraftAts(next);
    try {
      localStorage.setItem(ATS_KEY, String(next));
    } catch {}
    onToggleAts?.(next);
  };

  const handleFinish = (goToResumes = false) => {
    markOnboardingComplete(userKey);
    onClose?.();
    if (goToResumes) {
      onUploadResumeClick?.();
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
      <div className="modal-card onboarding-modal">
        <h2 id="onboarding-title">Quick Setup</h2>
        <p className="muted">Configure your workspace defaults. You can change any of these later in Settings.</p>

        <section className="onboarding-step">
          <h3>1. Appearance</h3>
          <div className="segmented-group" role="group" aria-label="Theme">
            {['light', 'dark', 'system'].map((mode) => (
              <button
                key={mode}
                type="button"
                className={draftTheme === mode ? 'active' : ''}
                onClick={() => handleThemeSelect(mode)}
              >
                {mode[0].toUpperCase() + mode.slice(1)}
              </button>
            ))}
          </div>
        </section>

        <section className="onboarding-step">
          <h3>2. Resume in Google Drive</h3>
          <p className="muted">
            {resumeCount > 0
              ? `${resumeCount} resume(s) already linked.`
              : 'Upload a PDF, DOCX, or TXT resume to link it to applications.'}
          </p>
          <button type="button" onClick={() => handleFinish(true)}>
            {resumeCount > 0 ? 'Manage Resumes' : 'Add / Upload Resume'}
          </button>
        </section>

        <section className="onboarding-step">
          <label className="checkbox-row">
            <input type="checkbox" checked={draftAts} onChange={handleAtsToggle} />
            <span>Enable Client-Side ATS Scoring (Experimental)</span>
          </label>
          {draftAts && (
            <p className="warning-banner" role="note">
              Experimental: Local keyword scoring is approximate and may miss context. For higher accuracy,
              configure a BYOK LLM key in Settings.
            </p>
          )}
        </section>

        <div className="modal-actions">
          <button type="button" className="primary" onClick={() => handleFinish(false)}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
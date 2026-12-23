import React, { useMemo, useRef, useState } from 'react';
import { scoreResumeAgainstJd } from '../lib/atsScorer.js';
import { formatBytes, formatDate } from '../lib/data.js';
import {
  MAX_ATS_RESUMES,
  countApplicationsUsingResume,
  getResumesForAts,
  listResumes,
} from '../lib/db.js';
import { extractResumeTextFromBytes, extractResumeTextFromFile } from '../lib/resumeParser.js';
import {
  Drive,
  MAX_RESUME_BYTES,
  RESUME_ACCEPT,
  RESUME_FOLDER_NAME,
  getDriveFileUrl,
  getDriveFolderUrl,
  inferResumeMimeType,
  sanitizeResumeFilename,
} from '../lib/storage.js';
import { LlmError, previewResumeRedaction, scoreResumeWithByok } from '../services/llmClient.js';
import { AtsScoreCard } from './AtsScoreCard.jsx';
import { readByokConfirmRedact, readByokRedactEnabled } from './Settings.jsx';

function formatTypeBadge(mimeType, filename) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') return 'PDF';
  if (
    lower.endsWith('.docx') ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'DOCX';
  }
  return 'TXT';
}

function parseByokScorePayload(rawText) {
  if (!rawText) return null;
  let content = String(rawText);
  try {
    const envelope = JSON.parse(rawText);
    if (envelope?.choices?.[0]?.message?.content) {
      content = envelope.choices[0].message.content;
    } else if (Array.isArray(envelope?.content)) {
      content = envelope.content.map(part => part?.text || '').join('');
    } else if (envelope?.candidates?.[0]?.content?.parts) {
      content = envelope.candidates[0].content.parts.map(p => p?.text || '').join('');
    }
  } catch {
    // Plain text or JSON snippet fallback.
  }

  const jsonMatch = String(content).match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const obj = JSON.parse(jsonMatch[0]);
      const numericScore = Number(obj.score);
      if (Number.isFinite(numericScore)) {
        return {
          score: Math.max(0, Math.min(100, Math.round(numericScore))),
          missingKeywords: Array.isArray(obj.missingKeywords)
            ? obj.missingKeywords.map(String).slice(0, 12)
            : [],
          summary: typeof obj.summary === 'string' ? obj.summary.trim() : '',
        };
      }
    } catch {
      // Fall through to regex extraction.
    }
  }

  const scoreMatch = String(content).match(/(?:score|match)[:\s]*([0-9]{1,3})/i);
  if (scoreMatch) {
    const n = Number(scoreMatch[1]);
    if (Number.isFinite(n)) {
      return {
        score: Math.max(0, Math.min(100, Math.round(n))),
        missingKeywords: [],
        summary: String(content).trim().slice(0, 280),
      };
    }
  }

  return null;
}

export function Resumes({
  db,
  revision,
  onAddResume,
  onUpdateResume,
  onToggleAts,
  onDeleteResume,
  atsEnabled = false,
  byokConfig = null,
  onNavigateSettings = null,
}) {
  const fileInputRef = useRef(null);
  const llmAbortRef = useRef(null);

  const [selectedFile, setSelectedFile] = useState(null);
  const [customName, setCustomName] = useState('');
  const [label, setLabel] = useState('');
  const [markAtsActive, setMarkAtsActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadStatus, setUploadStatus] = useState('');

  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editFilename, setEditFilename] = useState('');
  const [editLabel, setEditLabel] = useState('');
  const [editError, setEditError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [actionError, setActionError] = useState('');

  const [atsRoleTitle, setAtsRoleTitle] = useState('');
  const [atsJdText, setAtsJdText] = useState('');
  const [atsResults, setAtsResults] = useState(null);
  const [byokResults, setByokResults] = useState(null);
  const [atsRunning, setAtsRunning] = useState(false);
  const [byokRunning, setByokRunning] = useState(false);
  const [atsError, setAtsError] = useState('');
  const [byokError, setByokError] = useState(null);
  const [redactionConfirmState, setRedactionConfirmState] = useState(null);

  const resumes = useMemo(() => listResumes(db, { includeText: false }), [db, revision]);

  const activeAtsResumes = useMemo(
    () => (atsEnabled ? resumes.filter(r => r.atsActive) : []),
    [atsEnabled, resumes]
  );

  const activeAtsCount = activeAtsResumes.length;
  const hasByokKey = Boolean(byokConfig && typeof byokConfig.apiKey === 'string' && byokConfig.apiKey.trim());

  const filteredResumes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return resumes;
    return resumes.filter(
      r =>
        r.filename.toLowerCase().includes(q) ||
        r.label.toLowerCase().includes(q) ||
        r.drivePath.toLowerCase().includes(q)
    );
  }, [resumes, search]);

  const folderUrl = useMemo(() => {
    const found = resumes.find(r => r.driveFolderId);
    return found ? getDriveFolderUrl(found.driveFolderId) : '';
  }, [resumes]);

  function handleFilePicked(e) {
    const file = e.target.files?.[0] || null;
    setUploadError('');
    setUploadStatus('');
    setSelectedFile(file);
    if (file) {
      setCustomName(sanitizeResumeFilename(file.name));
    } else {
      setCustomName('');
    }
  }

  function resetUploadForm() {
    setSelectedFile(null);
    setCustomName('');
    setLabel('');
    setMarkAtsActive(false);
    setUploadError('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  async function ensureExtractedTextForResume(resumeMeta, localFileFallback = null) {
    if (!atsEnabled || !resumeMeta) return '';
    if (resumeMeta.extractedText && resumeMeta.extractedText.trim()) {
      return resumeMeta.extractedText;
    }

    let parsed = null;
    if (localFileFallback) {
      parsed = await extractResumeTextFromFile(localFileFallback, resumeMeta.filename);
    } else if (resumeMeta.driveFileId) {
      const bytes = await Drive.downloadResumeBytes(resumeMeta.driveFileId);
      parsed = await extractResumeTextFromBytes(bytes, resumeMeta.filename, resumeMeta.mimeType);
    }

    const extracted = parsed?.text || '';
    if (extracted) {
      onUpdateResume(resumeMeta.id, { extractedText: extracted });
    }
    if (parsed?.warning) {
      setActionMsg(parsed.warning);
    }
    return extracted;
  }

  async function handleUpload(e) {
    e.preventDefault();
    setUploadError('');
    setUploadStatus('');

    if (!selectedFile) {
      setUploadError('Choose a PDF, DOCX, or TXT resume file to store in Google Drive.');
      return;
    }

    const finalName = sanitizeResumeFilename(customName || selectedFile.name);
    if (!inferResumeMimeType(finalName, selectedFile.type)) {
      setUploadError('Only PDF, DOCX, and TXT files are supported.');
      return;
    }
    if (selectedFile.size === 0) {
      setUploadError('The selected file is empty.');
      return;
    }
    if (selectedFile.size > MAX_RESUME_BYTES) {
      setUploadError(`File exceeds the ${formatBytes(MAX_RESUME_BYTES)} upload limit.`);
      return;
    }
    const effectiveAtsActive = atsEnabled && markAtsActive;
    if (effectiveAtsActive && activeAtsCount >= MAX_ATS_RESUMES) {
      setUploadError(
        `You already have ${MAX_ATS_RESUMES} active ATS resumes. Uncheck "Include in ATS scoring" or turn off one active resume first.`
      );
      return;
    }

    setUploading(true);
    try {
      let extractedText = '';
      let parseWarning = '';
      if (effectiveAtsActive) {
        const parsed = await extractResumeTextFromFile(selectedFile, finalName);
        extractedText = parsed.text || '';
        parseWarning = parsed.warning || '';
      }

      const uploaded = await Drive.uploadResume(selectedFile, { customFilename: finalName });
      onAddResume({
        driveFileId: uploaded.driveFileId,
        driveFolderId: uploaded.driveFolderId,
        drivePath: uploaded.drivePath,
        filename: uploaded.filename,
        label: label.trim(),
        mimeType: uploaded.mimeType,
        sizeBytes: uploaded.sizeBytes,
        uploadedAt: uploaded.uploadedAt,
        atsActive: effectiveAtsActive,
        extractedText,
      });

      const msg = parseWarning
        ? `Saved "${uploaded.filename}" to ${uploaded.drivePath} (${parseWarning})`
        : `Saved "${uploaded.filename}" to ${uploaded.drivePath}.`;
      setUploadStatus(msg);
      resetUploadForm();
    } catch (err) {
      setUploadError(err.message || 'Could not upload resume to Google Drive.');
    } finally {
      setUploading(false);
    }
  }

  function beginEdit(resume) {
    setActionError('');
    setActionMsg('');
    setEditError('');
    setEditingId(resume.id);
    setEditFilename(resume.filename);
    setEditLabel(resume.label || '');
  }

  async function commitEdit(e, resume) {
    e.preventDefault();
    setEditError('');
    setActionError('');
    setActionMsg('');

    const nextName = sanitizeResumeFilename(editFilename);
    if (!nextName) {
      setEditError('Enter a valid resume filename.');
      return;
    }

    setBusyId(resume.id);
    try {
      let nextDrivePath = resume.drivePath;
      let resolvedName = nextName;
      if (nextName !== resume.filename && resume.driveFileId) {
        const renamed = await Drive.renameResumeFile(resume.driveFileId, nextName);
        resolvedName = renamed.filename;
        nextDrivePath = renamed.drivePath;
      }
      onUpdateResume(resume.id, {
        filename: resolvedName,
        drivePath: nextDrivePath,
        label: editLabel.trim(),
      });
      setEditingId(null);
      setActionMsg(`Updated "${resolvedName}".`);
    } catch (err) {
      setEditError(err.message || 'Could not update resume.');
    } finally {
      setBusyId('');
    }
  }

  async function handleToggleAtsClick(resume) {
    if (!atsEnabled) return;
    setActionError('');
    setActionMsg('');
    const nextState = !resume.atsActive;
    if (nextState && activeAtsCount >= MAX_ATS_RESUMES) {
      setActionError(
        `Up to ${MAX_ATS_RESUMES} resumes can be active for ATS scoring at once. Turn off one active resume first.`
      );
      return;
    }

    setBusyId(resume.id);
    try {
      let extractedText = '';
      let warning = '';
      if (nextState && resume.driveFileId) {
        const bytes = await Drive.downloadResumeBytes(resume.driveFileId);
        const parsed = await extractResumeTextFromBytes(bytes, resume.filename, resume.mimeType);
        extractedText = parsed.text || '';
        warning = parsed.warning || '';
      }
      onToggleAts(resume.id, nextState, nextState ? extractedText : '');
      if (nextState && warning) {
        setActionMsg(`Enabled ATS scoring for "${resume.filename}" (${warning})`);
      }
    } catch (err) {
      setActionError(err.message || 'Could not update ATS selection.');
    } finally {
      setBusyId('');
    }
  }

  async function handleVerifyPath(resume) {
    setActionError('');
    setActionMsg('');
    if (!resume.driveFileId) {
      setActionError('No Google Drive file ID recorded for this resume.');
      return;
    }
    setBusyId(resume.id);
    try {
      const check = await Drive.verifyResumeFile(resume.driveFileId);
      if (!check.exists) {
        setActionError(`"${resume.filename}" was not found in Google Drive (it may be trashed or removed).`);
        return;
      }
      if (check.drivePath && check.drivePath !== resume.drivePath) {
        onUpdateResume(resume.id, {
          filename: check.filename || resume.filename,
          drivePath: check.drivePath,
        });
      }
      setActionMsg(`Verified on Google Drive: ${check.drivePath || resume.drivePath}`);
    } catch (err) {
      setActionError(err.message || 'Could not check Google Drive file.');
    } finally {
      setBusyId('');
    }
  }

  async function scoreActiveResumesLocally(cleanJd) {
    const activeRecords = getResumesForAts(db);
    if (activeRecords.length === 0) {
      setAtsError(`Mark at least 1 resume as "ATS Active" (up to ${MAX_ATS_RESUMES}) to run lightweight ATS scoring.`);
      return [];
    }
    const scored = [];
    for (const rec of activeRecords.slice(0, MAX_ATS_RESUMES)) {
      const text = await ensureExtractedTextForResume(rec);
      const evaluation = scoreResumeAgainstJd({
        resumeText: text,
        jobTitle: atsRoleTitle.trim(),
        jobDescription: cleanJd,
      });
      scored.push({ resume: rec, evaluation, text });
    }
    scored.sort((a, b) => b.evaluation.score - a.evaluation.score);
    setAtsResults(scored);
    return scored;
  }

  async function handleRunAtsCheck(e) {
    e.preventDefault();
    if (!atsEnabled) return;
    setAtsError('');
    setAtsResults(null);

    const cleanJd = atsJdText.trim();
    if (!cleanJd) {
      setAtsError('Paste a job description to score your active ATS resumes.');
      return;
    }

    setAtsRunning(true);
    try {
      await scoreActiveResumesLocally(cleanJd);
    } catch (err) {
      setAtsError(err.message || 'Could not parse or score active resumes.');
    } finally {
      setAtsRunning(false);
    }
  }

  async function handleScoreWithByok(overrideConfig = null, skipConfirm = false) {
    if (!atsEnabled) return;
    setByokError(null);
    setAtsError('');

    const activeConfig = overrideConfig || byokConfig;
    const hasKey = Boolean(activeConfig?.apiKey && activeConfig.apiKey.trim());
    const redact = readByokRedactEnabled();
    const shouldConfirm = readByokConfirmRedact();

    const cleanJd = atsJdText.trim();
    if (!cleanJd) {
      setByokError({
        code: 'MISSING_JD',
        message: 'Paste a job description before running BYOK LLM scoring.',
        retryable: false,
      });
      return;
    }

    if (!hasKey) {
      setByokError({
        code: 'MISSING_KEY',
        message: 'Add a BYOK API key in Settings to use LLM scoring. Local keyword scoring remains available.',
        retryable: false,
      });
      return;
    }

    if (llmAbortRef.current) {
      llmAbortRef.current.abort();
    }
    const controller = new AbortController();
    llmAbortRef.current = controller;

    setByokRunning(true);
    try {
      const localScored = await scoreActiveResumesLocally(cleanJd);
      if (localScored.length === 0) return;

      // Honour the same privacy controls as the Applied tab: honour the redaction
      // setting and require the pre-send acknowledgement when enabled in Settings.
      const redactionPreview = previewResumeRedaction(
        localScored.map(item => item.text || '').filter(Boolean).join('\n\n'),
        redact
      );
      const targetLabel = `Resumes: ${localScored.length} active resume${localScored.length === 1 ? '' : 's'}`;

      if (!skipConfirm && redact && shouldConfirm) {
        setRedactionConfirmState({
          targetLabel,
          redactionSummary: redactionPreview.summary,
          onConfirm: () => handleScoreWithByok(activeConfig, true),
        });
        return;
      }

      const llmScored = [];
      for (const { resume, evaluation, text } of localScored.slice(0, MAX_ATS_RESUMES)) {
        const res = await scoreResumeWithByok({
          config: activeConfig,
          resumeText: text,
          jobDescription: cleanJd,
          jobTitle: atsRoleTitle.trim(),
          redact,
          signal: controller.signal,
        });
        const parsed = parseByokScorePayload(res?.rawText);
        llmScored.push({
          resumeId: resume.id,
          resumeName: resume.filename,
          resumeLabel: resume.label,
          provider: res?.provider || activeConfig.provider,
          score: parsed ? parsed.score : evaluation.score,
          summary: parsed?.summary || 'Scored via BYOK LLM.',
          missingKeywords: parsed?.missingKeywords?.length ? parsed.missingKeywords : evaluation.missingKeywords,
        });
      }
      llmScored.sort((a, b) => b.score - a.score);
      setByokResults(llmScored);
    } catch (err) {
      const isLlmErr = err instanceof LlmError;
      const code = isLlmErr ? err.code : 'PROVIDER_ERROR';
      const message =
        (isLlmErr && err.userMessage) ||
        err?.message ||
        'BYOK LLM scoring failed. Local keyword ATS results are kept below.';

      setByokError({
        code,
        message,
        retryable: isLlmErr ? Boolean(err.retryable) : true,
      });
    } finally {
      if (llmAbortRef.current === controller) {
        llmAbortRef.current = null;
      }
      setByokRunning(false);
    }
  }

  const colSpanCount = atsEnabled ? 5 : 4;

  return (
    <div className="stack-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Upload resume to Google Drive</h2>
            <p className="muted">
              Store unlimited resumes in your Google Drive (<code>My Drive/{RESUME_FOLDER_NAME}</code>) and link them to applications.
            </p>
          </div>
          {folderUrl && (
            <a href={folderUrl} target="_blank" rel="noopener noreferrer" className="mini">
              Open Drive folder ↗
            </a>
          )}
        </div>

        <form className="app-form" onSubmit={handleUpload}>
          <label className="field field-wide">
            Resume file (PDF, DOCX, or TXT &middot; up to {formatBytes(MAX_RESUME_BYTES)})
            <input
              ref={fileInputRef}
              type="file"
              accept={RESUME_ACCEPT}
              onChange={handleFilePicked}
              disabled={uploading}
            />
          </label>

          <label className="field">
            File name in Drive
            <input
              type="text"
              placeholder="e.g. Aseem_Mehta_Backend_2026.pdf"
              value={customName}
              onChange={e => setCustomName(e.target.value)}
              disabled={uploading}
            />
          </label>

          <label className="field">
            Version label <span className="opt">(optional)</span>
            <input
              type="text"
              placeholder="e.g. Distributed Systems / Full-Stack"
              value={label}
              onChange={e => setLabel(e.target.value)}
              disabled={uploading}
            />
          </label>

          {atsEnabled && (
            <div className="field-wide">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={markAtsActive}
                  disabled={uploading || (!markAtsActive && activeAtsCount >= MAX_ATS_RESUMES)}
                  onChange={e => setMarkAtsActive(e.target.checked)}
                />
                <span>
                  Include in ATS scoring ({activeAtsCount}/{MAX_ATS_RESUMES} active slots used)
                </span>
              </label>
              {!markAtsActive && activeAtsCount >= MAX_ATS_RESUMES && (
                <small className="cell-sub">
                  Maximum {MAX_ATS_RESUMES} resumes can be active for ATS scoring. You can still upload unlimited resumes for tracking.
                </small>
              )}
            </div>
          )}

          {uploadError && <p className="error-text field-wide">{uploadError}</p>}
          {uploadStatus && <p className="ok-text field-wide">{uploadStatus}</p>}

          <div className="form-actions field-wide">
            <button type="submit" className="primary" disabled={uploading || !selectedFile}>
              {uploading ? 'Uploading & parsing...' : 'Save to Google Drive'}
            </button>
            {(selectedFile || customName || label || (atsEnabled && markAtsActive)) && (
              <button type="button" onClick={resetUploadForm} disabled={uploading}>
                Clear
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>
              Saved resumes
              <span className="count">
                {filteredResumes.length === resumes.length
                  ? `${resumes.length} total`
                  : `${filteredResumes.length} of ${resumes.length}`}
              </span>
            </h2>
            {atsEnabled && (
              <p className="muted">
                ATS scoring slots: <strong>{activeAtsCount} / {MAX_ATS_RESUMES}</strong> active (scored locally in your browser). Keys stay in browser; never synced to Drive.
              </p>
            )}
          </div>

          <div className="toolbar">
            <input
              type="search"
              className="search-input"
              aria-label="Search saved resumes"
              placeholder="Search filename, label, or Drive path..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>

        {actionError && <p className="error-text">{actionError}</p>}
        {actionMsg && <p className="ok-text">{actionMsg}</p>}

        {resumes.length === 0 ? (
          <div className="empty-state">
            No resumes saved yet. Upload a PDF, DOCX, or TXT file above to store it in your Google Drive and link it to job applications.
          </div>
        ) : filteredResumes.length === 0 ? (
          <div className="empty-state">No resumes match &ldquo;{search.trim()}&rdquo;.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Resume &amp; Drive Path</th>
                  <th>Version / Type</th>
                  {atsEnabled && <th>ATS Slot</th>}
                  <th className="num">Uploaded</th>
                  <th className="num">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredResumes.map(resume => {
                  const isEditing = editingId === resume.id;
                  const isBusy = busyId === resume.id;
                  const linkedApps = countApplicationsUsingResume(db, resume.id);
                  const fileUrl = getDriveFileUrl(resume.driveFileId);
                  const displayPath = resume.drivePath || `My Drive/${RESUME_FOLDER_NAME}/${resume.filename}`;

                  return (
                    <React.Fragment key={resume.id}>
                      <tr>
                        <td>
                          {fileUrl ? (
                            <a href={fileUrl} target="_blank" rel="noopener noreferrer" className="job-link">
                              {resume.filename}
                            </a>
                          ) : (
                            <span className="job-title">{resume.filename}</span>
                          )}
                          <small className="cell-sub">
                            Path: <code>{displayPath}</code>
                          </small>
                          <small className="cell-sub">
                            {linkedApps > 0
                              ? `Linked to ${linkedApps} application${linkedApps === 1 ? '' : 's'}`
                              : 'Not linked to an application yet'}
                          </small>
                        </td>
                        <td>
                          <span className="badge">{formatTypeBadge(resume.mimeType, resume.filename)}</span>
                          {resume.sizeBytes > 0 && (
                            <small className="cell-sub">{formatBytes(resume.sizeBytes)}</small>
                          )}
                          {resume.label && <small className="cell-sub">{resume.label}</small>}
                        </td>
                        {atsEnabled && (
                          <td>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={resume.atsActive}
                              className={resume.atsActive ? 'badge badge-accent' : 'badge'}
                              disabled={isBusy || (!resume.atsActive && activeAtsCount >= MAX_ATS_RESUMES)}
                              onClick={() => handleToggleAtsClick(resume)}
                            >
                              {isBusy ? 'Updating...' : resume.atsActive ? 'ATS Active' : 'ATS Off'}
                            </button>
                            <small className="cell-sub">
                              {resume.atsActive
                                ? resume.hasExtractedText
                                  ? `Text ready (${resume.extractedTextLength.toLocaleString()} chars)`
                                  : 'Will extract on score'
                                : 'Stored in Drive only'}
                            </small>
                          </td>
                        )}
                        <td className="num nowrap">{formatDate(resume.uploadedAt)}</td>
                        <td className="num">
                          <div className="row-actions end">
                            {fileUrl && (
                              <a href={fileUrl} target="_blank" rel="noopener noreferrer" className="mini">
                                View
                              </a>
                            )}
                            <button
                              type="button"
                              className="mini"
                              disabled={isBusy}
                              onClick={() => handleVerifyPath(resume)}
                            >
                              Check path
                            </button>
                            <button
                              type="button"
                              className="mini"
                              disabled={isBusy}
                              onClick={() => beginEdit(resume)}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              className="mini danger-ghost"
                              disabled={isBusy}
                              onClick={() => onDeleteResume(resume)}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isEditing && (
                        <tr className="sub-row">
                          <td colSpan={colSpanCount}>
                            <form className="app-form inline-edit" onSubmit={e => commitEdit(e, resume)}>
                              <label className="field">
                                File name
                                <input
                                  type="text"
                                  value={editFilename}
                                  onChange={e => setEditFilename(e.target.value)}
                                  required
                                />
                              </label>
                              <label className="field">
                                Version label
                                <input
                                  type="text"
                                  value={editLabel}
                                  onChange={e => setEditLabel(e.target.value)}
                                />
                              </label>
                              {editError && <p className="error-text field-wide">{editError}</p>}
                              <div className="form-actions field-wide">
                                <button type="submit" className="primary" disabled={isBusy}>
                                  {isBusy ? 'Saving...' : 'Save'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setEditingId(null);
                                    setEditError('');
                                  }}
                                >
                                  Cancel
                                </button>
                              </div>
                            </form>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {atsEnabled && (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>Score resumes against a job description</h2>
              <p className="muted">
                Compares up to {MAX_ATS_RESUMES} ATS-active resumes locally against a pasted job description, with optional BYOK LLM scoring. Keys stay in browser; never synced to Drive.
              </p>
            </div>
            <span className="badge">{activeAtsCount} / {MAX_ATS_RESUMES} active</span>
          </div>

          <form className="app-form" onSubmit={handleRunAtsCheck}>
            <label className="field field-wide">
              Target role title <span className="opt">(optional)</span>
              <input
                type="text"
                placeholder="e.g. Senior Backend Engineer"
                value={atsRoleTitle}
                onChange={e => setAtsRoleTitle(e.target.value)}
                disabled={atsRunning || byokRunning}
              />
            </label>

            <label className="field field-wide">
              Job description
              <textarea
                rows={5}
                placeholder="Paste the job description here to check match across your active resumes..."
                value={atsJdText}
                onChange={e => setAtsJdText(e.target.value)}
                disabled={atsRunning || byokRunning}
              />
            </label>

            {atsError && <p className="error-text field-wide">{atsError}</p>}

            {byokError && (
              <div className="banner banner-error field-wide" role="note">
                <span>{byokError.message}</span>
                <div className="row-actions">
                  {(byokError.code === 'MISSING_KEY' ||
                    byokError.code === 'INVALID_KEY' ||
                    byokError.code === 'QUOTA_EXHAUSTED') &&
                    onNavigateSettings && (
                      <button type="button" className="mini" onClick={onNavigateSettings}>
                        Open Settings
                      </button>
                    )}
                  {byokError.retryable && (
                    <button type="button" className="mini" onClick={handleScoreWithByok}>
                      Retry LLM
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="form-actions field-wide">
              <button
                type="submit"
                className="primary"
                disabled={atsRunning || byokRunning || activeAtsCount === 0}
              >
                {atsRunning ? 'Scoring active resumes...' : `Score active resumes (${activeAtsCount})`}
              </button>
              {hasByokKey && (
                <button
                  type="button"
                  disabled={atsRunning || byokRunning || activeAtsCount === 0}
                  onClick={handleScoreWithByok}
                >
                  {byokRunning ? 'Scoring with BYOK LLM...' : 'Score with BYOK LLM'}
                </button>
              )}
              {(atsRoleTitle || atsJdText || atsResults || byokResults || byokError) && (
                <button
                  type="button"
                  disabled={atsRunning || byokRunning}
                  onClick={() => {
                    setAtsRoleTitle('');
                    setAtsJdText('');
                    setAtsResults(null);
                    setByokResults(null);
                    setAtsError('');
                    setByokError(null);
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </form>

          {byokResults && byokResults.length > 0 && (
            <div className="llm-results" style={{ marginTop: 16 }}>
              <strong>BYOK LLM Match Scores</strong>
              {byokResults.map(item => (
                <div key={item.resumeId} className="llm-score-row">
                  <span className="badge badge-accent">{item.score}</span>
                  <span>
                    <strong>{item.resumeName}</strong> ({item.provider}) — {item.summary}
                    {item.missingKeywords?.length > 0 && (
                      <> · Missing: {item.missingKeywords.slice(0, 6).join(', ')}</>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}

          {atsResults && atsResults.length > 0 && (
            <div className="ats-results" style={{ marginTop: 16 }}>
              {atsResults.map(({ resume, evaluation }, idx) => (
                <AtsScoreCard
                  key={resume.id}
                  resumeName={resume.filename}
                  resumeLabel={resume.label}
                  evaluation={evaluation}
                  isBestMatch={idx === 0}
                  defaultExpanded={idx === 0 && (!byokResults || byokResults.length === 0)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {redactionConfirmState && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="resume-redact-ack-title">
          <div className="modal-card">
            <h2 id="resume-redact-ack-title">Pre-Send Privacy Check</h2>
            <p className="muted" style={{ marginTop: 8 }}>
              Target: <strong>{redactionConfirmState.targetLabel}</strong>
            </p>
            <p style={{ marginTop: 10 }}>{redactionConfirmState.redactionSummary}</p>
            <div className="modal-actions">
              <button type="button" onClick={() => setRedactionConfirmState(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={async () => {
                  const run = redactionConfirmState.onConfirm;
                  setRedactionConfirmState(null);
                  await run();
                }}
              >
                Acknowledge &amp; Run LLM Check
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
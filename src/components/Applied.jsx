import React, { useMemo, useRef, useState } from 'react';
import { scoreResumeAgainstJd } from '../lib/atsScorer.js';
import {
  PAGE_SIZE,
  STATUSES,
  dateInputToTs,
  dayKey,
  formatDate,
  normalizeCompany,
  normalizeUrl,
  now,
} from '../lib/data.js';
import { MAX_ATS_RESUMES, getResumesForAts, queryApplicationsPage } from '../lib/db.js';
import { extractResumeTextFromBytes } from '../lib/resumeParser.js';
import { Drive, RESUME_FOLDER_NAME, getDriveFileUrl } from '../lib/storage.js';
import {
  LlmError,
  previewResumeRedaction,
  scoreResumeWithByok,
} from '../services/llmClient.js';
import { AtsScoreCard } from './AtsScoreCard.jsx';
import { ByokKeyModal } from './ByokKeyModal.jsx';
import { readByokConfirmRedact, readByokRedactEnabled } from './Settings.jsx';

const EMPTY_FORM = () => ({
  company: '',
  title: '',
  url: '',
  location: '',
  appliedDate: dayKey(now()),
  status: 'Applied',
  resumeId: '',
  description: '',
});

function resolveResumeSelection(resumeId, resumes) {
  if (!resumeId) {
    return { resumeId: '', resumeFilename: '', resumeDrivePath: '' };
  }
  const found = (resumes || []).find(r => r.id === resumeId);
  if (!found) {
    return { resumeId: '', resumeFilename: '', resumeDrivePath: '' };
  }
  return {
    resumeId: found.id,
    resumeFilename: found.filename,
    resumeDrivePath: found.drivePath || `My Drive/${RESUME_FOLDER_NAME}/${found.filename}`,
  };
}

function scorePillClass(score) {
  if (score >= 75) return 'ats-score-pill is-good';
  if (score >= 50) return 'ats-score-pill is-fair';
  return 'ats-score-pill is-low';
}

function scoreLabelFromValue(score) {
  if (score >= 75) return 'Strong match';
  if (score >= 50) return 'Moderate match';
  return 'Weak match';
}

function toAtsEvaluationFromLlm(item) {
  if (!item) return null;
  const overall = Number.isFinite(Number(item.score)) ? Math.round(Number(item.score)) : 0;
  const pick = v =>
    v !== null && v !== undefined && Number.isFinite(Number(v)) ? Math.round(Number(v)) : overall;
  const note = (item.experienceNote || '').trim();
  const summary = (item.summary || '').trim();
  return {
    score: overall,
    label: scoreLabelFromValue(overall),
    breakdown: {
      keywords: pick(item.skillsScore),
      requirements: pick(item.requirementScore),
      title: pick(item.titleScore),
      experience: pick(item.experienceScore),
      readability: pick(item.readabilityScore),
    },
    experienceNote: note || summary,
    summary: summary && summary !== note ? summary : '',
    matchedKeywords: Array.isArray(item.matchedKeywords) ? item.matchedKeywords : [],
    missingKeywords: Array.isArray(item.missingKeywords) ? item.missingKeywords : [],
    weakRequirements: Array.isArray(item.weakRequirements) ? item.weakRequirements : [],
  };
}

function buildLlmEntry(res, activeConfig, targetResume, localEval) {
  const score = res?.score ?? localEval?.score ?? 0;
  const pickSub = (llmVal, localVal) => (llmVal !== null && llmVal !== undefined ? llmVal : localVal);
  const localBreakdown = localEval?.breakdown || {};

  return {
    resumeId: targetResume.id,
    resumeName: targetResume.filename,
    resumeLabel: targetResume.label || '',
    provider: res?.providerLabel || activeConfig.provider,
    model: res?.model || '',
    score,
    skillsScore: pickSub(res?.skillsScore, localBreakdown.keywords ?? score),
    requirementScore: pickSub(res?.requirementScore, localBreakdown.requirements ?? score),
    titleScore: pickSub(res?.titleScore, localBreakdown.title ?? score),
    experienceScore: pickSub(res?.experienceScore, localBreakdown.experience ?? score),
    readabilityScore: pickSub(res?.readabilityScore, localBreakdown.readability ?? score),
    experienceNote: res?.experienceNote || localEval?.experienceNote || '',
    matchedKeywords:
      Array.isArray(res?.matchedKeywords) && res.matchedKeywords.length
        ? res.matchedKeywords
        : localEval?.matchedKeywords || [],
    missingKeywords:
      Array.isArray(res?.missingKeywords) && res.missingKeywords.length
        ? res.missingKeywords
        : localEval?.missingKeywords || [],
    weakRequirements:
      Array.isArray(res?.weakRequirements) && res.weakRequirements.length
        ? res.weakRequirements
        : localEval?.weakRequirements || [],
    summary: res?.summary || 'Scored via BYOK LLM.',
    scoredAt: now(),
  };
}

export function Applied({
  db,
  revision,
  companies,
  resumes = [],
  totalActive,
  onAdd,
  onUpdate,
  onUpdateResume,
  onDelete,
  onNavigateResumes,
  onNavigateSettings,
  atsEnabled = false,
  byokConfig = null,
  onSaveSessionByokConfig = null,
}) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [formOpen, setFormOpen] = useState(() => totalActive === 0);
  const [formError, setFormError] = useState('');

  const [draftChecking, setDraftChecking] = useState(false);
  const [draftLlmChecking, setDraftLlmChecking] = useState(false);
  const [draftAtsResult, setDraftAtsResult] = useState(null);
  const [draftLlmResult, setDraftLlmResult] = useState(null);
  const [draftError, setDraftError] = useState(null);
  const [draftRedactionNotice, setDraftRedactionNotice] = useState('');

  const [query, setQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  const [expandedId, setExpandedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [editError, setEditError] = useState('');

  const [checkingAppId, setCheckingAppId] = useState('');
  const [llmScoringAppId, setLlmScoringAppId] = useState('');
  const [atsErrorByApp, setAtsErrorByApp] = useState({});
  const [llmResultsByApp, setLlmResultsByApp] = useState({});
  const [redactionByApp, setRedactionByApp] = useState({});

  const [llmErrorDialog, setLlmErrorDialog] = useState(null);
  const [redactionConfirmState, setRedactionConfirmState] = useState(null);
  const [keyModalState, setKeyModalState] = useState(null);
  const llmAbortRef = useRef(null);

  const resumeById = useMemo(() => {
    const map = new Map();
    for (const r of resumes) map.set(r.id, r);
    return map;
  }, [resumes]);

  const atsActiveResumes = useMemo(
    () => (db ? getResumesForAts(db) : []),
    [db, revision]
  );

  const readyAtsResumes = useMemo(
    () => atsActiveResumes.filter(r => r.extractedText && r.extractedText.trim().length > 0),
    [atsActiveResumes]
  );

  const result = useMemo(
    () =>
      queryApplicationsPage(db, {
        search: query,
        company: companyFilter,
        status: statusFilter,
        page,
        pageSize: PAGE_SIZE,
      }),
    [db, revision, query, companyFilter, statusFilter, page]
  );

  const atsByAppId = useMemo(() => {
    const map = new Map();
    if (readyAtsResumes.length === 0) return map;
    for (const app of result.items) {
      if (!app.description || !app.description.trim()) continue;
      const scored = readyAtsResumes
        .map(res => ({
          resume: res,
          evaluation: scoreResumeAgainstJd({
            resumeText: res.extractedText,
            jobTitle: app.title,
            jobDescription: app.description,
          }),
        }))
        .sort((a, b) => b.evaluation.score - a.evaluation.score);
      map.set(app.id, scored);
    }
    return map;
  }, [result.items, readyAtsResumes]);

  const hasByokKey = Boolean(byokConfig && typeof byokConfig.apiKey === 'string' && byokConfig.apiKey.trim());

  function updateFilter(setter, value) {
    setter(value);
    setPage(1);
    setExpandedId(null);
    setEditingId(null);
  }

  function handleSubmit(e) {
    e.preventDefault();
    const company = normalizeCompany(form.company);
    if (!company) {
      setFormError('Enter the company name.');
      return;
    }
    const rawUrl = form.url.trim();
    if (rawUrl && !normalizeUrl(rawUrl)) {
      setFormError('Job link must start with http:// or https:// (or leave blank).');
      return;
    }

    const resumeMeta = resolveResumeSelection(form.resumeId, resumes);

    onAdd({
      company,
      title: form.title.trim() || `Role at ${company}`,
      url: normalizeUrl(rawUrl),
      location: form.location.trim(),
      appliedAt: dateInputToTs(form.appliedDate),
      status: form.status,
      resumeId: resumeMeta.resumeId,
      resumeFilename: resumeMeta.resumeFilename,
      resumeDrivePath: resumeMeta.resumeDrivePath,
      description: form.description.trim(),
      llmScoreJson: draftLlmResult ? JSON.stringify(draftLlmResult) : '',
    });

    setForm(EMPTY_FORM());
    setFormError('');
    setDraftAtsResult(null);
    setDraftLlmResult(null);
    setDraftError(null);
    setDraftRedactionNotice('');
    setPage(1);
  }

  function startEdit(app) {
    setEditingId(app.id);
    setExpandedId(app.id);
    setEditError('');
    const hasCurrentResume = app.resumeId && resumeById.has(app.resumeId);
    setEditDraft({
      company: app.company,
      title: app.title,
      url: app.url || '',
      location: app.location || '',
      appliedDate: dayKey(app.appliedAt),
      status: app.status,
      resumeId: hasCurrentResume ? app.resumeId : '',
      resumeFilename: hasCurrentResume ? resumeById.get(app.resumeId).filename : (app.resumeFilename || ''),
      resumeDrivePath: hasCurrentResume
        ? (resumeById.get(app.resumeId).drivePath || `My Drive/${RESUME_FOLDER_NAME}/${resumeById.get(app.resumeId).filename}`)
        : (app.resumeDrivePath || ''),
      description: app.description || '',
    });
  }

  function saveEdit(e, app) {
    e.preventDefault();
    const company = normalizeCompany(editDraft.company);
    if (!company) {
      setEditError('Company name cannot be empty.');
      return;
    }
    const rawUrl = editDraft.url.trim();
    if (rawUrl && !normalizeUrl(rawUrl)) {
      setEditError('Job link must start with http:// or https:// (or leave blank).');
      return;
    }

    let resumePatch = {};
    if (editDraft.resumeId) {
      resumePatch = resolveResumeSelection(editDraft.resumeId, resumes);
    } else if (editDraft.resumeFilename) {
      resumePatch = {
        resumeId: '',
        resumeFilename: editDraft.resumeFilename,
        resumeDrivePath: editDraft.resumeDrivePath || '',
      };
    } else {
      resumePatch = { resumeId: '', resumeFilename: '', resumeDrivePath: '' };
    }

    onUpdate(
      app.id,
      {
        company,
        title: editDraft.title.trim() || `Role at ${company}`,
        url: normalizeUrl(rawUrl),
        location: editDraft.location.trim(),
        appliedAt: dateInputToTs(editDraft.appliedDate),
        status: editDraft.status,
        ...resumePatch,
        description: editDraft.description.trim(),
      },
      { trackSave: true }
    );
    setEditingId(null);
    setEditDraft(null);
    setEditError('');
  }

  function toggleRow(id) {
    if (expandedId === id) {
      setExpandedId(null);
      if (editingId === id) {
        setEditingId(null);
        setEditDraft(null);
      }
    } else {
      setExpandedId(id);
    }
  }

  async function resolveResumeText(resumeMeta, setBusy) {
    if (!resumeMeta) return '';
    if (resumeMeta.extractedText && resumeMeta.extractedText.trim()) {
      return resumeMeta.extractedText;
    }
    if (!resumeMeta.driveFileId) return '';
    setBusy(true);
    try {
      const bytes = await Drive.downloadResumeBytes(resumeMeta.driveFileId);
      const parsed = await extractResumeTextFromBytes(bytes, resumeMeta.filename, resumeMeta.mimeType);
      const extracted = parsed?.text || '';
      if (extracted && onUpdateResume) {
        onUpdateResume(resumeMeta.id, { extractedText: extracted });
      }
      return extracted;
    } finally {
      setBusy(false);
    }
  }

  function pickDraftResumeCandidate() {
    if (form.resumeId && resumeById.has(form.resumeId)) {
      return resumeById.get(form.resumeId);
    }
    return atsActiveResumes[0] || resumes[0] || null;
  }

  async function handleDraftAtsCheck() {
    if (!atsEnabled) return;
    setDraftError(null);
    setDraftAtsResult(null);

    const jd = form.description.trim();
    if (!jd) {
      setDraftError({
        code: 'MISSING_JD',
        message: 'Paste a job description in the draft first to run ATS Check.',
        retryable: false,
      });
      return;
    }

    const candidate = pickDraftResumeCandidate();
    if (!candidate) {
      setDraftError({
        code: 'NO_RESUME',
        message: 'Select a resume in the draft or mark an ATS-active resume in Resumes.',
        retryable: false,
      });
      return;
    }

    try {
      const text = await resolveResumeText(candidate, setDraftChecking);
      if (!text.trim()) {
        setDraftError({
          code: 'EMPTY_RESUME',
          message: `Could not extract readable text from "${candidate.filename}".`,
          retryable: false,
        });
        return;
      }
      const evaluation = scoreResumeAgainstJd({
        resumeText: text,
        jobTitle: form.title.trim(),
        jobDescription: jd,
      });
      setDraftAtsResult({
        resumeName: candidate.filename,
        resumeLabel: candidate.label,
        evaluation,
      });
    } catch (err) {
      setDraftError({
        code: 'DRIVE_EXTRACT_ERROR',
        message: err?.message || 'Could not extract resume text from Google Drive.',
        retryable: true,
      });
    }
  }

  async function handleDraftLlmCheck(overrideConfig = null, skipConfirm = false) {
    const activeConfig = overrideConfig || byokConfig;
    const hasKey = Boolean(activeConfig?.apiKey && activeConfig.apiKey.trim());
    const redact = readByokRedactEnabled();
    const shouldConfirm = readByokConfirmRedact();

    const jd = form.description.trim();
    if (!jd) {
      setDraftError({
        code: 'MISSING_JD',
        message: 'Paste a job description in the draft first to run LLM ATS Check.',
        retryable: false,
      });
      return;
    }

    const candidate = pickDraftResumeCandidate();
    if (!candidate) {
      setDraftError({
        code: 'NO_RESUME',
        message: 'Select a resume in the draft or upload one in Resumes first.',
        retryable: false,
      });
      return;
    }

    let resumeText = '';
    try {
      resumeText = await resolveResumeText(candidate, setDraftChecking);
    } catch (err) {
      setDraftError({
        code: 'DRIVE_EXTRACT_ERROR',
        message: err?.message || 'Could not download resume for LLM ATS Check.',
        retryable: true,
      });
      return;
    }

    const redactionPreview = previewResumeRedaction(resumeText, redact);
    setDraftRedactionNotice(redactionPreview.summary);

    const targetLabel = `Draft: ${form.company.trim() || 'New application'}`;

    if (!hasKey) {
      setKeyModalState({
        targetLabel,
        redactionSummary: redactionPreview.summary,
        onComplete: async savedConfig => {
          setKeyModalState(null);
          await handleDraftLlmCheck(savedConfig, true);
        },
      });
      return;
    }

    if (!skipConfirm && redact && shouldConfirm) {
      setRedactionConfirmState({
        targetLabel,
        redactionSummary: redactionPreview.summary,
        onConfirm: () => handleDraftLlmCheck(activeConfig, true),
      });
      return;
    }

    if (llmAbortRef.current) llmAbortRef.current.abort();
    const controller = new AbortController();
    llmAbortRef.current = controller;

    setDraftError(null);
    setDraftLlmChecking(true);
    try {
      const res = await scoreResumeWithByok({
        config: activeConfig,
        resumeText,
        jobDescription: jd,
        jobTitle: form.title.trim(),
        redact,
        signal: controller.signal,
        onBeforeSend: ({ redaction }) => {
          setDraftRedactionNotice(redaction.summary);
        },
      });
      const localEval = scoreResumeAgainstJd({
        resumeText,
        jobTitle: form.title.trim(),
        jobDescription: jd,
      });
      setDraftLlmResult(buildLlmEntry(res, activeConfig, candidate, localEval));
    } catch (err) {
      const isLlmErr = err instanceof LlmError;
      const code = isLlmErr ? err.code : 'PROVIDER_ERROR';
      const message =
        (isLlmErr && err.userMessage) ||
        err?.message ||
        'LLM ATS Check failed. Local ATS Check remains available.';

      if (code === 'INVALID_KEY' || code === 'QUOTA_EXHAUSTED') {
        setLlmErrorDialog({
          title: code === 'QUOTA_EXHAUSTED' ? 'API Credits / Quota Exhausted' : 'Invalid API Key',
          message,
          code,
        });
      }

      setDraftError({
        code,
        message,
        retryable: isLlmErr ? Boolean(err.retryable) : true,
      });
    } finally {
      if (llmAbortRef.current === controller) llmAbortRef.current = null;
      setDraftLlmChecking(false);
    }
  }

  async function ensureExtractedResumes(appId) {
    const missingText = atsActiveResumes.filter(r => !r.extractedText || !r.extractedText.trim());
    if (missingText.length === 0) {
      return atsActiveResumes.filter(r => r.extractedText && r.extractedText.trim().length > 0);
    }

    setCheckingAppId(appId);
    try {
      for (const rec of missingText) {
        if (!rec.driveFileId) continue;
        const bytes = await Drive.downloadResumeBytes(rec.driveFileId);
        const parsed = await extractResumeTextFromBytes(bytes, rec.filename, rec.mimeType);
        if (parsed.text && onUpdateResume) {
          onUpdateResume(rec.id, { extractedText: parsed.text });
        }
      }
    } finally {
      setCheckingAppId('');
    }

    return (db ? getResumesForAts(db) : atsActiveResumes).filter(
      r => r.extractedText && r.extractedText.trim().length > 0
    );
  }

  async function handleCheckAts(app) {
    if (!atsEnabled) return;

    setExpandedId(app.id);
    setEditingId(null);
    setAtsErrorByApp(prev => ({ ...prev, [app.id]: null }));

    if (!app.description || !app.description.trim()) {
      startEdit(app);
      setEditError('Paste the job description below and save to calculate the ATS score.');
      return;
    }

    if (atsActiveResumes.length === 0) {
      setAtsErrorByApp(prev => ({
        ...prev,
        [app.id]: {
          code: 'NO_ACTIVE_RESUME',
          message: `Mark at least 1 resume as "ATS Active" (up to ${MAX_ATS_RESUMES}) in the Resumes tab.`,
          fallbackUsed: false,
        },
      }));
      return;
    }

    try {
      await ensureExtractedResumes(app.id);
    } catch (err) {
      setAtsErrorByApp(prev => ({
        ...prev,
        [app.id]: {
          code: 'DRIVE_EXTRACT_ERROR',
          message: err?.message || 'Could not download or parse active resume from Google Drive.',
          fallbackUsed: false,
        },
      }));
    }
  }

  async function handleScoreWithByok(app, overrideConfig = null, skipConfirm = false) {
    const activeConfig = overrideConfig || byokConfig;
    const hasKey = Boolean(activeConfig?.apiKey && activeConfig.apiKey.trim());
    const redact = readByokRedactEnabled();
    const shouldConfirm = readByokConfirmRedact();

    setExpandedId(app.id);
    setEditingId(null);
    setAtsErrorByApp(prev => ({ ...prev, [app.id]: null }));

    if (!app.description || !app.description.trim()) {
      startEdit(app);
      setEditError('Paste the job description below and save before running LLM ATS Check.');
      return;
    }

    let candidates = readyAtsResumes;
    try {
      candidates = await ensureExtractedResumes(app.id);
    } catch (err) {
      setAtsErrorByApp(prev => ({
        ...prev,
        [app.id]: {
          code: 'DRIVE_EXTRACT_ERROR',
          message: err?.message || 'Could not read resume text for LLM ATS Check.',
          fallbackUsed: false,
        },
      }));
      return;
    }

    const targetResume =
      (app.resumeId && candidates.find(r => r.id === app.resumeId)) || candidates[0] || null;

    if (!targetResume) {
      setAtsErrorByApp(prev => ({
        ...prev,
        [app.id]: {
          code: 'NO_ACTIVE_RESUME',
          message: 'No ATS-active resume with extracted text is available.',
          fallbackUsed: false,
        },
      }));
      return;
    }

    const redactionPreview = previewResumeRedaction(targetResume.extractedText, redact);
    setRedactionByApp(prev => ({ ...prev, [app.id]: redactionPreview.summary }));

    const targetLabel = `${app.company} — ${app.title}`;

    if (!hasKey) {
      setKeyModalState({
        targetLabel,
        redactionSummary: redactionPreview.summary,
        onComplete: async savedConfig => {
          setKeyModalState(null);
          await handleScoreWithByok(app, savedConfig, true);
        },
      });
      return;
    }

    if (!skipConfirm && redact && shouldConfirm) {
      setRedactionConfirmState({
        targetLabel,
        redactionSummary: redactionPreview.summary,
        onConfirm: () => handleScoreWithByok(app, activeConfig, true),
      });
      return;
    }

    if (llmAbortRef.current) llmAbortRef.current.abort();
    const controller = new AbortController();
    llmAbortRef.current = controller;

    setLlmScoringAppId(app.id);
    try {
      const res = await scoreResumeWithByok({
        config: activeConfig,
        resumeText: targetResume.extractedText,
        jobDescription: app.description,
        jobTitle: app.title,
        redact,
        signal: controller.signal,
        onBeforeSend: ({ redaction }) => {
          setRedactionByApp(prev => ({ ...prev, [app.id]: redaction.summary }));
        },
      });
      const localEval = scoreResumeAgainstJd({
        resumeText: targetResume.extractedText,
        jobTitle: app.title,
        jobDescription: app.description,
      });
      const entry = buildLlmEntry(res, activeConfig, targetResume, localEval);
      setLlmResultsByApp(prev => ({ ...prev, [app.id]: [entry] }));
      onUpdate(app.id, { llmScoreJson: JSON.stringify(entry) }, { trackSave: false });
    } catch (err) {
      const isLlmErr = err instanceof LlmError;
      const code = isLlmErr ? err.code : 'PROVIDER_ERROR';
      const message =
        (isLlmErr && err.userMessage) ||
        err?.message ||
        'LLM ATS Check failed. Local keyword ATS scoring remains available.';

      if (code === 'INVALID_KEY' || code === 'QUOTA_EXHAUSTED') {
        setLlmErrorDialog({
          title: code === 'QUOTA_EXHAUSTED' ? 'API Credits / Quota Exhausted' : 'Invalid API Key',
          message,
          code,
        });
      }

      setAtsErrorByApp(prev => ({
        ...prev,
        [app.id]: {
          code,
          message,
          retryable: isLlmErr ? Boolean(err.retryable) : true,
          fallbackUsed: true,
        },
      }));
    } finally {
      if (llmAbortRef.current === controller) llmAbortRef.current = null;
      setLlmScoringAppId('');
    }
  }

  const startIdx = result.total === 0 ? 0 : (result.page - 1) * PAGE_SIZE + 1;
  const endIdx = Math.min(result.total, result.page * PAGE_SIZE);
  const colSpanCount = 7;

  return (
    <div className="stack-page">
      <section className="card">
        <details className="fold" open={formOpen} onToggle={e => setFormOpen(e.currentTarget.open)}>
          <summary>
            <h2>Log an application</h2>
            <span className="count">Save company, role, resume, link, and job description</span>
          </summary>

          <form className="app-form" onSubmit={handleSubmit}>
            <label className="field">
              Company *
              <input
                type="text"
                list="company-suggestions"
                placeholder="e.g. Stripe"
                value={form.company}
                onChange={e => setForm(f => ({ ...f, company: e.target.value }))}
                required
              />
              <datalist id="company-suggestions">
                {companies.map(c => <option key={c} value={c} />)}
              </datalist>
            </label>

            <label className="field">
              Role / Title
              <input
                type="text"
                placeholder="e.g. Senior Backend Engineer"
                value={form.title}
                onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
              />
            </label>

            <label className="field">
              Job link
              <input
                type="url"
                placeholder="https://company.com/careers/job-123"
                value={form.url}
                onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
              />
            </label>

            <label className="field">
              Resume <span className="opt">(optional — from Google Drive)</span>
              <select
                value={form.resumeId}
                onChange={e => setForm(f => ({ ...f, resumeId: e.target.value }))}
              >
                <option value="">None selected</option>
                {resumes.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.filename}{r.label ? ` (${r.label})` : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Location
              <input
                type="text"
                placeholder="e.g. Remote / Bengaluru / London"
                value={form.location}
                onChange={e => setForm(f => ({ ...f, location: e.target.value }))}
              />
            </label>

            <div className="field-pair">
              <label className="field">
                Applied date
                <input
                  type="date"
                  value={form.appliedDate}
                  onChange={e => setForm(f => ({ ...f, appliedDate: e.target.value }))}
                />
              </label>

              <label className="field">
                Status
                <select value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value }))}>
                  {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            </div>

            <label className="field field-wide">
              Job description <span className="opt">(optional — saved alongside the application)</span>
              <textarea
                rows={4}
                placeholder="Paste the job description before the posting expires..."
                value={form.description}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
              />
            </label>

            {formError && <p className="error-text field-wide">{formError}</p>}

            <div className="form-actions field-wide">
              <button type="submit" className="primary">Save application</button>
              {atsEnabled && (
                <button
                  type="button"
                  disabled={draftChecking || draftLlmChecking}
                  onClick={handleDraftAtsCheck}
                >
                  {draftChecking ? 'Checking ATS...' : 'ATS Check'}
                </button>
              )}
              <button
                type="button"
                disabled={draftChecking || draftLlmChecking}
                onClick={() => handleDraftLlmCheck()}
              >
                {draftLlmChecking ? 'Running LLM...' : 'LLM ATS Check'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setForm(EMPTY_FORM());
                  setFormError('');
                  setDraftAtsResult(null);
                  setDraftLlmResult(null);
                  setDraftError(null);
                  setDraftRedactionNotice('');
                }}
              >
                Clear
              </button>
            </div>

            {draftRedactionNotice && (
              <p className="muted field-wide">Pre-send privacy check: {draftRedactionNotice}</p>
            )}

            {draftError && (
              <div className="banner banner-error field-wide" role="note">
                <span>{draftError.message}</span>
                {draftError.retryable && (
                  <button type="button" className="mini" onClick={() => handleDraftLlmCheck()}>
                    Retry
                  </button>
                )}
              </div>
            )}

            {draftLlmResult && (
              <div className="field-wide">
                <AtsScoreCard
                  resumeName={draftLlmResult.resumeName}
                  resumeLabel={`LLM · ${draftLlmResult.provider}`}
                  evaluation={toAtsEvaluationFromLlm(draftLlmResult)}
                  defaultExpanded
                />
              </div>
            )}

            {draftAtsResult && (
              <div className="field-wide">
                <AtsScoreCard
                  resumeName={draftAtsResult.resumeName}
                  resumeLabel={draftAtsResult.resumeLabel}
                  evaluation={draftAtsResult.evaluation}
                  isBestMatch
                  defaultExpanded
                />
              </div>
            )}
          </form>
        </details>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>
            Applied
            <span className="count">
              {result.total === totalActive ? totalActive : `${result.total} of ${totalActive}`}
            </span>
          </h2>
          <div className="toolbar">
            <input
              type="search"
              className="search-input"
              aria-label="Search applications"
              placeholder="Search company, role, resume..."
              value={query}
              onChange={e => updateFilter(setQuery, e.target.value)}
            />
            <select
              aria-label="Filter by company"
              value={companyFilter}
              onChange={e => updateFilter(setCompanyFilter, e.target.value)}
            >
              <option value="">All companies</option>
              {companies.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={e => updateFilter(setStatusFilter, e.target.value)}
            >
              <option value="">All statuses</option>
              {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>

        {totalActive === 0 ? (
          <div className="empty-state">
            No applications logged yet. Use <strong>Log an application</strong> above to save your first one.
          </div>
        ) : result.items.length === 0 ? (
          <div className="empty-state">No applications match your current filters.</div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="center">Company</th>
                    <th className="center">Role &amp; Resume</th>
                    <th className="center">Status</th>
                    <th className="center">Applied</th>
                    <th className="center">ATS</th>
                    <th className="center">LLM</th>
                    <th className="center">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {result.items.map(app => {
                    const isOpen = expandedId === app.id;
                    const isEditing = editingId === app.id;
                    const isChecking = checkingAppId === app.id;
                    const isLlmScoring = llmScoringAppId === app.id;
                    const linkedResume = app.resumeId ? resumeById.get(app.resumeId) : null;
                    const resumeTitle = linkedResume ? linkedResume.filename : app.resumeFilename;
                    const resumeUrl = linkedResume ? getDriveFileUrl(linkedResume.driveFileId) : '';
                    const resumePath = linkedResume
                      ? (linkedResume.drivePath || `My Drive/${RESUME_FOLDER_NAME}/${linkedResume.filename}`)
                      : app.resumeDrivePath;

                    const appScores = atsByAppId.get(app.id) || [];
                    const persistedLlm =
                      app.llmScoreJson && typeof app.llmScoreJson === 'object'
                        ? app.llmScoreJson
                        : null;
                    const llmScores =
                      llmResultsByApp[app.id] ?? (persistedLlm ? [persistedLlm] : []);

                    const bestLocalScore = appScores[0]?.evaluation?.score ?? null;
                    const bestLlmScore = llmScores[0]?.score ?? null;
                    const appAtsErr = atsErrorByApp[app.id] || null;

                    return (
                      <React.Fragment key={app.id}>
                        <tr className={isOpen ? 'row-open' : ''}>
                          <td>
                            <button
                              type="button"
                              className="caret-btn"
                              aria-expanded={isOpen}
                              onClick={() => toggleRow(app.id)}
                            >
                              <span className="caret" aria-hidden="true" />
                              <span>{app.company}</span>
                            </button>
                            {app.location && <small className="cell-sub">{app.location}</small>}
                          </td>
                          <td>
                            {app.url ? (
                              <a href={app.url} target="_blank" rel="noopener noreferrer" className="job-link">
                                {app.title}
                              </a>
                            ) : (
                              <span className="job-title">{app.title}</span>
                            )}
                            <small className="cell-sub">
                              {resumeTitle ? (
                                resumeUrl ? (
                                  <>
                                    Resume:{' '}
                                    <a href={resumeUrl} target="_blank" rel="noopener noreferrer">
                                      {resumeTitle}
                                    </a>
                                  </>
                                ) : (
                                  <>Resume: {resumeTitle}</>
                                )
                              ) : (
                                'No resume linked'
                              )}
                              {' · '}
                              {app.description ? 'JD saved' : 'No JD'}
                            </small>
                          </td>
                          <td>
                            <select
                              aria-label={`Status for ${app.company} ${app.title}`}
                              className={`status-select status-${app.status.toLowerCase()}`}
                              value={app.status}
                              onChange={e => onUpdate(app.id, { status: e.target.value }, { trackSave: false })}
                            >
                              {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                            </select>
                          </td>
                          <td className="num nowrap">{formatDate(app.appliedAt)}</td>
                          <td className="num nowrap">
                            <div className="ats-col-stack">
                              {atsEnabled && (
                                <button
                                  type="button"
                                  className="mini"
                                  disabled={isChecking || isLlmScoring}
                                  onClick={() => handleCheckAts(app)}
                                >
                                  {isChecking ? 'Checking...' : bestLocalScore != null ? 'Re-check' : 'Check'}
                                </button>
                              )}
                              {bestLocalScore != null && (
                                <button
                                  type="button"
                                  className={`ats-score-btn ${scorePillClass(bestLocalScore)}`}
                                  title="Local ATS score (click for breakdown)"
                                  onClick={() => toggleRow(app.id)}
                                >
                                  {bestLocalScore}
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="num nowrap">
                            <div className="ats-col-stack">
                              {app.description && (
                                <button
                                  type="button"
                                  className="mini"
                                  disabled={isChecking || isLlmScoring}
                                  onClick={() => handleScoreWithByok(app)}
                                >
                                  {isLlmScoring ? 'LLM Check' : 'LLM Check'}
                                </button>
                              )}
                              {bestLlmScore != null && (
                                <button
                                  type="button"
                                  className={`ats-score-btn ${scorePillClass(bestLlmScore)}`}
                                  title="Saved BYOK LLM score (click for breakdown)"
                                  onClick={() => toggleRow(app.id)}
                                >
                                  {bestLlmScore}
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="num">
                            <div className="row-actions end">
                              <button type="button" className="mini" onClick={() => startEdit(app)}>
                                Edit
                              </button>
                              <button type="button" className="mini danger-ghost" onClick={() => onDelete(app)}>
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isOpen && (
                          <tr className="sub-row">
                            <td colSpan={colSpanCount}>
                              {isEditing && editDraft ? (
                                <form className="app-form inline-edit" onSubmit={e => saveEdit(e, app)}>
                                  <label className="field">
                                    Company *
                                    <input
                                      type="text"
                                      value={editDraft.company}
                                      onChange={e => setEditDraft(d => ({ ...d, company: e.target.value }))}
                                      required
                                    />
                                  </label>
                                  <label className="field">
                                    Role / Title
                                    <input
                                      type="text"
                                      value={editDraft.title}
                                      onChange={e => setEditDraft(d => ({ ...d, title: e.target.value }))}
                                    />
                                  </label>
                                  <label className="field">
                                    Job link
                                    <input
                                      type="url"
                                      value={editDraft.url}
                                      onChange={e => setEditDraft(d => ({ ...d, url: e.target.value }))}
                                    />
                                  </label>
                                  <label className="field">
                                    Resume
                                    <select
                                      value={editDraft.resumeId}
                                      onChange={e => setEditDraft(d => ({ ...d, resumeId: e.target.value }))}
                                    >
                                      <option value="">None selected</option>
                                      {resumes.map(r => (
                                        <option key={r.id} value={r.id}>
                                          {r.filename}{r.label ? ` (${r.label})` : ''}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <label className="field">
                                    Location
                                    <input
                                      type="text"
                                      value={editDraft.location}
                                      onChange={e => setEditDraft(d => ({ ...d, location: e.target.value }))}
                                    />
                                  </label>
                                  <div className="field-pair">
                                    <label className="field">
                                      Applied date
                                      <input
                                        type="date"
                                        value={editDraft.appliedDate}
                                        onChange={e => setEditDraft(d => ({ ...d, appliedDate: e.target.value }))}
                                      />
                                    </label>
                                    <label className="field">
                                      Status
                                      <select
                                        value={editDraft.status}
                                        onChange={e => setEditDraft(d => ({ ...d, status: e.target.value }))}
                                      >
                                        {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                                      </select>
                                    </label>
                                  </div>
                                  <label className="field field-wide">
                                    Job description
                                    <textarea
                                      rows={5}
                                      value={editDraft.description}
                                      onChange={e => setEditDraft(d => ({ ...d, description: e.target.value }))}
                                    />
                                  </label>
                                  {editError && <p className="error-text field-wide">{editError}</p>}
                                  <div className="form-actions field-wide">
                                    <button type="submit" className="primary">Save changes</button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingId(null);
                                        setEditDraft(null);
                                        setEditError('');
                                      }}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </form>
                              ) : (
                                <div className="detail-panel">
                                  <div className="detail-meta">
                                    {app.url && (
                                      <a href={app.url} target="_blank" rel="noopener noreferrer">
                                        {app.url.replace(/^https?:\/\//i, '').slice(0, 72)} ↗
                                      </a>
                                    )}
                                    {app.location && <span>{app.location}</span>}
                                    {resumeTitle && (
                                      <span>
                                        Submitted: {resumeTitle}
                                        {resumePath ? <> (<code>{resumePath}</code>)</> : null}
                                      </span>
                                    )}
                                  </div>

                                  {redactionByApp[app.id] && (
                                    <p className="muted">Pre-send privacy check: {redactionByApp[app.id]}</p>
                                  )}

                                  {appAtsErr && (
                                    <div className="banner banner-error" role="note">
                                      <span>{appAtsErr.message}</span>
                                      <div className="row-actions">
                                        {appAtsErr.retryable && (
                                          <button type="button" className="mini" onClick={() => handleScoreWithByok(app)}>
                                            Retry LLM
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )}

                                  {llmScores.length > 0 && (
                                    <div className="ats-results">
                                      {llmScores.map((item, i) => (
                                        <AtsScoreCard
                                          key={`${item.resumeId || 'llm'}-${i}`}
                                          resumeName={item.resumeName || 'Resume'}
                                          resumeLabel={`LLM${item.provider ? ` · ${item.provider}` : ''}`}
                                          evaluation={toAtsEvaluationFromLlm(item)}
                                          defaultExpanded
                                        />
                                      ))}
                                    </div>
                                  )}

                                  {appScores.length > 0 && (
                                    <div className="ats-results">
                                      {appScores.map(({ resume, evaluation }, idx) => (
                                        <AtsScoreCard
                                          key={resume.id}
                                          resumeName={resume.filename}
                                          resumeLabel={resume.label}
                                          evaluation={evaluation}
                                          isBestMatch={idx === 0}
                                          defaultExpanded={idx === 0 && llmScores.length === 0}
                                        />
                                      ))}
                                    </div>
                                  )}

                                  {app.description && (
                                    <details className="fold jd-fold">
                                      <summary>
                                        <strong>Job description</strong>
                                        <span className="count">Click to expand</span>
                                      </summary>
                                      <pre className="desc-box">{app.description}</pre>
                                    </details>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pager">
              <span className="muted">
                Showing {startIdx}&ndash;{endIdx} of {result.total}
              </span>
              <div className="row-actions">
                <button
                  type="button"
                  className="mini"
                  disabled={result.page <= 1}
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="pager-label">
                  Page {result.page} of {result.totalPages}
                </span>
                <button
                  type="button"
                  className="mini"
                  disabled={result.page >= result.totalPages}
                  onClick={() => setPage(p => Math.min(result.totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      <ByokKeyModal
        isOpen={Boolean(keyModalState)}
        initialConfig={byokConfig}
        redactionSummary={keyModalState?.redactionSummary || ''}
        targetLabel={keyModalState?.targetLabel || ''}
        onCancel={() => setKeyModalState(null)}
        onSaveAndRun={async savedConfig => {
          if (typeof onSaveSessionByokConfig === 'function') {
            onSaveSessionByokConfig(savedConfig);
          } else {
            // Fallback: keep key session-only if parent wiring is unavailable.
            try { window.sessionStorage.setItem('job_tracker_byok_api_key', savedConfig?.apiKey || ''); } catch {}
          }
          const pending = keyModalState?.onComplete;
          if (pending) {
            await pending(savedConfig);
          }
        }}
      />

      {redactionConfirmState && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="redact-ack-title">
          <div className="modal-card">
            <h2 id="redact-ack-title">Pre-Send Privacy Check</h2>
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

      {llmErrorDialog && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="llm-err-title">
          <div className="modal-card">
            <h2 id="llm-err-title">{llmErrorDialog.title}</h2>
            <p className="muted" style={{ marginTop: 8 }}>{llmErrorDialog.message}</p>
            <div className="modal-actions">
              {onNavigateSettings && (
                <button
                  type="button"
                  onClick={() => {
                    setLlmErrorDialog(null);
                    onNavigateSettings();
                  }}
                >
                  Open Settings
                </button>
              )}
              <button
                type="button"
                className="primary"
                onClick={() => setLlmErrorDialog(null)}
              >
                Acknowledge
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
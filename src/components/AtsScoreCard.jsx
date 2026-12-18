import React, { useMemo, useState } from 'react';

function scorePillClass(score) {
  if (score >= 75) return 'ats-score-pill is-good';
  if (score >= 50) return 'ats-score-pill is-fair';
  return 'ats-score-pill is-low';
}

function clampPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function BarRow({ label, value }) {
  const pct = clampPct(value);
  return (
    <div className="ats-bar-row">
      <span className="ats-bar-label">{label}</span>
      <div className="ats-bar-track" aria-hidden="true">
        <div
          className={`ats-bar-fill ${pct >= 75 ? 'is-good' : pct >= 50 ? 'is-fair' : 'is-low'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="ats-bar-val">{pct}</span>
    </div>
  );
}

export function AtsScoreCard({
  resumeName,
  resumeLabel = '',
  evaluation,
  isBestMatch = false,
  defaultExpanded = false,
}) {
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));

  const normalized = useMemo(() => {
    if (!evaluation) return null;
    const score = clampPct(evaluation.score);
    const breakdown = evaluation.breakdown || {};
    const note = String(evaluation.experienceNote || '').trim();
    const summary = String(evaluation.summary || '').trim();

    return {
      score,
      label:
        evaluation.label ||
        (score >= 75 ? 'Strong match' : score >= 50 ? 'Moderate match' : 'Weak match'),
      breakdown: {
        keywords: clampPct(breakdown.keywords ?? score),
        requirements: clampPct(breakdown.requirements ?? score),
        title: clampPct(breakdown.title ?? score),
        experience: clampPct(breakdown.experience ?? score),
        readability: clampPct(breakdown.readability ?? score),
      },
      note,
      // Deduplicate: only render summary if it exists and differs from experienceNote.
      summary: summary && summary !== note ? summary : '',
      matchedKeywords: Array.isArray(evaluation.matchedKeywords) ? evaluation.matchedKeywords : [],
      missingKeywords: Array.isArray(evaluation.missingKeywords) ? evaluation.missingKeywords : [],
      weakRequirements: Array.isArray(evaluation.weakRequirements) ? evaluation.weakRequirements : [],
    };
  }, [evaluation]);

  if (!normalized) return null;

  return (
    <div className="ats-card">
      <div className="ats-card-head">
        <button
          type="button"
          className="ats-card-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(prev => !prev)}
        >
          <span className="caret" aria-hidden="true" />
          <span className={scorePillClass(normalized.score)}>{normalized.score}</span>
          <strong className="ats-card-title">{resumeName}</strong>
          {resumeLabel && <span className="ats-card-badge">{resumeLabel}</span>}
          {isBestMatch && <span className="ats-best-tag">best match</span>}
        </button>
        <span className="muted">{normalized.label}</span>
      </div>

      {expanded && (
        <div className="ats-card-body">
          {normalized.note && <p className="ats-note">{normalized.note}</p>}
          {normalized.summary && <p className="muted">{normalized.summary}</p>}

          <div className="ats-bars">
            <BarRow label="Skills and keywords" value={normalized.breakdown.keywords} />
            <BarRow label="Requirement match" value={normalized.breakdown.requirements} />
            <BarRow label="Job title" value={normalized.breakdown.title} />
            <BarRow label="Years of experience" value={normalized.breakdown.experience} />
            <BarRow label="Resume readability" value={normalized.breakdown.readability} />
          </div>

          {normalized.matchedKeywords.length > 0 && (
            <div className="ats-section">
              <div className="ats-section-label">Found</div>
              <div className="ats-chips">
                {normalized.matchedKeywords.map(kw => (
                  <span key={kw} className="ats-chip">
                    {kw}
                  </span>
                ))}
              </div>
            </div>
          )}

          {normalized.missingKeywords.length > 0 && (
            <div className="ats-section">
              <div className="ats-section-label">Missing keywords</div>
              <div className="ats-chips">
                {normalized.missingKeywords.map(kw => (
                  <span key={kw} className="ats-chip is-missing">
                    {kw}
                  </span>
                ))}
              </div>
            </div>
          )}

          {normalized.weakRequirements.length > 0 && (
            <div className="ats-section">
              <div className="ats-section-label">Requirements the resume covers weakly</div>
              <ul className="ats-weak-list">
                {normalized.weakRequirements.map(req => (
                  <li key={req}>{req}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
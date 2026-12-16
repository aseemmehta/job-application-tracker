import React, { useMemo, useState } from 'react';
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
import { queryApplicationsPage } from '../lib/db.js';

const EMPTY_FORM = () => ({
  company: '',
  title: '',
  url: '',
  location: '',
  appliedDate: dayKey(now()),
  status: 'Applied',
  description: '',
});

export function Applied({ db, revision, companies, totalActive, onAdd, onUpdate, onDelete }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [formOpen, setFormOpen] = useState(() => totalActive === 0);
  const [formError, setFormError] = useState('');

  const [query, setQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  const [expandedId, setExpandedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [editError, setEditError] = useState('');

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

    onAdd({
      company,
      title: form.title.trim() || `Role at ${company}`,
      url: normalizeUrl(rawUrl),
      location: form.location.trim(),
      appliedAt: dateInputToTs(form.appliedDate),
      status: form.status,
      description: form.description.trim(),
    });

    setForm(EMPTY_FORM());
    setFormError('');
    setPage(1);
  }

  function startEdit(app) {
    setEditingId(app.id);
    setExpandedId(app.id);
    setEditError('');
    setEditDraft({
      company: app.company,
      title: app.title,
      url: app.url || '',
      location: app.location || '',
      appliedDate: dayKey(app.appliedAt),
      status: app.status,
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
    onUpdate(
      app.id,
      {
        company,
        title: editDraft.title.trim() || `Role at ${company}`,
        url: normalizeUrl(rawUrl),
        location: editDraft.location.trim(),
        appliedAt: dateInputToTs(editDraft.appliedDate),
        status: editDraft.status,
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

  const startIdx = result.total === 0 ? 0 : (result.page - 1) * PAGE_SIZE + 1;
  const endIdx = Math.min(result.total, result.page * PAGE_SIZE);

  return (
    <div className="stack-page">
      <section className="card">
        <details className="fold" open={formOpen} onToggle={e => setFormOpen(e.currentTarget.open)}>
          <summary>
            <h2>Log an application</h2>
            <span className="count">Save company, role, link, and job description</span>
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

            <label className="field field-wide">
              Job link
              <input
                type="url"
                placeholder="https://company.com/careers/job-123"
                value={form.url}
                onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
              />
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
              <button
                type="button"
                onClick={() => {
                  setForm(EMPTY_FORM());
                  setFormError('');
                }}
              >
                Clear
              </button>
            </div>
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
              placeholder="Search company, role, location..."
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
                    <th>Company</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th className="num">Applied</th>
                    <th className="num">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {result.items.map(app => {
                    const isOpen = expandedId === app.id;
                    const isEditing = editingId === app.id;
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
                              <a href={app.url} target="_blank" rel="noreferrer" className="job-link">
                                {app.title}
                              </a>
                            ) : (
                              <span className="job-title">{app.title}</span>
                            )}
                            <small className="cell-sub">
                              {app.description ? 'Description saved' : 'No description saved'}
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
                          <td className="num">
                            <div className="row-actions end">
                              <button type="button" className="mini" onClick={() => toggleRow(app.id)}>
                                {isOpen ? 'Hide' : 'Details'}
                              </button>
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
                            <td colSpan={5}>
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
                                  <label className="field field-wide">
                                    Job link
                                    <input
                                      type="url"
                                      value={editDraft.url}
                                      onChange={e => setEditDraft(d => ({ ...d, url: e.target.value }))}
                                    />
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
                                      <a href={app.url} target="_blank" rel="noreferrer">
                                        Open job posting &nearr;
                                      </a>
                                    )}
                                    {app.location && <span>Location: {app.location}</span>}
                                    <span>Applied: {formatDate(app.appliedAt)}</span>
                                  </div>
                                  {app.description ? (
                                    <pre className="desc-box">{app.description}</pre>
                                  ) : (
                                    <p className="muted">
                                      No job description saved yet.{' '}
                                      <button type="button" className="link-btn" onClick={() => startEdit(app)}>
                                        Paste one now
                                      </button>
                                    </p>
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
    </div>
  );
}

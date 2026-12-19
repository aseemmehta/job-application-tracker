import React, { useMemo, useState } from 'react';
import { PAGE_SIZE, STATUSES, formatDate } from '../lib/data.js';
import { countAll, listCompanies, queryApplicationsPage } from '../lib/db.js';

export function Archive({ db, revision, loading, error, onRetry, onRestore, onDelete }) {
  const [query, setQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState(null);

  const totalArchived = useMemo(() => countAll(db), [db, revision]);
  const companies = useMemo(() => listCompanies(db), [db, revision]);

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
  }

  if (loading) {
    return (
      <section className="card">
        <div className="empty-state">Loading archived applications from Google Drive...</div>
      </section>
    );
  }

  if (error) {
    return (
      <section className="card">
        <div className="banner banner-error">
          <span>{error}</span>
          <button type="button" className="mini" onClick={onRetry}>Try again</button>
        </div>
      </section>
    );
  }

  const startIdx = result.total === 0 ? 0 : (result.page - 1) * PAGE_SIZE + 1;
  const endIdx = Math.min(result.total, result.page * PAGE_SIZE);

  return (
    <div className="stack-page">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>
              Archive
              <span className="count">
                {result.total === totalArchived ? totalArchived : `${result.total} of ${totalArchived}`}
              </span>
            </h2>
            <p className="muted">
              Stored separately in <code>application-tracker-archive.sqlite</code> to keep your active list fast.
            </p>
          </div>
          <div className="toolbar">
            <input
              type="search"
              className="search-input"
              aria-label="Search archived applications"
              placeholder="Search company, role, location..."
              value={query}
              onChange={e => updateFilter(setQuery, e.target.value)}
            />
            <select
              aria-label="Filter archived by company"
              value={companyFilter}
              onChange={e => updateFilter(setCompanyFilter, e.target.value)}
            >
              <option value="">All companies</option>
              {companies.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <select
              aria-label="Filter archived by status"
              value={statusFilter}
              onChange={e => updateFilter(setStatusFilter, e.target.value)}
            >
              <option value="">All statuses</option>
              {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>

        {totalArchived === 0 ? (
          <div className="empty-state">
            No archived applications yet. Use <strong>Settings &gt; Archive by date</strong> to move older applications here.
          </div>
        ) : result.items.length === 0 ? (
          <div className="empty-state">No archived applications match your filters.</div>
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
                    return (
                      <React.Fragment key={app.id}>
                        <tr className={isOpen ? 'row-open' : ''}>
                          <td>
                            <button
                              type="button"
                              className="caret-btn"
                              aria-expanded={isOpen}
                              onClick={() => setExpandedId(isOpen ? null : app.id)}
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
                          </td>
                          <td>
                            <span className={`badge status-pill-${app.status.toLowerCase()}`}>{app.status}</span>
                          </td>
                          <td className="num nowrap">{formatDate(app.appliedAt)}</td>
                          <td className="num">
                            <div className="row-actions end">
                              <button type="button" className="mini" onClick={() => setExpandedId(isOpen ? null : app.id)}>
                                {isOpen ? 'Hide' : 'Details'}
                              </button>
                              <button type="button" className="mini" onClick={() => onRestore(app)}>
                                Restore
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
                              <div className="detail-panel">
                                <div className="detail-meta">
                                  {app.url && (
                                    <a href={app.url} target="_blank" rel="noopener noreferrer">
                                      Open job posting &nearr;
                                    </a>
                                  )}
                                  {app.location && <span>Location: {app.location}</span>}
                                  <span>Applied: {formatDate(app.appliedAt)}</span>
                                </div>
                                {app.description ? (
                                  <pre className="desc-box">{app.description}</pre>
                                ) : (
                                  <p className="muted">No saved job description.</p>
                                )}
                              </div>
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

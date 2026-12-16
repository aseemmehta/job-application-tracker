import React, { useMemo, useState } from 'react';
import { PAGE_SIZE, PERIODS, formatDate } from '../lib/data.js';
import { queryAnalytics } from '../lib/db.js';

export function Analytics({ db, revision }) {
  const [periodId, setPeriodId] = useState('1m');
  const [recentPage, setRecentPage] = useState(1);
  const [companyPage, setCompanyPage] = useState(1);
  const [companySearch, setCompanySearch] = useState('');

  const data = useMemo(
    () =>
      queryAnalytics(db, {
        periodId,
        recentPage,
        companyPage,
        companySearch,
        pageSize: PAGE_SIZE,
      }),
    [db, revision, periodId, recentPage, companyPage, companySearch]
  );

  const activePeriod = PERIODS.find(p => p.id === periodId) || PERIODS[1];
  const maxBar = Math.max(1, ...data.cadence.map(b => b.count));

  const recentStart = data.recent.total === 0 ? 0 : (data.recent.page - 1) * PAGE_SIZE + 1;
  const recentEnd = Math.min(data.recent.total, data.recent.page * PAGE_SIZE);

  const compStart = data.companies.total === 0 ? 0 : (data.companies.page - 1) * PAGE_SIZE + 1;
  const compEnd = Math.min(data.companies.total, data.companies.page * PAGE_SIZE);

  return (
    <div className="stack-page">
      <div className="period-bar">
        <div>
          <h2>Overview</h2>
          <p className="muted">Summary metrics computed across all active applications</p>
        </div>
        <div className="pill-tabs" role="tablist" aria-label="Analytics period">
          {PERIODS.map(p => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={periodId === p.id}
              className={periodId === p.id ? 'pill-tab on' : 'pill-tab'}
              onClick={() => setPeriodId(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <section className="kpi-grid" aria-label="Application metrics">
        <div className="kpi-card">
          <span className="kpi-label">Submitted ({activePeriod.label})</span>
          <strong className="kpi-value">{data.periodTotal}</strong>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Total active</span>
          <strong className="kpi-value">{data.totalAll}</strong>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Companies ({activePeriod.label} / All)</span>
          <strong className="kpi-value">
            {data.periodCompanies} <span className="kpi-sub">/ {data.totalCompanies}</span>
          </strong>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Active pipeline</span>
          <strong className="kpi-value">{data.activePipeline}</strong>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Submission cadence</h2>
            <p className="muted">Applications logged in the last {activePeriod.label.toLowerCase()}</p>
          </div>
        </div>

        {data.totalAll === 0 ? (
          <div className="empty-state">Log your first application to see submission trends.</div>
        ) : (
          <div className="bar-chart" role="img" aria-label="Applications over time bar chart">
            {data.cadence.map(bucket => {
              const pct = Math.round((bucket.count / maxBar) * 100);
              return (
                <div className="bar-col" key={bucket.key} title={`${bucket.label}: ${bucket.count}`}>
                  <span className="bar-val">{bucket.count > 0 ? bucket.count : ''}</span>
                  <div className="bar-track">
                    <div
                      className={`bar-fill ${bucket.count === 0 ? 'bar-zero' : ''}`}
                      style={{ height: `${bucket.count === 0 ? 4 : Math.max(8, pct)}%` }}
                    />
                  </div>
                  <span className="bar-lbl">{bucket.label}</span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>
              Applications submitted
              <span className="count">{data.recent.total}</span>
            </h2>
            <p className="muted">Showing {PAGE_SIZE} applications per page</p>
          </div>
        </div>

        {data.recent.items.length === 0 ? (
          <div className="empty-state">No applications submitted yet.</div>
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
                  </tr>
                </thead>
                <tbody>
                  {data.recent.items.map(app => (
                    <tr key={app.id}>
                      <td>
                        <strong>{app.company}</strong>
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
                      </td>
                      <td>
                        <span className={`badge status-pill-${app.status.toLowerCase()}`}>{app.status}</span>
                      </td>
                      <td className="num nowrap">{formatDate(app.appliedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pager">
              <span className="muted">
                Showing {recentStart}&ndash;{recentEnd} of {data.recent.total}
              </span>
              <div className="row-actions">
                <button
                  type="button"
                  className="mini"
                  disabled={data.recent.page <= 1}
                  onClick={() => setRecentPage(p => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="pager-label">
                  Page {data.recent.page} of {data.recent.totalPages}
                </span>
                <button
                  type="button"
                  className="mini"
                  disabled={data.recent.page >= data.recent.totalPages}
                  onClick={() => setRecentPage(p => Math.min(data.recent.totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>
              By company
              <span className="count">{data.totalCompanies}</span>
            </h2>
            <p className="muted">Totals across all active applications</p>
          </div>
          <div className="toolbar">
            <input
              type="search"
              className="search-input"
              aria-label="Filter companies"
              placeholder="Filter companies..."
              value={companySearch}
              onChange={e => {
                setCompanySearch(e.target.value);
                setCompanyPage(1);
              }}
            />
          </div>
        </div>

        {data.companies.items.length === 0 ? (
          <div className="empty-state">
            {data.totalAll === 0 ? 'No companies yet.' : 'No companies match your filter.'}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th className="num">Applications</th>
                    <th className="num">Latest applied</th>
                  </tr>
                </thead>
                <tbody>
                  {data.companies.items.map(group => (
                    <tr key={group.company.toLowerCase()}>
                      <td><strong>{group.company}</strong></td>
                      <td className="num">
                        <span className="badge badge-accent">{group.count}</span>
                      </td>
                      <td className="num nowrap">{formatDate(group.latestAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pager">
              <span className="muted">
                Showing {compStart}&ndash;{compEnd} of {data.companies.total}
              </span>
              <div className="row-actions">
                <button
                  type="button"
                  className="mini"
                  disabled={data.companies.page <= 1}
                  onClick={() => setCompanyPage(p => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="pager-label">
                  Page {data.companies.page} of {data.companies.totalPages}
                </span>
                <button
                  type="button"
                  className="mini"
                  disabled={data.companies.page >= data.companies.totalPages}
                  onClick={() => setCompanyPage(p => Math.min(data.companies.totalPages, p + 1))}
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

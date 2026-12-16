import React, { useEffect, useState } from 'react';
import { accept, analyticsConfigured, decline, getConsent, subscribe } from '../lib/analytics.js';

function useConsent() {
  const [state, setState] = useState(getConsent);
  useEffect(() => subscribe(() => setState(getConsent())), []);
  return state;
}

export function ConsentBanner() {
  const consent = useConsent();
  if (!analyticsConfigured || consent !== null) return null;

  return (
    <aside className="consent-banner" role="dialog" aria-label="Analytics preference">
      <div className="consent-copy">
        <strong>Allow anonymous analytics?</strong>
        <p className="muted">
          If you click Allow, Google Analytics counts page views and records a <code>save_application</code> event
          (company name only) when you click Save. Job links, job descriptions, and Google account info are never sent.
        </p>
      </div>
      <div className="consent-actions">
        <button type="button" onClick={decline}>Decline</button>
        <button type="button" className="primary" onClick={accept}>Allow</button>
      </div>
    </aside>
  );
}

export function PrivacyPanel() {
  const consent = useConsent();

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Privacy &amp; Analytics</h2>
          <p className="muted">Google Analytics 4 runs only if you allow it.</p>
        </div>
      </div>
      {!analyticsConfigured ? (
        <p className="muted">Analytics is off in this build.</p>
      ) : (
        <div className="setting-row">
          <div>
            <strong>Google Analytics 4</strong>
            <p className="muted">
              Status:{' '}
              <span className={`badge ${consent === 'granted' ? 'badge-accent' : ''}`}>
                {consent === 'granted' ? 'Allowed' : consent === 'denied' ? 'Declined' : 'Not decided'}
              </span>
              {' '}— Counts page views and <code>save_application</code> clicks (company name only).
            </p>
          </div>
          <div className="row-actions">
            {consent === 'granted' ? (
              <button type="button" onClick={decline}>Turn off &amp; clear cookies</button>
            ) : (
              <button type="button" className="primary" onClick={accept}>Allow analytics</button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

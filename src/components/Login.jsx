import React from 'react';

export function Login({ busy, error, configured, onSignIn }) {
  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark large" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6L9 17l-5-5" />
            </svg>
          </span>
          <div>
            <h1>Application Tracker</h1>
            <p className="muted">Track your job applications privately in your own Google Drive.</p>
          </div>
        </div>

        <ul className="login-points">
          <li>Your data stays in two SQLite files inside your own Google Drive.</li>
          <li>The app can only read and update the files it creates (<code>drive.file</code>).</li>
          <li>No backend server, no passwords, and no access to your other Drive files.</li>
        </ul>

        {error && <div className="banner banner-error">{error}</div>}

        <button
          type="button"
          className="primary google-btn"
          disabled={busy || !configured}
          onClick={onSignIn}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path fill="currentColor" d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.47-1.69 4.31-5.27 4.31-3.17 0-5.76-2.63-5.76-5.89s2.59-5.89 5.76-5.89c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.79 4.1 14.68 3.2 12.17 3.2 7.21 3.2 3.2 7.21 3.2 12.17s4.01 8.97 8.97 8.97c5.18 0 8.61-3.64 8.61-8.77 0-.59-.06-1.04-.15-1.27z" />
          </svg>
          <span>{busy ? 'Connecting to Google Drive...' : 'Sign in with Google'}</span>
        </button>

        {!configured && (
          <p className="error-text">
            Missing <code>VITE_GOOGLE_CLIENT_ID</code>. Add it to your local <code>.env</code> or GitHub Actions secrets.
          </p>
        )}

        <footer className="login-footer">
          <a href="./privacy.html">Privacy policy</a>
          <span aria-hidden="true">&middot;</span>
          <a href="./terms.html">Terms of service</a>
        </footer>
      </div>
    </div>
  );
}

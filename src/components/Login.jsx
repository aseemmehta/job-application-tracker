import React from 'react';
import './Login.css';

export default function Login({ onSignIn, theme, onToggleTheme, loading = false, error = '' }) {
  const isDark = theme === 'dark';

  return (
    <div className="login-page" data-theme={theme}>
      <button
        type="button"
        className="login-theme-toggle"
        onClick={onToggleTheme}
        aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        title={isDark ? 'Light mode' : 'Dark mode'}
      >
        {isDark ? (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="5" />
            <line x1="12" y1="1" x2="12" y2="3" />
            <line x1="12" y1="21" x2="12" y2="23" />
            <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
            <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
            <line x1="1" y1="12" x2="3" y2="12" />
            <line x1="21" y1="12" x2="23" y2="12" />
            <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
            <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        )}
      </button>

      <div className="login-shell">
        <main className="login-main">
          <section className="login-info">
            <span className="login-badge">Private by design</span>
            <h1 className="login-title">Application Tracker</h1>
            <p className="login-lead">
              A calm, local-first home for your job search. Track every application, resume, and
              interview in one place — synced privately to your own Google Drive.
            </p>
            <ul className="login-points">
              <li>
                <span className="login-check" aria-hidden="true">✓</span>
                <span>Track applications from Applied to Offer without spreadsheets.</span>
              </li>
              <li>
                <span className="login-check" aria-hidden="true">✓</span>
                <span>Score resumes locally, or optionally use your own LLM key.</span>
              </li>
              <li>
                <span className="login-check" aria-hidden="true">✓</span>
                <span>Your data lives in your Drive — only you can read it.</span>
              </li>
            </ul>
          </section>

          <section className="login-signin">
            <div className="login-card">
              <div className="login-card-inner">
                <h2 className="login-signin-title">Sign in to continue</h2>
                <p className="login-signin-sub">
                  Google sign-in is required to load and save your private data.
                </p>

                {error && <p className="login-error">{error}</p>}

                <button
                  type="button"
                  className="login-google-btn"
                  onClick={onSignIn}
                  disabled={loading}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                    />
                  </svg>
                  <span>{loading ? 'Signing in...' : 'Continue with Google'}</span>
                </button>

                <p className="login-note">
                  We only request access to the files this app creates in your Drive.
                </p>
              </div>
            </div>
          </section>
        </main>

        <footer className="login-bottom">
          <div className="login-bottom-card">
            <strong>Local-first</strong>
            <p>Your data is stored on this device first, then synced to Drive.</p>
          </div>
          <div className="login-bottom-card">
            <strong>No tracking by default</strong>
            <p>Analytics is off until you explicitly opt in.</p>
          </div>
          <div className="login-bottom-card">
            <strong>Your key, your rules</strong>
            <p>Optional BYOK scoring never stores your API key.</p>
          </div>
          <div className="login-footer">
            <a href="./privacy.html">Privacy policy</a>
            <span aria-hidden="true">&middot;</span>
            <a href="./terms.html">Terms of service</a>
          </div>
        </footer>
      </div>
    </div>
  );
}

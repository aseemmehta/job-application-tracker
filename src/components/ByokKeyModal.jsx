import React, { useEffect, useState } from 'react';
import { BYOK_PROVIDERS, getProviderMeta } from '../services/llmClient.js';

export function ByokKeyModal({
  isOpen,
  initialConfig = null,
  redactionSummary = '',
  targetLabel = '',
  onSaveAndRun,
  onCancel,
}) {
  const [provider, setProvider] = useState('deepseek');
  const [model, setModel] = useState('deepseek-flash');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const nextProvider = initialConfig?.provider || 'deepseek';
    const meta = getProviderMeta(nextProvider);
    setProvider(nextProvider);
    setModel(initialConfig?.model || meta?.defaultModel || '');
    setBaseUrl(initialConfig?.baseUrl || '');
    setApiKey(initialConfig?.apiKey || '');
    setShowKey(false);
    setError('');
  }, [isOpen, initialConfig]);

  useEffect(() => {
    if (!isOpen) return undefined;
    function handleKeyDown(e) {
      if (e.key === 'Escape') {
        onCancel?.();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const activeProvider = getProviderMeta(provider);
  const isCustom = provider === 'custom';

  function handleProviderChange(e) {
    const nextProviderId = e.target.value;
    const prevMeta = getProviderMeta(provider);
    const nextMeta = getProviderMeta(nextProviderId);
    setProvider(nextProviderId);
    setModel(currentModel => {
      const trimmed = currentModel.trim();
      if (!trimmed || trimmed === prevMeta?.defaultModel) {
        return nextMeta?.defaultModel || '';
      }
      return currentModel;
    });
    if (nextProviderId !== 'custom') {
      setBaseUrl('');
    }
    setError('');
  }

  function handleSubmit(e) {
    e.preventDefault();
    const cleanKey = apiKey.trim();
    const cleanBaseUrl = baseUrl.trim();

    if (!cleanKey) {
      setError('Enter your API key for this session to run LLM ATS Check.');
      return;
    }

    if (isCustom && !cleanBaseUrl) {
      setError('Enter an OpenAI-compatible Base URL (for example, https://openrouter.ai/api/v1).');
      return;
    }

    setError('');
    onSaveAndRun?.({
      provider,
      model: model.trim() || activeProvider?.defaultModel || '',
      baseUrl: isCustom ? cleanBaseUrl : '',
      apiKey: cleanKey,
    });
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="byok-key-modal-title"
      onClick={e => {
        if (e.target === e.currentTarget) {
          onCancel?.();
        }
      }}
    >
      <div className="modal-card">
        <h2 id="byok-key-modal-title">Enter API Key (Session Only)</h2>
        <p className="muted">
          {targetLabel ? (
            <>
              Run a single LLM ATS Check for <strong>{targetLabel}</strong>.{' '}
            </>
          ) : (
            'Run a single LLM ATS Check using your own provider key. '
          )}
          Your key stays strictly in <code>sessionStorage</code> / memory for this tab and never
          syncs to Google Drive.
        </p>

        {redactionSummary && (
          <blockquote className="ats-disclaimer" role="note" style={{ marginTop: 12 }}>
            <strong>Before sending:</strong> {redactionSummary}
          </blockquote>
        )}

        <form className="app-form" onSubmit={handleSubmit} style={{ marginTop: 14 }}>
          <label className="field field-wide">
            Provider
            <select value={provider} onChange={handleProviderChange}>
              {BYOK_PROVIDERS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          {isCustom && (
            <label className="field field-wide">
              Base URL *
              <input
                type="url"
                placeholder="https://openrouter.ai/api/v1"
                value={baseUrl}
                onChange={e => {
                  setBaseUrl(e.target.value);
                  setError('');
                }}
                required
              />
            </label>
          )}

          <label className="field field-wide">
            Model <span className="opt">(optional)</span>
            <input
              type="text"
              placeholder={activeProvider?.defaultModel || 'Model ID'}
              value={model}
              onChange={e => setModel(e.target.value)}
            />
          </label>

          <label className="field field-wide">
            API Key *
            <div className="date-action" style={{ width: '100%' }}>
              <input
                type={showKey ? 'text' : 'password'}
                placeholder="Paste your API key"
                autoComplete="off"
                value={apiKey}
                onChange={e => {
                  setApiKey(e.target.value);
                  setError('');
                }}
                style={{ flex: 1 }}
              />
              <button type="button" onClick={() => setShowKey(s => !s)}>
                {showKey ? 'Hide' : 'Show'}
              </button>
            </div>
          </label>

          {error && <p className="error-text field-wide">{error}</p>}

          <div className="modal-actions field-wide">
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="primary">
              Save for Session &amp; Run Check
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
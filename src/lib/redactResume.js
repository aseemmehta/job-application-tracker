// src/lib/redactResume.js
// Best-effort client-side PII redaction before sending resume text to an outbound LLM.
// Original resume files in Google Drive are never modified.

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"',;]+/gi;
const HANDLE_URL_RE =
  /\b(?:github\.com|gitlab\.com|linkedin\.com|x\.com|twitter\.com|medium\.com|substack\.com|portfolio\.\w+)\/[\w./-]+/gi;
// Matches common international / US / India phone formats while avoiding plain 4-digit years
const PHONE_RE =
  /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{4}(?!\d)/g;

/**
 * Formats a concise human-readable redaction summary for pre-send UI notices.
 * Example: "Redacted 1 email, 1 phone, 2 links"
 */
export function formatRedactionSummary(counts = {}) {
  const parts = [];
  const emails = counts.emails || 0;
  const phones = counts.phones || 0;
  const links = counts.links || 0;

  if (emails > 0) parts.push(`${emails} email${emails === 1 ? '' : 's'}`);
  if (phones > 0) parts.push(`${phones} phone${phones === 1 ? '' : 's'}`);
  if (links > 0) parts.push(`${links} link${links === 1 ? '' : 's'}`);

  if (parts.length === 0) return 'No emails, phones, or links detected';
  return `Redacted ${parts.join(', ')}`;
}

/**
 * Scrubs emails, phone numbers, and URLs/social handles from resume text.
 * Returns { text, counts, totalRedacted, summary }.
 */
export function redactResumeForLlm(rawText = '') {
  const counts = { emails: 0, phones: 0, links: 0 };

  let text = String(rawText || '')
    .replace(EMAIL_RE, () => {
      counts.emails += 1;
      return '[REDACTED_EMAIL]';
    })
    .replace(URL_RE, () => {
      counts.links += 1;
      return '[REDACTED_LINK]';
    })
    .replace(HANDLE_URL_RE, () => {
      counts.links += 1;
      return '[REDACTED_LINK]';
    })
    .replace(PHONE_RE, (match) => {
      const digits = match.replace(/\D/g, '');
      // Guard against years, zip codes, or very long numeric IDs
      if (digits.length < 7 || digits.length > 15) return match;
      counts.phones += 1;
      return '[REDACTED_PHONE]';
    });

  const totalRedacted = counts.emails + counts.phones + counts.links;

  return {
    text,
    counts,
    totalRedacted,
    summary: formatRedactionSummary(counts),
  };
}
// src/lib/redactResume.js
// Best-effort client-side PII redaction before sending resume text to an outbound LLM.
// Original resume files in Google Drive are never modified.

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const URL_RE = /\b(?:https?:\/\/|www\.|mailto:|tel:)[^\s<>()"']+/gi;
const HANDLE_URL_RE =
  /\b(?:linkedin\.com|github\.com|gitlab\.com|bitbucket\.org|x\.com|twitter\.com|medium\.com|substack\.com|behance\.net|dribbble\.com|calendly\.com|youtube\.com|youtu\.be|leetcode\.com|hackerrank\.com|codeforces\.com|kaggle\.com|dev\.to|stackoverflow\.com|about\.me|linktr\.ee|portfolio\.\w+|[a-z0-9-]+\.(?:dev|me|io|app|site|xyz|tech|blog|page))\/?[\w./?%#=&-]*/gi;
// Matches common international / US / India phone formats while avoiding plain 4-digit years.
const PHONE_RE =
  /(?<!\w)(?:\+?\d{1,3}[\s().-]{0,3})?(?:\(?\d{2,5}\)?[\s().-]{0,3})\d{3,4}[\s().-]?\d{3,4}(?!\w)/g;

// Labeled fields commonly present on resumes. We redact the value only when the label is explicit.
const LABELED_PII_RE =
  /(^|\n)([ \t]*(?:full\s+name|name|email(?:\s+address)?|e-mail|phone(?:\s+number)?|mobile(?:\s+number)?|tel|telephone|contact(?:\s+number)?|address|location|current\s+location|residing\s+at|based\s+in|city|dob|d\.o\.b\.?|date\s+of\s+birth|passport(?:\s+(?:no|number|#))?|national\s+id|aadhaar|aadhar|pan(?:\s+card)?|ssn|social\s+security(?:\s+number)?)\s*[:\-]\s*)([^\n]+)/gim;

const DOB_RE =
  /\b(?:dob|d\.o\.b\.?|date\s+of\s+birth)\s*[:\-]?\s*(?:\d{1,2}[\/.\-\s]\d{1,2}[\/.\-\s]\d{2,4}|\d{4}[\/.\-\s]\d{1,2}[\/.\-\s]\d{1,2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{2,4})\b/gi;

// Common explicit location phrases in resume headers/summaries.
const LOCATION_PHRASE_RE =
  /(^|\n|[|•·])(\s*(?:based\s+in|located\s+in|location)\s*[:\-]?\s+)([A-Za-z][A-Za-z.\s,/-]{2,60})(?=$|\n|[|•·])/gim;

const NAME_LINE_BLOCKLIST_RE =
  /\b(resume|curriculum|vitae|cv|profile|summary|objective|experience|education|skills?|projects?|certifications?|contact|portfolio|engineer|developer|designer|manager|analyst|consultant|scientist|specialist|architect|lead|intern|student|phone|email|address|location)\b/i;

function classifyLabel(label = '') {
  const l = String(label).toLowerCase();
  if (/\b(full\s+name|name)\b/.test(l)) return 'names';
  if (/\b(address|location|residing\s+at|based\s+in|city)\b/.test(l)) return 'locations';
  if (/\b(dob|d\.o\.b|date\s+of\s+birth)\b/.test(l)) return 'dob';
  if (/\b(passport|national\s+id|aadhaar|aadhar|pan|ssn|social\s+security)\b/.test(l)) return 'ids';
  if (/\b(email|e-mail|phone|mobile|tel|telephone|contact)\b/.test(l)) return 'contacts';
  return 'other';
}

function normalizeNameCandidate(s = '') {
  return String(s)
    .trim()
    .replace(/^(name)\s*[:\-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function looksLikeNameLine(line = '') {
  const clean = normalizeNameCandidate(line);
  if (!clean || clean.length < 4 || clean.length > 60) return false;
  if (/@|https?:\/\/|www\.|\bmailto:|\btel:|\d/.test(clean)) return false;
  if (/[,:;()[\]{}]/.test(clean)) return false;
  if (NAME_LINE_BLOCKLIST_RE.test(clean)) return false;
  const words = clean.split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 5) return false;
  // Allow letters, apostrophes, hyphens, dots (e.g. initials).
  if (!words.every(w => /^[A-Za-z][A-Za-z'.-]*$/.test(w))) return false;
  const letterCount = (clean.match(/[A-Za-z]/g) || []).length;
  return letterCount >= 4;
}

function extractNameFromContactLine(line = '') {
  // Handles common headers like "John Doe | +1 555 555 5555 | github.com/john | City"
  const parts = String(line).split(/[|•·]/).map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  const first = normalizeNameCandidate(parts[0]);
  return looksLikeNameLine(first) ? first : '';
}

function redactHeaderName(text, counts) {
  const lines = String(text || '').split('\n');
  const limit = Math.min(lines.length, 10);
  let contactLineIndex = -1;

  for (let i = 0; i < limit; i += 1) {
    const line = lines[i];
    const hasContact =
      EMAIL_RE.test(line) || URL_RE.test(line) || HANDLE_URL_RE.test(line) || PHONE_RE.test(line);
    // reset lastIndex after .test() on global regexes
    EMAIL_RE.lastIndex = 0; URL_RE.lastIndex = 0; HANDLE_URL_RE.lastIndex = 0; PHONE_RE.lastIndex = 0;
    if (hasContact) {
      contactLineIndex = i;
      break;
    }
  }

  // Prefer a name on a line before contact info; otherwise try the first segment of contact line.
  const maxNameLine = contactLineIndex >= 0 ? Math.min(contactLineIndex, 4) : 3;
  for (let i = 0; i <= maxNameLine && i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (looksLikeNameLine(trimmed)) {
      lines[i] = raw.replace(trimmed, '[REDACTED_NAME]');
      counts.names += 1;
      return lines.join('\n');
    }
    // Don't scan deep into resume body.
    if (i >= 1) break;
  }

  if (contactLineIndex >= 0) {
    const raw = lines[contactLineIndex];
    const name = extractNameFromContactLine(raw);
    if (name) {
      lines[contactLineIndex] = raw.replace(name, '[REDACTED_NAME]');
      counts.names += 1;
      return lines.join('\n');
    }
  }

  return text;
}

/**
 * Formats a concise human-readable redaction summary for pre-send UI notices.
 * Example: "Redacted 1 email, 1 phone, 1 link, 1 name, 1 location (best-effort)."
 */
export function formatRedactionSummary(counts = {}) {
  const parts = [];
  const emails = counts.emails || 0;
  const phones = counts.phones || 0;
  const links = counts.links || 0;
  const names = counts.names || 0;
  const locations = counts.locations || 0;
  const dob = counts.dob || 0;
  const ids = counts.ids || 0;
  const contacts = counts.contacts || 0;
  const other = counts.other || 0;

  if (emails > 0) parts.push(`${emails} email${emails === 1 ? '' : 's'}`);
  if (phones > 0) parts.push(`${phones} phone${phones === 1 ? '' : 's'}`);
  if (links > 0) parts.push(`${links} link${links === 1 ? '' : 's'}`);
  if (names > 0) parts.push(`${names} name${names === 1 ? '' : 's'}`);
  if (locations > 0) parts.push(`${locations} location${locations === 1 ? '' : 's'}/address`);
  if (dob > 0) parts.push(`${dob} DOB`);
  if (ids > 0) parts.push(`${ids} ID field${ids === 1 ? '' : 's'}`);
  if (contacts > 0) parts.push(`${contacts} contact label${contacts === 1 ? '' : 's'}`);
  if (other > 0) parts.push(`${other} labeled PII field${other === 1 ? '' : 's'}`);

  if (parts.length === 0) {
    return 'No obvious emails, phones, links, names, or labeled PII fields detected (best-effort only).';
  }
  return `Redacted ${parts.join(', ')} (best-effort).`;
}

/**
 * Scrubs common PII from resume text before it is sent to an LLM.
 * Best-effort only: catches common identifiers and explicit labeled fields
 * (name/location/address/DOB/ID/contact labels), but cannot guarantee all PII removal.
 * Returns { text, counts, totalRedacted, summary }.
 */
export function redactResumeForLlm(rawText = '') {
  const counts = {
    emails: 0,
    phones: 0,
    links: 0,
    names: 0,
    locations: 0,
    dob: 0,
    ids: 0,
    contacts: 0,
    other: 0,
  };

  let text = String(rawText || '');

  // Heuristic: redact top header name line when resume contains contact signals.
  text = redactHeaderName(text, counts);

  text = text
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
    .replace(DOB_RE, () => {
      counts.dob += 1;
      return '[REDACTED_DOB]';
    })
    .replace(PHONE_RE, (match) => {
      const digits = match.replace(/\D/g, '');
      // Guard against years, zip codes, or very long numeric IDs.
      if (digits.length < 8 || digits.length > 15) return match;
      counts.phones += 1;
      return '[REDACTED_PHONE]';
    })
    .replace(LOCATION_PHRASE_RE, (match, prefix, label, value) => {
      const trimmed = String(value || '').trim();
      if (!trimmed || /^\[REDACTED_[A-Z_]+\]$/.test(trimmed)) return match;
      counts.locations += 1;
      return `${prefix}${label}[REDACTED_LOCATION]`;
    })
    .replace(LABELED_PII_RE, (match, lineStart, label, value) => {
      const trimmed = String(value || '').trim();
      if (!trimmed) return match;
      if (/^\[REDACTED_[A-Z_]+\]$/.test(trimmed)) return match;

      const bucket = classifyLabel(label);
      // Avoid masking normal section values except explicit PII-like labels.
      const looksLikePIIValue =
        bucket !== 'other' ||
        /@/.test(trimmed) ||
        /\d{3,}/.test(trimmed) ||
        /https?:\/\/|www\./i.test(trimmed);
      if (!looksLikePIIValue) return match;

      counts[bucket] += 1;
      const tag =
        bucket === 'names' ? '[REDACTED_NAME]'
        : bucket === 'locations' ? '[REDACTED_LOCATION]'
        : bucket === 'dob' ? '[REDACTED_DOB]'
        : bucket === 'ids' ? '[REDACTED_ID]'
        : bucket === 'contacts' ? '[REDACTED_CONTACT]'
        : '[REDACTED]';
      return `${lineStart}${label}${tag}`;
    });

  // If a labeled "Name:" was redacted after heuristic, avoid double counting by normalizing.
  // (heuristic only runs when it finds a top header name line and increments once.)

  const totalRedacted =
    counts.emails + counts.phones + counts.links + counts.names +
    counts.locations + counts.dob + counts.ids + counts.contacts + counts.other;

  return {
    text,
    counts,
    totalRedacted,
    summary: formatRedactionSummary(counts),
  };
}

/* Client-side plain-text extractor for PDF, DOCX, and TXT resumes.
   Runs locally in the browser using pdfjs-dist (bundled ESM worker) and mammoth. */
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';
import { MAX_RESUME_TEXT } from './db.js';
import { inferResumeMimeType } from './storage.js';

let workerConfigured = false;

function ensurePdfWorker() {
  if (workerConfigured) return;
  workerConfigured = true;
  if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
}

function normalizeExtractedText(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_RESUME_TEXT);
}

async function extractPdfText(bytes) {
  ensurePdfWorker();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
  const doc = await loadingTask.promise;
  try {
    const pages = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const textContent = await page.getTextContent();
      let line = '';
      const lines = [];
      for (const item of textContent.items || []) {
        if (!('str' in item)) continue;
        line += item.str;
        if (item.hasEOL) {
          lines.push(line.trimEnd());
          line = '';
        }
      }
      if (line.trim()) {
        lines.push(line.trimEnd());
      }
      const pageText = lines.join('\n').trim();
      if (pageText) {
        pages.push(pageText);
      }
    }
    return normalizeExtractedText(pages.join('\n\n'));
  } finally {
    try { await doc.destroy(); } catch { /* ignore */ }
  }
}

async function extractDocxText(bytes) {
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const result = await mammoth.extractRawText({ arrayBuffer });
  return normalizeExtractedText(result?.value || '');
}

async function extractTxtText(bytes) {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return normalizeExtractedText(decoder.decode(bytes));
}

/** Extract plain text from resume bytes given filename and optional mimeType. */
export async function extractResumeTextFromBytes(bytes, filename = '', mimeType = '') {
  if (!bytes || bytes.byteLength === 0) {
    return { text: '', kind: 'unknown', warning: 'Resume file is empty.' };
  }

  const resolvedMime = inferResumeMimeType(filename, mimeType);
  const lower = String(filename || '').toLowerCase();

  let kind = 'txt';
  if (lower.endsWith('.pdf') || resolvedMime === 'application/pdf') {
    kind = 'pdf';
  } else if (
    lower.endsWith('.docx') ||
    resolvedMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    kind = 'docx';
  }

  let text = '';
  if (kind === 'pdf') {
    text = await extractPdfText(bytes);
  } else if (kind === 'docx') {
    text = await extractDocxText(bytes);
  } else {
    text = await extractTxtText(bytes);
  }

  let warning = '';
  if (!text) {
    warning =
      kind === 'pdf'
        ? 'No selectable text found in this PDF. It may be a scanned/image-only PDF.'
        : 'No readable text found in this resume file.';
  } else if (text.length < 80) {
    warning = 'Very little text was extracted from this resume; ATS keyword matching may be limited.';
  }

  return { text, kind, warning };
}

/** Extract plain text directly from a browser File or Blob object. */
export async function extractResumeTextFromFile(fileOrBlob, filenameOverride = '') {
  if (!fileOrBlob) throw new Error('No file provided.');
  const name = filenameOverride || fileOrBlob.name || 'resume.txt';
  const buf = await fileOrBlob.arrayBuffer();
  return extractResumeTextFromBytes(new Uint8Array(buf), name, fileOrBlob.type || '');
}

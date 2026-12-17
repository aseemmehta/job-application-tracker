/* Single-source Google Drive storage with two SQLite files (current + archive)
   and a silent local IndexedDB write-through cache for instant updates and token-expiry resilience. */
import { CLIENT_ID } from '../config.js';
import { now, uid } from './data.js';
import { closeDatabase, exportDatabase, mergeDatabases, openDatabase } from './db.js';

/** Thrown when the Google OAuth access token is missing or expired. */
export class NeedAuth extends Error {}

export const LS = {
  get: k => {
    try { return localStorage.getItem(k); } catch { return null; }
  },
  set: (k, v) => {
    try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ }
  },
};

const SS = {
  get: k => {
    try { return sessionStorage.getItem(k); } catch { return null; }
  },
  set: (k, v) => {
    try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* ignore */ }
  },
};

export const DRIVE_FILES = {
  current: 'application-tracker-current.sqlite',
  archive: 'application-tracker-archive.sqlite',
};

const API = 'https://www.googleapis.com/drive/v3/files';
const UP = 'https://www.googleapis.com/upload/drive/v3/files';
const ABOUT_API = 'https://www.googleapis.com/drive/v3/about?fields=storageQuota';
const SQLITE_MIME = 'application/x-sqlite3';

/* ---- Silent local write-through cache (IndexedDB) ---- */
const IDB_NAME = 'app-tracker-cache';
const IDB_STORE = 'sqlite-files';

function openCacheDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const SilentCache = {
  async get(slot) {
    try {
      const db = await openCacheDb();
      return await new Promise(resolve => {
        const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(slot);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  },

  async put(slot, entry) {
    try {
      const db = await openCacheDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(entry, slot);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      /* silent fallback if IndexedDB is blocked */
    }
  },

  async clearAll() {
    try {
      const db = await openCacheDb();
      await new Promise(resolve => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch {
      /* ignore */
    }
  },
};

/* ---- Google Drive binary SQLite backend ---- */
function fidKey(slot) {
  return `at-fid-${slot}`;
}

export const Drive = {
  cid: CLIENT_ID,
  tok: SS.get('at-tok') || '',
  exp: Number(SS.get('at-exp')) || 0,
  fids: {
    current: LS.get(fidKey('current')),
    archive: LS.get(fidKey('archive')),
  },
  seen: {
    current: '',
    archive: '',
  },
  sizes: {
    current: null,
    archive: null,
  },
  queues: {
    current: null,
    archive: null,
  },

  isConfigured() {
    return Boolean(this.cid);
  },

  hasActiveToken() {
    return Boolean(this.tok && now() < this.exp);
  },

  loadGis() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts) return resolve();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load Google sign-in. Check your connection and try again.'));
      document.head.appendChild(s);
    });
  },

  async signIn({ prompt = '' } = {}) {
    if (!this.cid) {
      throw new Error('Google sign-in is not configured in this build (VITE_GOOGLE_CLIENT_ID is missing).');
    }
    await this.loadGis();
    await new Promise((resolve, reject) => {
      window.google.accounts.oauth2
        .initTokenClient({
          client_id: this.cid,
          scope: 'https://www.googleapis.com/auth/drive.file',
          callback: res => {
            if (res.error) return reject(new Error(res.error));
            this.tok = res.access_token;
            this.exp = now() + (res.expires_in - 60) * 1000;
            SS.set('at-tok', this.tok);
            SS.set('at-exp', String(this.exp));
            resolve();
          },
          error_callback: err => reject(new Error(err.type || 'Google sign-in was cancelled.')),
        })
        .requestAccessToken({ prompt: prompt || (this.fids.current ? '' : 'consent') });
    });
  },

  async api(url, opts = {}) {
    if (!this.hasActiveToken()) {
      throw new NeedAuth('Session expired. Sign in with Google to continue.');
    }
    const res = await fetch(url, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + this.tok },
    });
    if (res.status === 401) {
      this.tok = '';
      this.exp = 0;
      SS.set('at-tok', null);
      SS.set('at-exp', null);
      throw new NeedAuth('Session expired. Sign in with Google to sync.');
    }
    if (!res.ok) {
      throw new Error(`Google Drive error (${res.status}).`);
    }
    return res;
  },

  async getFileMeta(fileId) {
    const res = await this.api(`${API}/${fileId}?fields=id,modifiedTime,size,trashed`);
    const meta = await res.json();
    if (meta.trashed) return null;
    return meta;
  },

  async findFile(slot) {
    const fileName = DRIVE_FILES[slot];
    if (this.fids[slot]) {
      try {
        const meta = await this.getFileMeta(this.fids[slot]);
        if (meta) {
          this.sizes[slot] = meta.size != null ? Number(meta.size) : this.sizes[slot];
          return meta;
        }
      } catch (e) {
        if (e instanceof NeedAuth) throw e;
      }
      this.fids[slot] = null;
      LS.set(fidKey(slot), null);
    }

    const q = encodeURIComponent(`name='${fileName}' and trashed=false`);
    const res = await this.api(`${API}?q=${q}&fields=files(id,modifiedTime,size)&orderBy=modifiedTime desc`);
    const data = await res.json();
    if (data.files && data.files[0]) {
      const meta = data.files[0];
      this.fids[slot] = meta.id;
      LS.set(fidKey(slot), meta.id);
      this.sizes[slot] = meta.size != null ? Number(meta.size) : null;
      return meta;
    }
    return null;
  },

  async downloadBytes(fileId) {
    const res = await this.api(`${API}/${fileId}?alt=media`);
    return new Uint8Array(await res.arrayBuffer());
  },

  async createFile(slot, bytes) {
    const fileName = DRIVE_FILES[slot];
    const boundary = 'at_' + uid();
    const metadata = JSON.stringify({ name: fileName, mimeType: SQLITE_MIME });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
      metadata,
      `\r\n--${boundary}\r\nContent-Type: ${SQLITE_MIME}\r\n\r\n`,
      bytes,
      `\r\n--${boundary}--\r\n`,
    ]);

    const res = await this.api(`${UP}?uploadType=multipart&fields=id,modifiedTime,size`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    const created = await res.json();
    this.fids[slot] = created.id;
    LS.set(fidKey(slot), created.id);
    this.seen[slot] = created.modifiedTime || '';
    this.sizes[slot] = created.size != null ? Number(created.size) : bytes.byteLength;
    return created;
  },

  async patchBytes(slot, bytes) {
    const res = await this.api(`${UP}/${this.fids[slot]}?uploadType=media&fields=modifiedTime,size`, {
      method: 'PATCH',
      headers: { 'Content-Type': SQLITE_MIME },
      body: new Blob([bytes], { type: SQLITE_MIME }),
    });
    const updated = await res.json();
    this.seen[slot] = updated.modifiedTime || '';
    this.sizes[slot] = updated.size != null ? Number(updated.size) : bytes.byteLength;
    return updated;
  },

  /** Fast local-only hydration from IndexedDB cache for short refreshes. Returns Database or null. */
  async loadSlotFromCache(slot) {
    const cached = await SilentCache.get(slot);
    if (!cached || !cached.bytes || cached.bytes.byteLength === 0) return null;
    try {
      const db = await openDatabase(cached.bytes);
      this.sizes[slot] = cached.bytes.byteLength;
      if (cached.seenModifiedTime) {
        this.seen[slot] = cached.seenModifiedTime;
      }
      return db;
    } catch {
      return null;
    }
  },

  /** Load a SQLite slot ('current' or 'archive') from Google Drive, reconciling any unsynced silent cache. */
  async loadSlot(slot, { createIfMissing = true } = {}) {
    const cached = await SilentCache.get(slot);
    const meta = await this.findFile(slot);

    if (meta) {
      const remoteBytes = await this.downloadBytes(meta.id);
      const db = await openDatabase(remoteBytes);

      if (cached && cached.dirty && cached.bytes && cached.bytes.byteLength > 0) {
        const localDb = await openDatabase(cached.bytes);
        try {
          mergeDatabases(db, localDb);
        } finally {
          closeDatabase(localDb);
        }
        const mergedBytes = exportDatabase(db);
        const updated = await this.patchBytes(slot, mergedBytes);
        await SilentCache.put(slot, {
          bytes: mergedBytes,
          dirty: false,
          seenModifiedTime: updated.modifiedTime || meta.modifiedTime || '',
          updatedAt: now(),
        });
        return { db, exists: true, size: this.sizes[slot] };
      }

      this.seen[slot] = meta.modifiedTime || '';
      this.sizes[slot] = meta.size != null ? Number(meta.size) : remoteBytes.byteLength;
      await SilentCache.put(slot, {
        bytes: remoteBytes,
        dirty: false,
        seenModifiedTime: this.seen[slot],
        updatedAt: now(),
      });
      return { db, exists: true, size: this.sizes[slot] };
    }

    // Remote file does not exist yet
    if (!createIfMissing && !(cached && cached.dirty)) {
      const emptyDb = await openDatabase(null);
      this.sizes[slot] = 0;
      return { db: emptyDb, exists: false, size: 0 };
    }

    const db = await openDatabase(cached && cached.bytes ? cached.bytes : null);
    const bytes = exportDatabase(db);
    const created = await this.createFile(slot, bytes);
    await SilentCache.put(slot, {
      bytes,
      dirty: false,
      seenModifiedTime: created.modifiedTime || '',
      updatedAt: now(),
    });
    return { db, exists: true, size: this.sizes[slot] };
  },

  /** Write-through: saves bytes to silent cache immediately, then pushes to Google Drive in serial order. */
  saveSlot(slot, getDb, onMergedDb) {
    const snapshot = exportDatabase(getDb());
    this.sizes[slot] = snapshot.byteLength;

    const job = async () => {
      await SilentCache.put(slot, {
        bytes: snapshot,
        dirty: true,
        seenModifiedTime: this.seen[slot] || '',
        updatedAt: now(),
      });

      let bytesToUpload = exportDatabase(getDb());
      const meta = await this.findFile(slot);

      if (!meta) {
        const created = await this.createFile(slot, bytesToUpload);
        await SilentCache.put(slot, {
          bytes: bytesToUpload,
          dirty: false,
          seenModifiedTime: created.modifiedTime || '',
          updatedAt: now(),
        });
        return;
      }

      // If another device wrote to Drive since our last sync, merge before writing
      if (this.seen[slot] && meta.modifiedTime && meta.modifiedTime !== this.seen[slot]) {
        const remoteBytes = await this.downloadBytes(meta.id);
        const remoteDb = await openDatabase(remoteBytes);
        try {
          mergeDatabases(getDb(), remoteDb);
        } finally {
          closeDatabase(remoteDb);
        }
        bytesToUpload = exportDatabase(getDb());
        if (onMergedDb) onMergedDb();
      }

      const updated = await this.patchBytes(slot, bytesToUpload);
      await SilentCache.put(slot, {
        bytes: bytesToUpload,
        dirty: false,
        seenModifiedTime: updated.modifiedTime || '',
        updatedAt: now(),
      });
    };

    const next = (this.queues[slot] || Promise.resolve()).catch(() => {}).then(job);
    this.queues[slot] = next;
    return next;
  },

  /** Pull newer Drive bytes for a slot if modified remotely. Returns updated Database or null. */
  async pullIfChanged(slot, currentDb) {
    const meta = await this.findFile(slot);
    if (!meta || (this.seen[slot] && meta.modifiedTime === this.seen[slot])) {
      return null;
    }
    const remoteBytes = await this.downloadBytes(meta.id);
    const remoteDb = await openDatabase(remoteBytes);
    const cached = await SilentCache.get(slot);
    if (cached && cached.dirty && currentDb) {
      mergeDatabases(remoteDb, currentDb);
      const mergedBytes = exportDatabase(remoteDb);
      const updated = await this.patchBytes(slot, mergedBytes);
      await SilentCache.put(slot, {
        bytes: mergedBytes,
        dirty: false,
        seenModifiedTime: updated.modifiedTime || '',
        updatedAt: now(),
      });
      return remoteDb;
    }
    this.seen[slot] = meta.modifiedTime || '';
    this.sizes[slot] = meta.size != null ? Number(meta.size) : remoteBytes.byteLength;
    await SilentCache.put(slot, {
      bytes: remoteBytes,
      dirty: false,
      seenModifiedTime: this.seen[slot],
      updatedAt: now(),
    });
    return remoteDb;
  },

  /** Fetch user's total Google storage quota + Drive file sizes for Settings. */
  async getStorageInfo() {
    const res = await this.api(ABOUT_API);
    const about = await res.json();
    const q = about.storageQuota || {};

    let archiveSize = this.sizes.archive;
    if (archiveSize == null) {
      try {
        const archiveMeta = await this.findFile('archive');
        archiveSize = archiveMeta && archiveMeta.size != null ? Number(archiveMeta.size) : 0;
      } catch {
        archiveSize = null;
      }
    }

    return {
      usage: q.usage != null ? Number(q.usage) : null,
      usageInDrive: q.usageInDrive != null ? Number(q.usageInDrive) : null,
      limit: q.limit != null ? Number(q.limit) : null,
      currentFileSize: this.sizes.current,
      archiveFileSize: archiveSize,
    };
  },

  /** Sign out, revoke token, and wipe silent local cache so shared devices stay clean. */
  async signOut() {
    const token = this.tok;
    this.tok = '';
    this.exp = 0;
    SS.set('at-tok', null);
    SS.set('at-exp', null);
    this.seen = { current: '', archive: '' };
    this.sizes = { current: null, archive: null };
    this.fids = { current: null, archive: null };
    LS.set(fidKey('current'), null);
    LS.set(fidKey('archive'), null);
    await SilentCache.clearAll();
    if (token && window.google?.accounts?.oauth2?.revoke) {
      try { window.google.accounts.oauth2.revoke(token, () => {}); } catch { /* ignore */ }
    }
  },
};
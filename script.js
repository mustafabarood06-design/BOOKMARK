// Personal Bookmarks manager with isolated per-email localStorage workspaces,
// strict validation against null/corrupt data, legacy migration, and cross-tab sync.
const LEGACY_STORAGE_KEY = 'personal_bookmarks_v1';
const ACCOUNTS_STORAGE_KEY = 'personal_bookmarks_accounts_v1';
const ACTIVE_ACCOUNT_KEY = 'personal_bookmarks_active_account_v1';
const MIGRATION_FLAG_KEY = 'personal_bookmarks_v2_migrated';
const DEFAULT_ACCOUNT_ID = '';
const BOOKMARK_KEY_PREFIX = 'personal_bookmarks_v2:';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned || !EMAIL_PATTERN.test(cleaned)) return null;
  return cleaned;
}

function normalizeAccountId(value) {
  if (value === DEFAULT_ACCOUNT_ID || value === null || value === undefined) {
    return DEFAULT_ACCOUNT_ID;
  }
  return normalizeEmail(value);
}

function bookmarkKeyForAccount(accountId) {
  const normalized = normalizeAccountId(accountId);
  if (!normalized) return BOOKMARK_KEY_PREFIX + 'guest';
  return BOOKMARK_KEY_PREFIX + 'email:' + encodeURIComponent(normalized);
}

function accountDisplayLabel(accountId) {
  return accountId ? accountId : 'Default (Local)';
}

function normalizeUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Allow bare localhost[:port] without mistaking "localhost:" for a URL scheme
  const isBareLocalhost = /^localhost(?::\d+)?(?:[/?#]|$)/i.test(trimmed);
  const schemeMatch = isBareLocalhost ? null : trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  let candidate = trimmed;
  if (isBareLocalhost) {
    candidate = 'http://' + trimmed;
  } else if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return null;
    }
  } else {
    candidate = 'https://' + trimmed;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || /\s/.test(parsed.hostname)) return null;
    if (!schemeMatch) {
      const host = parsed.hostname.toLowerCase();
      const isValidBareHost =
        host === 'localhost' ||
        host.includes('.') ||
        host.startsWith('[');
      if (!isValidBareHost) return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function cryptoRandomId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'b_' + crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    return 'b_' + ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c =>
      (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)
    );
  }
  return 'b_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

function sanitizeBookmark(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const url = normalizeUrl(item.url);
  if (!url) return null;

  const id = (typeof item.id === 'string' && item.id.trim())
    ? item.id.trim()
    : cryptoRandomId();

  const title = (typeof item.title === 'string' && item.title.trim())
    ? item.title.trim()
    : url;

  let created = Date.now();
  if (typeof item.created === 'number' && Number.isFinite(item.created)) {
    created = item.created;
  } else if (typeof item.created === 'string' && item.created.trim()) {
    const parsedCreated = Number(item.created);
    if (Number.isFinite(parsedCreated)) created = parsedCreated;
  }

  return { id, title, url, created };
}

function sanitizeBookmarksArray(items) {
  if (!Array.isArray(items)) {
    return { bookmarks: [], dropped: 0, valid: false };
  }
  const seenIds = new Set();
  const bookmarks = [];
  let dropped = 0;

  for (const rawItem of items) {
    const clean = sanitizeBookmark(rawItem);
    if (!clean) {
      dropped += 1;
      continue;
    }
    if (seenIds.has(clean.id)) {
      dropped += 1;
      continue;
    }
    seenIds.add(clean.id);
    bookmarks.push(clean);
  }

  bookmarks.sort((a, b) => b.created - a.created);
  return { bookmarks, dropped, valid: true };
}

function parseBookmarksJson(raw) {
  if (raw === null || raw === undefined || raw === '') {
    return { bookmarks: [], dropped: 0, corrupted: false, warning: null };
  }
  if (typeof raw !== 'string') {
    return {
      bookmarks: [],
      dropped: 0,
      corrupted: true,
      warning: 'Stored bookmark data was in an unexpected format and was safely reset to empty.'
    };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return {
        bookmarks: [],
        dropped: 0,
        corrupted: true,
        warning: 'Stored bookmark data was invalid (for example, null instead of a list). It was backed up before any new save.'
      };
    }
    const { bookmarks, dropped } = sanitizeBookmarksArray(parsed);
    const warning = dropped > 0
      ? `Skipped ${dropped} invalid or duplicate bookmark entr${dropped === 1 ? 'y' : 'ies'} while loading.`
      : null;
    return { bookmarks, dropped, corrupted: false, warning };
  } catch {
    return {
      bookmarks: [],
      dropped: 0,
      corrupted: true,
      warning: 'Stored bookmark data was corrupted JSON. It was backed up before any new save.'
    };
  }
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    }
  };
}

function createSafeStorage() {
  try {
    const candidate = typeof window !== 'undefined' ? window.localStorage : null;
    if (!candidate) {
      return {
        storage: createMemoryStorage(),
        persistent: false,
        reason: 'Browser localStorage is not available; changes will only last until this tab closes.'
      };
    }
    const probeKey = '__bookmark_storage_probe__';
    candidate.setItem(probeKey, '1');
    const check = candidate.getItem(probeKey);
    candidate.removeItem(probeKey);
    if (check !== '1') {
      throw new Error('Storage probe read mismatch');
    }
    return { storage: candidate, persistent: true, reason: null };
  } catch (err) {
    return {
      storage: createMemoryStorage(),
      persistent: false,
      reason: `Browser storage is blocked or full (${err && err.message ? err.message : 'unavailable'}). Export JSON to keep your bookmarks.`
    };
  }
}

function createBookmarkStore(storage) {
  function readAccounts() {
    try {
      const raw = storage.getItem(ACCOUNTS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const unique = [];
      const seen = new Set();
      for (const entry of parsed) {
        const email = normalizeEmail(entry);
        if (email && !seen.has(email)) {
          seen.add(email);
          unique.push(email);
        }
      }
      return unique;
    } catch {
      return [];
    }
  }

  function writeAccounts(list) {
    const clean = [];
    const seen = new Set();
    for (const entry of Array.isArray(list) ? list : []) {
      const email = normalizeEmail(entry);
      if (email && !seen.has(email)) {
        seen.add(email);
        clean.push(email);
      }
    }
    try {
      storage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(clean));
      return { ok: true, accounts: clean };
    } catch (err) {
      return { ok: false, accounts: clean, error: err && err.message ? err.message : String(err) };
    }
  }

  function ensureAccountRegistered(accountId) {
    const normalized = normalizeAccountId(accountId);
    if (!normalized) return { ok: true, accounts: readAccounts() };
    const accounts = readAccounts();
    if (accounts.includes(normalized)) return { ok: true, accounts };
    accounts.push(normalized);
    accounts.sort();
    return writeAccounts(accounts);
  }

  function readActiveAccount() {
    try {
      const raw = storage.getItem(ACTIVE_ACCOUNT_KEY);
      if (!raw) return DEFAULT_ACCOUNT_ID;
      const email = normalizeEmail(raw);
      return email || DEFAULT_ACCOUNT_ID;
    } catch {
      return DEFAULT_ACCOUNT_ID;
    }
  }

  function writeActiveAccount(accountId) {
    const normalized = normalizeAccountId(accountId);
    if (normalized === null) {
      return { ok: false, error: 'Please enter a valid email address.' };
    }
    try {
      if (!normalized) {
        storage.removeItem(ACTIVE_ACCOUNT_KEY);
      } else {
        storage.setItem(ACTIVE_ACCOUNT_KEY, normalized);
      }
      return { ok: true, accountId: normalized };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function readBookmarks(accountId) {
    const key = bookmarkKeyForAccount(accountId);
    try {
      const raw = storage.getItem(key);
      return parseBookmarksJson(raw);
    } catch (err) {
      return {
        bookmarks: [],
        dropped: 0,
        corrupted: false,
        warning: `Failed to read bookmarks from storage: ${err && err.message ? err.message : String(err)}`
      };
    }
  }

  function backupCorruptRawIfNeeded(key) {
    try {
      const raw = storage.getItem(key);
      if (raw === null || raw === '') return;
      const check = parseBookmarksJson(raw);
      if (check.corrupted) {
        storage.setItem(key + ':corrupt_backup', raw);
      }
    } catch {
      // Ignore backup failure; primary save error will be surfaced.
    }
  }

  function writeBookmarks(accountId, list) {
    const key = bookmarkKeyForAccount(accountId);
    const { bookmarks } = sanitizeBookmarksArray(Array.isArray(list) ? list : []);
    backupCorruptRawIfNeeded(key);
    try {
      storage.setItem(key, JSON.stringify(bookmarks));
      return { ok: true, bookmarks };
    } catch (err) {
      return {
        ok: false,
        bookmarks,
        error: err && err.message ? err.message : String(err)
      };
    }
  }

  function migrateLegacyBookmarks() {
    try {
      if (storage.getItem(MIGRATION_FLAG_KEY) === '1') {
        return { migrated: false, count: 0 };
      }
      const guestKey = bookmarkKeyForAccount(DEFAULT_ACCOUNT_ID);
      const legacyRaw = storage.getItem(LEGACY_STORAGE_KEY);
      if (legacyRaw !== null && legacyRaw !== '') {
        const parsedLegacy = parseBookmarksJson(legacyRaw);
        const existingGuestRaw = storage.getItem(guestKey);
        if ((existingGuestRaw === null || existingGuestRaw === '') && parsedLegacy.bookmarks.length > 0) {
          const saved = writeBookmarks(DEFAULT_ACCOUNT_ID, parsedLegacy.bookmarks);
          if (!saved.ok) {
            return { migrated: false, count: 0, error: saved.error };
          }
          storage.setItem(MIGRATION_FLAG_KEY, '1');
          return { migrated: true, count: parsedLegacy.bookmarks.length };
        }
      }
      storage.setItem(MIGRATION_FLAG_KEY, '1');
      return { migrated: false, count: 0 };
    } catch (err) {
      return { migrated: false, count: 0, error: err && err.message ? err.message : String(err) };
    }
  }

  function removeAccount(accountId) {
    const normalized = normalizeEmail(accountId);
    if (!normalized) return { ok: false, error: 'Cannot remove the default local workspace.' };
    try {
      storage.removeItem(bookmarkKeyForAccount(normalized));
      const nextAccounts = readAccounts().filter(email => email !== normalized);
      const accountsResult = writeAccounts(nextAccounts);
      if (!accountsResult.ok) return accountsResult;
      if (readActiveAccount() === normalized) {
        writeActiveAccount(DEFAULT_ACCOUNT_ID);
      }
      return { ok: true, accounts: accountsResult.accounts };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function mergeBookmarksIntoAccount(accountId, incomingArray) {
    const current = readBookmarks(accountId).bookmarks;
    const existingIds = new Set(current.map(b => b.id));
    let imported = 0;
    let skipped = 0;
    const additions = [];

    if (!Array.isArray(incomingArray)) {
      return { ok: false, error: 'Expected an array of bookmarks.' };
    }

    for (const rawItem of incomingArray) {
      const clean = sanitizeBookmark(rawItem);
      if (!clean || existingIds.has(clean.id)) {
        skipped += 1;
        continue;
      }
      existingIds.add(clean.id);
      additions.push(clean);
      imported += 1;
    }

    const merged = current.concat(additions);
    merged.sort((a, b) => b.created - a.created);
    const saved = writeBookmarks(accountId, merged);
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, bookmarks: saved.bookmarks, imported, skipped };
  }

  function exportAllAccounts() {
    const accountsObj = {};
    const guestBookmarks = readBookmarks(DEFAULT_ACCOUNT_ID).bookmarks;
    if (guestBookmarks.length > 0) {
      accountsObj.__default__ = guestBookmarks;
    }
    for (const email of readAccounts()) {
      accountsObj[email] = readBookmarks(email).bookmarks;
    }
    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      accounts: accountsObj
    };
  }

  function importMultiAccountBackup(data, activeAccountId) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.accounts || typeof data.accounts !== 'object' || Array.isArray(data.accounts)) {
      return { ok: false, error: 'Invalid backup format.' };
    }
    let totalImported = 0;
    let totalSkipped = 0;
    let accountsTouched = 0;

    for (const key of Object.keys(data.accounts)) {
      const list = data.accounts[key];
      if (!Array.isArray(list)) {
        totalSkipped += 1;
        continue;
      }
      let targetAccount = null;
      if (key === '__default__' || key === DEFAULT_ACCOUNT_ID) {
        targetAccount = DEFAULT_ACCOUNT_ID;
      } else {
        targetAccount = normalizeEmail(key);
      }
      if (targetAccount === null) {
        totalSkipped += list.length;
        continue;
      }
      if (targetAccount) {
        const reg = ensureAccountRegistered(targetAccount);
        if (!reg.ok) return { ok: false, error: reg.error };
      }
      const res = mergeBookmarksIntoAccount(targetAccount, list);
      if (!res.ok) return res;
      totalImported += res.imported;
      totalSkipped += res.skipped;
      accountsTouched += 1;
    }

    return {
      ok: true,
      imported: totalImported,
      skipped: totalSkipped,
      accountsTouched,
      activeBookmarks: readBookmarks(activeAccountId).bookmarks
    };
  }

  return {
    readAccounts,
    writeAccounts,
    ensureAccountRegistered,
    readActiveAccount,
    writeActiveAccount,
    readBookmarks,
    writeBookmarks,
    migrateLegacyBookmarks,
    removeAccount,
    mergeBookmarksIntoAccount,
    exportAllAccounts,
    importMultiAccountBackup
  };
}

function getSafeFilenamePart(accountId) {
  if (!accountId) return 'default';
  return accountId.replace(/[^a-z0-9._-]+/gi, '_');
}

function initApp() {
  const safe = createSafeStorage();
  const store = createBookmarkStore(safe.storage);

  const accountForm = document.getElementById('account-form');
  const accountEmailInput = document.getElementById('account-email');
  const accountSelect = document.getElementById('account-select');
  const activeAccountLabel = document.getElementById('active-account-label');
  const removeAccountBtn = document.getElementById('remove-account-btn');
  const bookmarkCountEl = document.getElementById('bookmark-count');
  const statusBanner = document.getElementById('status-banner');
  const storageStatusEl = document.getElementById('storage-status');

  const form = document.getElementById('bookmark-form');
  const titleInput = document.getElementById('title');
  const urlInput = document.getElementById('url');
  const bookmarksEl = document.getElementById('bookmarks');
  const saveBtn = document.getElementById('save-btn');
  const cancelEdit = document.getElementById('cancel-edit');
  const exportBtn = document.getElementById('export');
  const exportAllBtn = document.getElementById('export-all');
  const importFile = document.getElementById('import-file');
  const clearAll = document.getElementById('clear-all');
  const search = document.getElementById('search');
  const idField = document.getElementById('bookmark-id');

  let statusTimer = null;
  let currentAccount = DEFAULT_ACCOUNT_ID;
  let bookmarks = [];

  function showStatus(message, level = 'info', autoHideMs = 0) {
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    if (!message) {
      statusBanner.hidden = true;
      statusBanner.textContent = '';
      delete statusBanner.dataset.level;
      return;
    }
    statusBanner.hidden = false;
    statusBanner.dataset.level = level;
    statusBanner.textContent = message;
    if (autoHideMs > 0) {
      statusTimer = setTimeout(() => {
        statusBanner.hidden = true;
        statusBanner.textContent = '';
      }, autoHideMs);
    }
  }

  function updateStorageStatus(detail, level = 'ok') {
    if (!safe.persistent) {
      storageStatusEl.dataset.level = 'error';
      storageStatusEl.textContent = 'Storage warning: localStorage unavailable (using temporary memory only).';
      return;
    }
    storageStatusEl.dataset.level = level;
    storageStatusEl.textContent = detail;
  }

  function resetEditState() {
    idField.value = '';
    titleInput.value = '';
    urlInput.value = '';
    saveBtn.textContent = 'Add Bookmark';
    cancelEdit.style.display = 'none';
  }

  function refreshAccountControls() {
    const accounts = store.readAccounts();
    const guestHasItems = store.readBookmarks(DEFAULT_ACCOUNT_ID).bookmarks.length > 0;
    activeAccountLabel.textContent = accountDisplayLabel(currentAccount);
    removeAccountBtn.style.display = currentAccount ? 'inline-block' : 'none';

    accountSelect.innerHTML = '';
    if (!currentAccount || guestHasItems || accounts.length === 0) {
      const defOpt = document.createElement('option');
      defOpt.value = DEFAULT_ACCOUNT_ID;
      defOpt.textContent = guestHasItems ? 'Default (Local) — has saved links' : 'Default (Local)';
      accountSelect.appendChild(defOpt);
    }

    for (const email of accounts) {
      const opt = document.createElement('option');
      opt.value = email;
      opt.textContent = email;
      accountSelect.appendChild(opt);
    }

    accountSelect.value = currentAccount;
  }

  function loadCurrentAccount(options = {}) {
    const result = store.readBookmarks(currentAccount);
    bookmarks = result.bookmarks;
    if (result.warning) {
      showStatus(result.warning, 'warning');
    } else if (!options.preserveStatus && !safe.persistent) {
      showStatus(safe.reason, 'error');
    }
    refreshAccountControls();
    render();
  }

  function switchAccount(nextAccountId, statusMessage) {
    const normalized = normalizeAccountId(nextAccountId);
    if (normalized === null) {
      showStatus('Please enter a valid email address (for example, name@example.com).', 'error');
      accountEmailInput.focus();
      return;
    }

    if (normalized) {
      const reg = store.ensureAccountRegistered(normalized);
      if (!reg.ok) {
        showStatus('Could not save account list: ' + reg.error, 'error');
        return;
      }
    }

    const activeSaved = store.writeActiveAccount(normalized);
    if (!activeSaved.ok) {
      showStatus('Could not save active account selection: ' + activeSaved.error, 'error');
      return;
    }

    currentAccount = normalized;
    resetEditState();
    search.value = '';
    loadCurrentAccount({ preserveStatus: true });
    showStatus(
      statusMessage || `Opened ${accountDisplayLabel(currentAccount)} (${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'}).`,
      'success',
      3500
    );
  }

  function render() {
    const filter = search.value.trim().toLowerCase();
    bookmarksEl.innerHTML = '';

    const items = filter
      ? bookmarks.filter(b => `${b.title} ${b.url}`.toLowerCase().includes(filter))
      : bookmarks;

    if (filter) {
      bookmarkCountEl.textContent = `${items.length} of ${bookmarks.length} shown`;
    } else {
      bookmarkCountEl.textContent = `${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'}`;
    }

    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = filter
        ? `No bookmarks match "${search.value.trim()}" in ${accountDisplayLabel(currentAccount)}.`
        : `No bookmarks yet for ${accountDisplayLabel(currentAccount)}. Add one using the form above.`;
      bookmarksEl.appendChild(empty);
      return;
    }

    for (const b of items) {
      const card = document.createElement('article');
      card.className = 'card';

      const top = document.createElement('div');
      top.className = 'top';

      const fav = document.createElement('div');
      fav.className = 'favicon';
      const fallbackLetter = (b.title || b.url || '?').trim().charAt(0).toUpperCase() || '?';
      const img = document.createElement('img');
      img.src = 'https://s2.googleusercontent.com/s2/favicons?domain_url=' + encodeURIComponent(b.url);
      img.alt = '';
      img.width = 20;
      img.height = 20;
      img.addEventListener('error', () => {
        fav.textContent = fallbackLetter;
      });
      fav.appendChild(img);

      const textWrap = document.createElement('div');
      textWrap.className = 'top-text';
      const titleEl = document.createElement('h3');
      titleEl.textContent = b.title || b.url;
      const urlEl = document.createElement('p');
      urlEl.textContent = b.url;
      textWrap.appendChild(titleEl);
      textWrap.appendChild(urlEl);

      top.appendChild(fav);
      top.appendChild(textWrap);

      const meta = document.createElement('div');
      meta.className = 'meta';

      const linkBtn = document.createElement('a');
      linkBtn.className = 'btn';
      linkBtn.textContent = 'Open';
      linkBtn.href = b.url;
      linkBtn.target = '_blank';
      linkBtn.rel = 'noopener noreferrer';

      const actions = document.createElement('div');
      actions.className = 'actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn';
      editBtn.textContent = 'Edit';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger';
      delBtn.textContent = 'Delete';

      editBtn.addEventListener('click', () => {
        idField.value = b.id;
        titleInput.value = b.title;
        urlInput.value = b.url;
        saveBtn.textContent = 'Update Bookmark';
        cancelEdit.style.display = 'inline-block';
        titleInput.focus();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });

      delBtn.addEventListener('click', () => {
        if (!confirm(`Delete bookmark "${b.title}" from ${accountDisplayLabel(currentAccount)}?`)) return;
        // Re-read latest list so simultaneous tabs on the same account never clobber each other
        const latest = store.readBookmarks(currentAccount).bookmarks;
        const updated = latest.filter(x => x.id !== b.id);
        const saved = store.writeBookmarks(currentAccount, updated);
        if (!saved.ok) {
          showStatus('Could not delete bookmark: ' + saved.error, 'error');
          updateStorageStatus('Save failed — check browser storage.', 'error');
          return;
        }
        bookmarks = saved.bookmarks;
        if (idField.value === b.id) {
          resetEditState();
        }
        refreshAccountControls();
        render();
        updateStorageStatus(`Saved to browser at ${new Date().toLocaleTimeString()}.`);
        showStatus(`Deleted "${b.title}".`, 'info', 2500);
      });

      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      meta.appendChild(linkBtn);
      meta.appendChild(actions);

      card.appendChild(top);
      card.appendChild(meta);
      bookmarksEl.appendChild(card);
    }
  }

  function downloadJson(payload, filename) {
    const data = JSON.stringify(payload, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // Event listeners
  accountForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = normalizeEmail(accountEmailInput.value);
    if (!email) {
      showStatus('Please enter a valid email address (for example, alice@example.com).', 'error');
      accountEmailInput.focus();
      return;
    }
    accountEmailInput.value = '';
    switchAccount(email);
  });

  accountSelect.addEventListener('change', () => {
    switchAccount(accountSelect.value);
  });

  removeAccountBtn.addEventListener('click', () => {
    if (!currentAccount) return;
    const count = bookmarks.length;
    const msg = `Remove "${currentAccount}" and delete its ${count} bookmark${count === 1 ? '' : 's'} from this browser? Other email accounts will not be affected.`;
    if (!confirm(msg)) return;
    const removedEmail = currentAccount;
    const res = store.removeAccount(removedEmail);
    if (!res.ok) {
      showStatus('Could not remove account: ' + res.error, 'error');
      return;
    }
    currentAccount = DEFAULT_ACCOUNT_ID;
    store.writeActiveAccount(DEFAULT_ACCOUNT_ID);
    resetEditState();
    search.value = '';
    loadCurrentAccount({ preserveStatus: true });
    showStatus(`Removed account ${removedEmail}. Other accounts remain intact.`, 'info', 4000);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = titleInput.value.trim();
    const rawUrl = urlInput.value.trim();
    if (!title) {
      showStatus('Please enter a bookmark title.', 'error');
      titleInput.focus();
      return;
    }
    const url = normalizeUrl(rawUrl);
    if (!url) {
      showStatus('Please enter a valid http:// or https:// URL (for example, example.com or https://example.com).', 'error');
      urlInput.focus();
      return;
    }

    const latest = store.readBookmarks(currentAccount).bookmarks;
    const editingId = idField.value;
    let updated;
    let message;

    if (editingId) {
      const exists = latest.some(b => b.id === editingId);
      if (!exists) {
        resetEditState();
        bookmarks = latest;
        render();
        showStatus('That bookmark was deleted in another tab. Nothing was updated.', 'warning');
        return;
      }
      updated = latest.map(b => b.id === editingId ? { ...b, title, url } : b);
      message = `Updated "${title}" in ${accountDisplayLabel(currentAccount)}.`;
    } else {
      updated = latest.concat({ id: cryptoRandomId(), title, url, created: Date.now() });
      message = `Saved "${title}" to ${accountDisplayLabel(currentAccount)}.`;
    }

    const saved = store.writeBookmarks(currentAccount, updated);
    if (!saved.ok) {
      showStatus('Failed to save bookmark: ' + saved.error + ' Try exporting your bookmarks.', 'error');
      updateStorageStatus('Save failed — browser storage may be full or blocked.', 'error');
      return;
    }

    bookmarks = saved.bookmarks;
    resetEditState();
    refreshAccountControls();
    render();
    updateStorageStatus(`Saved to browser at ${new Date().toLocaleTimeString()}.`);
    showStatus(message, 'success', 3000);
    titleInput.focus();
  });

  cancelEdit.addEventListener('click', () => {
    resetEditState();
    showStatus('', 'info');
  });

  exportBtn.addEventListener('click', () => {
    const filename = `bookmarks-${getSafeFilenamePart(currentAccount)}.json`;
    downloadJson(bookmarks, filename);
    showStatus(`Exported ${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'} to ${filename}.`, 'success', 3000);
  });

  exportAllBtn.addEventListener('click', () => {
    const payload = store.exportAllAccounts();
    const filename = 'bookmarks-all-accounts.json';
    downloadJson(payload, filename);
    const count = Object.keys(payload.accounts).length;
    showStatus(`Exported ${count} account workspace${count === 1 ? '' : 's'} to ${filename}.`, 'success', 3000);
  });

  importFile.addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        if (Array.isArray(data)) {
          const res = store.mergeBookmarksIntoAccount(currentAccount, data);
          if (!res.ok) {
            showStatus('Import failed: ' + res.error, 'error');
            return;
          }
          bookmarks = res.bookmarks;
          refreshAccountControls();
          render();
          updateStorageStatus(`Saved to browser at ${new Date().toLocaleTimeString()}.`);
          showStatus(
            `Imported ${res.imported} bookmark${res.imported === 1 ? '' : 's'} into ${accountDisplayLabel(currentAccount)}` +
              (res.skipped ? ` (skipped ${res.skipped} invalid or duplicate).` : '.'),
            res.skipped ? 'warning' : 'success',
            4500
          );
        } else if (data && typeof data === 'object' && data.accounts && typeof data.accounts === 'object' && !Array.isArray(data.accounts)) {
          const res = store.importMultiAccountBackup(data, currentAccount);
          if (!res.ok) {
            showStatus('Import failed: ' + res.error, 'error');
            return;
          }
          bookmarks = res.activeBookmarks;
          refreshAccountControls();
          render();
          updateStorageStatus(`Saved to browser at ${new Date().toLocaleTimeString()}.`);
          showStatus(
            `Restored ${res.imported} bookmark${res.imported === 1 ? '' : 's'} across ${res.accountsTouched} workspace${res.accountsTouched === 1 ? '' : 's'}` +
              (res.skipped ? ` (skipped ${res.skipped} invalid or duplicate).` : '.'),
            res.skipped ? 'warning' : 'success',
            5000
          );
        } else {
          showStatus('Invalid file format — expected a bookmark array or multi-account backup JSON.', 'error');
        }
      } catch (err) {
        showStatus('Failed to import JSON: ' + (err && err.message ? err.message : String(err)), 'error');
      }
    };
    reader.readAsText(f);
    e.target.value = '';
  });

  clearAll.addEventListener('click', () => {
    if (!confirm(`Clear all bookmarks in ${accountDisplayLabel(currentAccount)}? Other accounts will not be affected.`)) return;
    const saved = store.writeBookmarks(currentAccount, []);
    if (!saved.ok) {
      showStatus('Failed to clear bookmarks: ' + saved.error, 'error');
      return;
    }
    bookmarks = [];
    resetEditState();
    refreshAccountControls();
    render();
    updateStorageStatus(`Cleared ${accountDisplayLabel(currentAccount)} at ${new Date().toLocaleTimeString()}.`);
    showStatus(`Cleared all bookmarks in ${accountDisplayLabel(currentAccount)}.`, 'info', 3000);
  });

  search.addEventListener('input', () => {
    render();
  });

  // Sync changes from other open tabs without mixing accounts
  window.addEventListener('storage', (e) => {
    if (!e || e.key === null) {
      // Storage was cleared in another tab
      loadCurrentAccount({ preserveStatus: true });
      showStatus('Browser storage was cleared in another tab.', 'warning');
      return;
    }
    if (e.key === ACCOUNTS_STORAGE_KEY) {
      const accounts = store.readAccounts();
      if (currentAccount && !accounts.includes(currentAccount)) {
        const removedEmail = currentAccount;
        currentAccount = DEFAULT_ACCOUNT_ID;
        resetEditState();
        search.value = '';
        loadCurrentAccount({ preserveStatus: true });
        showStatus(`Account ${removedEmail} was removed in another tab.`, 'warning');
        return;
      }
      refreshAccountControls();
      return;
    }
    if (e.key === bookmarkKeyForAccount(currentAccount)) {
      const prevEditId = idField.value;
      loadCurrentAccount({ preserveStatus: true });
      if (prevEditId && !bookmarks.some(b => b.id === prevEditId)) {
        resetEditState();
        showStatus('The bookmark you were editing was removed in another tab.', 'warning');
      }
    }
  });

  // Startup: migrate legacy v1 bookmarks once, restore active account, request persistent storage
  const migration = store.migrateLegacyBookmarks();
  currentAccount = store.readActiveAccount();
  if (currentAccount) {
    store.ensureAccountRegistered(currentAccount);
  }

  if (safe.persistent) {
    updateStorageStatus('Browser storage ready (localStorage).');
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().then((granted) => {
        if (granted) {
          updateStorageStatus('Browser persistent storage granted (localStorage).');
        }
      }).catch(() => {
        // Ignore StorageManager permission errors
      });
    }
  } else {
    updateStorageStatus('', 'error');
    showStatus(safe.reason, 'error');
  }

  loadCurrentAccount({ preserveStatus: !safe.persistent });
  if (migration.migrated) {
    showStatus(
      `Migrated ${migration.count} existing bookmark${migration.count === 1 ? '' : 's'} into Default (Local). Create or open an email account to keep lists separate.`,
      'info'
    );
  } else if (migration.error) {
    showStatus('Could not migrate legacy bookmarks: ' + migration.error, 'warning');
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', initApp);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LEGACY_STORAGE_KEY,
    ACCOUNTS_STORAGE_KEY,
    ACTIVE_ACCOUNT_KEY,
    MIGRATION_FLAG_KEY,
    DEFAULT_ACCOUNT_ID,
    normalizeEmail,
    normalizeAccountId,
    bookmarkKeyForAccount,
    normalizeUrl,
    sanitizeBookmark,
    sanitizeBookmarksArray,
    parseBookmarksJson,
    createMemoryStorage,
    createBookmarkStore
  };
}
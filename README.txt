Personal Bookmarks - Static Site

Files:
- index.html  : Main page with per-email workspace switcher and bookmark manager
- styles.css  : Styling
- script.js   : LocalStorage-backed bookmark manager with per-account isolation

Usage:
1. Open the page in your browser (recommended: serve via a local server or GitHub Pages for stable origin storage).
2. Enter an email address in "Active account" and click "Open Account" to create or switch to an isolated bookmark list for that email.
   - Each email stores its bookmarks under its own localStorage key so accounts never interfere with each other.
   - Existing bookmarks from the older version (personal_bookmarks_v1) are migrated automatically into "Default (Local)".
3. Add a bookmark title and URL. If you omit https:// (for example, example.com), it is added automatically.
4. Click "Open" on any saved bookmark to visit it in a new tab, or use Edit / Delete / Search.
5. Use "Export Account JSON" to back up the active account, "Export All Accounts" to back up every workspace together, and "Import JSON" to restore either format.

Important persistence note:
- Because this is a static front-end site with no server or database, bookmarks are stored only in your browser's localStorage for that site origin and browser profile.
- Clearing site data, using Incognito/Private mode, switching browsers/devices, or opening from a different URL/origin will not show previously saved bookmarks unless exported and imported.
- For true permanent cloud storage and password-protected login across devices, connect a backend database/auth service (such as Supabase or Firebase).

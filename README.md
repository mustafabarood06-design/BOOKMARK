# BOOKMARK

Personal Bookmarks is a static HTML/CSS/JS bookmark manager backed by browser `localStorage`, with isolated per-email account workspaces.

## Features
- **Per-email isolated workspaces**: Enter an email (for example `alice@example.com` or `bob@example.com`) to maintain separate bookmark lists that never interfere with one another.
- **Automatic legacy migration**: Existing bookmarks stored under `personal_bookmarks_v1` are migrated into **Default (Local)** without deleting the legacy key.
- **Defensive storage handling**: Handles `null`, non-array, and corrupted JSON safely (backing up invalid raw data before overwriting), validates `http://` / `https://` URLs, and surfaces write/quota errors instead of failing silently.
- **Cross-tab sync**: Keeps multiple tabs updated without overwriting bookmarks across tabs or mixing accounts.
- **Export / Import**: Export the active account as a JSON array, export all accounts together as a v2 backup JSON, and import either format.

## Persistence Limitation
This app has no backend server or database. Bookmarks persist locally in `localStorage` for the specific browser profile and origin where they were saved. Clearing browser data, using private/incognito windows, or switching devices/browsers will not carry bookmarks over unless you export/import JSON or connect a backend (for example Supabase or Firebase).
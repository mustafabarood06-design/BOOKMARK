// Simple bookmarks manager using localStorage
const STORAGE_KEY = 'personal_bookmarks_v1';

document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('bookmark-form');
  const titleInput = document.getElementById('title');
  const urlInput = document.getElementById('url');
  const bookmarksEl = document.getElementById('bookmarks');
  const saveBtn = document.getElementById('save-btn');
  const cancelEdit = document.getElementById('cancel-edit');
  const exportBtn = document.getElementById('export');
  const importFile = document.getElementById('import-file');
  const clearAll = document.getElementById('clear-all');
  const search = document.getElementById('search');
  const idField = document.getElementById('bookmark-id');

  let bookmarks = loadBookmarks();
  render(bookmarks);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = titleInput.value.trim();
    let url = urlInput.value.trim();
    if (!title || !url) return;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url; // ensure protocol

    const editingId = idField.value;
    if (editingId) {
      // update existing
      bookmarks = bookmarks.map(b => b.id === editingId ? {...b, title, url} : b);
      idField.value = '';
      saveBtn.textContent = 'Add Bookmark';
      cancelEdit.style.display = 'none';
    } else {
      // add new
      bookmarks.push({id: cryptoRandomId(), title, url, created: Date.now()});
      // sort newest first
      bookmarks.sort((a,b)=>b.created - a.created);
    }

    saveBookmarks(bookmarks);
    render(bookmarks);
    form.reset();
    titleInput.focus();
  });

  cancelEdit.addEventListener('click', () => {
    idField.value = '';
    saveBtn.textContent = 'Add Bookmark';
    cancelEdit.style.display = 'none';
    form.reset();
  });

  exportBtn.addEventListener('click', () => {
    const data = JSON.stringify(bookmarks, null, 2);
    const blob = new Blob([data], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bookmarks.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  importFile.addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (Array.isArray(data)) {
          // merge imported bookmarks (avoid duplicate ids)
          const existingIds = new Set(bookmarks.map(b=>b.id));
          const incoming = data.filter(b => b && b.url && !existingIds.has(b.id)).map(b => ({
            id: b.id || cryptoRandomId(),
            title: b.title || b.url,
            url: b.url,
            created: b.created || Date.now()
          }));
          bookmarks = bookmarks.concat(incoming);
          bookmarks.sort((a,b)=>b.created-a.created);
          saveBookmarks(bookmarks);
          render(bookmarks);
        } else {
          alert('Invalid file format — expected an array of bookmarks.');
        }
      } catch (err) {
        alert('Failed to import: ' + err.message);
      }
    };
    reader.readAsText(f);
    e.target.value = '';
  });

  clearAll.addEventListener('click', () => {
    if (!confirm('Clear all bookmarks? This cannot be undone.')) return;
    bookmarks = [];
    saveBookmarks(bookmarks);
    render(bookmarks);
  });

  search.addEventListener('input', (e)=>{
    const q = e.target.value.trim().toLowerCase();
    render(bookmarks, q);
  });

  // Helper functions
  function loadBookmarks(){
    try{
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    }catch(e){
      console.error('Failed to load bookmarks', e);
      return [];
    }
  }

  function saveBookmarks(list){
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }

  function render(list, filter=''){
    bookmarksEl.innerHTML = '';
    const items = (filter ? list.filter(b => (b.title+b.url).toLowerCase().includes(filter)) : list);
    if (!items.length){
      bookmarksEl.innerHTML = '<p class="empty">No bookmarks yet. Add one using the form above.</p>';
      return;
    }

    for (const b of items){
      const card = document.createElement('article');
      card.className='card';

      const top = document.createElement('div'); top.className='top';
      const fav = document.createElement('div'); fav.className='favicon';
      const faviconUrl = 'https://s2.googleusercontent.com/s2/favicons?domain_url='+encodeURIComponent(b.url);
      const img = document.createElement('img'); img.src = faviconUrl; img.alt='favicon'; img.width=20; img.height=20; img.style.borderRadius='3px';
      fav.appendChild(img);

      const h = document.createElement('div');
      const title = document.createElement('h3'); title.textContent = b.title || b.url;
      const p = document.createElement('p'); p.textContent = b.url;
      h.appendChild(title); h.appendChild(p);

      top.appendChild(fav); top.appendChild(h);

      const meta = document.createElement('div'); meta.className='meta';
      const linkBtn = document.createElement('a');
      linkBtn.className='btn'; linkBtn.textContent='Open';
      linkBtn.href = b.url; linkBtn.target = '_blank'; linkBtn.rel='noopener noreferrer';

      const actions = document.createElement('div'); actions.className='actions';
      const editBtn = document.createElement('button'); editBtn.className='btn'; editBtn.textContent='Edit';
      const delBtn = document.createElement('button'); delBtn.className='btn danger'; delBtn.textContent='Delete';

      editBtn.addEventListener('click', ()=>{
        idField.value = b.id;
        titleInput.value = b.title;
        urlInput.value = b.url;
        saveBtn.textContent = 'Update Bookmark';
        cancelEdit.style.display = 'inline-block';
        window.scrollTo({top:0,behavior:'smooth'});
      });

      delBtn.addEventListener('click', ()=>{
        if (!confirm(`Delete bookmark "${b.title}"?`)) return;
        bookmarks = bookmarks.filter(x=>x.id!==b.id);
        saveBookmarks(bookmarks);
        render(bookmarks);
      });

      actions.appendChild(editBtn); actions.appendChild(delBtn);
      meta.appendChild(linkBtn); meta.appendChild(actions);

      card.appendChild(top); card.appendChild(meta);
      bookmarksEl.appendChild(card);
    }
  }

  function cryptoRandomId(){
    // simple random id
    return 'b_' + ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
      (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
    );
  }

});
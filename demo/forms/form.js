for (const tile of document.querySelectorAll('.photo-tile')) {
  const input = tile.querySelector('input[type="file"]');
  const preview = tile.querySelector('img');

  function showPhoto() {
    if (preview.src) URL.revokeObjectURL(preview.src);
    const [file] = input.files;
    preview.hidden = !file;
    if (file) preview.src = URL.createObjectURL(file);
    else preview.removeAttribute('src');
  }

  input.addEventListener('change', showPhoto);
  showPhoto();
}

const recent = document.querySelector('#recent-profiles');
const profileForm = document.querySelector('[data-profile-demo]');
const database = recent && new Promise((resolve, reject) => {
  const request = indexedDB.open('demo-profile-uploads', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('recent');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function profiles(newProfile) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('recent', newProfile ? 'readwrite' : 'readonly');
    const store = transaction.objectStore('recent');
    const key = profileForm?.dataset.account ? location.pathname + '/' + profileForm.dataset.account : location.pathname;
    const request = store.get(key);
    let entries;
    request.onsuccess = () => {
      entries = request.result ?? [];
      if (newProfile) {
        entries = [newProfile, ...entries].slice(0, 5);
        store.put(entries, key);
      }
    };
    transaction.oncomplete = () => resolve(entries);
    transaction.onabort = () => reject(transaction.error);
  });
}

function renderProfiles(entries) {
  for (const image of recent.querySelectorAll('img')) URL.revokeObjectURL(image.src);
  recent.replaceChildren();
  if (!entries.length) recent.textContent = 'No profiles have been submitted on this form yet.';
  for (const profile of entries) {
    const card = document.createElement('article');
    const name = document.createElement('h3');
    name.textContent = profile.name;
    const details = document.createElement('p');
    details.textContent = profile.details.join(' · ');
    const time = document.createElement('time');
    time.dateTime = profile.submittedAt;
    time.textContent = new Date(profile.submittedAt).toLocaleString();
    const photos = document.createElement('div');
    photos.className = 'recent-photos';
    for (const file of profile.photos) {
      const image = document.createElement('img');
      image.alt = file.name;
      image.src = URL.createObjectURL(file);
      photos.append(image);
    }
    card.append(name, details, time, photos);
    recent.append(card);
  }
}

if (recent) void profiles().then(renderProfiles).catch(() => {
  recent.textContent = 'Could not load recent uploads.';
});

(profileForm ?? document.querySelector('form'))?.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const result = document.getElementById('result');
  if (form.hasAttribute('data-profile-demo')) {
    const photos = [...form.querySelectorAll('input[type="file"]')].flatMap(input => [...input.files]);
    const data = new FormData(form);
    try {
      const entries = await profiles({
        name: data.get('contact') ?? data.get('credit'),
        details: [data.get('home_base') ?? data.get('residence'), data.get('introduction') ?? data.get('statement')].filter(Boolean),
        photos,
        submittedAt: new Date().toISOString(),
      });
      renderProfiles(entries);
      result.textContent = `Profile submitted in this demo tab with ${photos.length} photos.`;
    } catch {
      result.textContent = 'Could not save this profile. Check browser site storage and try again.';
    }
    return;
  }
  result.textContent = 'Demo submitted successfully in this tab.';
});

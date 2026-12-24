import { config } from './config.js?v=remember1';

const el = id => document.getElementById(id);
const statuses = ['Pending outreach', 'In conversation', 'Confirmed · Date pending', 'Scheduled', 'Recorded', 'Published'];

function guestStatus(guest) {
  if (!guest.status || guest.status === 'Idea') return statuses[0];
  if (guest.status === 'Contacted') return statuses[1];
  if (guest.status === 'Confirmed') return guest.reserved ? statuses[3] : statuses[2];
  return guest.status;
}
const fields = [
  ['name', 'Guest Name'], ['city', 'City'], ['category', 'Podcast Category'],
  ['reference', 'Reference'], ['reserved', 'Date Reserved'], ['status', 'Status'],
  ['contact', 'Contact Details'], ['topic', 'Topic'], ['links', 'Links'], ['notes', 'Notes'],
];
const guestLinkFields = [
  ['invitation', 'Guest Invitation'],
  ['portfolio', 'Portfolio Images'],
  ['groupPhotos', 'TTC Group Photos'],
];

function guestLinks(value = '') {
  const named = new Map();
  const other = [];
  for (const line of (value ?? '').split(/\r?\n/)) {
    const field = guestLinkFields.find(([, label]) => line.startsWith(label + ': '));
    if (field && !named.has(field[0])) named.set(field[0], line.slice(field[1].length + 2));
    else other.push(line);
  }
  return { named, other: other.join('\n') };
}

function appendGuestLink(details, label, url) {
  if (!url) return;
  const value = make('dd', undefined, 'guest-link');
  const link = make('a', label);
  if (!/^https?:\/\/\S+$/i.test(url)) {
    details.append(make('dt', label), make('dd', url));
    return;
  }
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const copy = make('button', 'Copy', 'quiet');
  copy.type = 'button';
  copy.setAttribute('aria-label', 'Copy ' + label + ' link');
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(link.href);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Couldn’t copy';
    }
  };
  value.append(link, copy);
  details.append(value);
}
let session, role, editId, refreshing;
let guests = [], viewers = [];
let recordingStatuses;
let notificationWorker;
const displayedRecordings = new Set();

function recordingReceipt(guest, kind) {
  const account = session?.user?.id ?? tokenAccount(session?.access_token);
  if (!account) return '';
  return 'third-chair:' + kind + ':' + account + ':' + guest.id + ':' + (guest.recorded_at ?? 'live');
}

function tokenAccount(token) {
  try {
    return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub;
  } catch {
    return undefined;
  }
}

function recordingReceiptSaved(key, save = false) {
  if (!key) return false;
  try {
    if (save) localStorage.setItem(key, '1');
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

if ('Notification' in window && 'serviceWorker' in navigator) {
  const button = el('recording-alerts');
  button.hidden = Notification.permission !== 'default';
  button.onclick = async () => {
    const status = el('recording-alert-status');
    try {
      const permission = await Notification.requestPermission();
      button.hidden = permission !== 'default';
      if (permission !== 'granted') {
        status.textContent = 'Recording notifications are off.';
        return;
      }
      notificationWorker ??= navigator.serviceWorker.register('./recording-notifications.js');
      await notificationWorker;
      status.textContent = 'Recording notifications are enabled while the app is open.';
    } catch {
      notificationWorker = undefined;
      status.textContent = 'Device notifications are unavailable. You’ll still see celebrations in the app.';
    }
  };
}

function celebrateRecording(guest) {
  const title = 'Congratulations! Recording complete';
  const card = make('article', undefined, 'card recording-reminder');
  card.append(make('h2', title), make('p', guest.name + '’s episode is recorded.'));
  const dismiss = make('button', 'Dismiss', 'quiet');
  const dismissedReceipt = recordingReceipt(guest, 'dismissed');
  const notifiedReceipt = recordingReceipt(guest, 'notified');
  dismiss.onclick = () => {
    recordingReceiptSaved(dismissedReceipt, true);
    const worker = notificationWorker;
    if (worker) worker.then(registration => registration.getNotifications({ tag: 'recording-' + guest.id }))
      .then(notifications => notifications.forEach(notification => notification.close())).catch(() => {});
    card.remove();
  };
  card.append(dismiss);
  el('recording-celebrations').prepend(card);
  if (!('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
  if (recordingReceiptSaved(notifiedReceipt)) return;
  notificationWorker ??= navigator.serviceWorker.register('./recording-notifications.js');
  notificationWorker.then(() => navigator.serviceWorker.ready).then(async registration => {
    if (recordingReceiptSaved(dismissedReceipt)) return;
    await registration.showNotification(title, {
      body: 'The Third Chair recorded a new episode.',
      icon: './third-chair-192.png',
      tag: 'recording-' + guest.id,
    });
    recordingReceiptSaved(notifiedReceipt, true);
  }).catch(() => { notificationWorker = undefined; });
}

function trackRecordings(rows) {
  const previous = recordingStatuses;
  recordingStatuses = new Map(rows.map(guest => [guest.id, guestStatus(guest)]));
  for (const guest of rows) {
    if (guestStatus(guest) !== 'Recorded') continue;
    const changed = previous?.has(guest.id) && previous.get(guest.id) !== 'Recorded';
    if (!guest.recorded_at && !changed) continue;
    const stamp = guest.id + ':' + (guest.recorded_at ?? 'live');
    if (displayedRecordings.has(stamp) || recordingReceiptSaved(recordingReceipt(guest, 'dismissed'))) continue;
    displayedRecordings.add(stamp);
    celebrateRecording(guest);
  }
}
const storageKey = 'podcast-guests-session-v1';
let remember = false;

function savedSession() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    return value?.access_token && value?.refresh_token && Number.isFinite(value.expiresAt) ? value : null;
  } catch {
    return null;
  }
}

function saveSession(value) {
  try {
    if (!value) localStorage.removeItem(storageKey);
    else {
      const { access_token, refresh_token, expiresAt } = value;
      localStorage.setItem(storageKey, JSON.stringify({ access_token, refresh_token, expiresAt }));
    }
  } catch {
    if (value) el('message').textContent = 'This browser could not remember your sign-in.';
  }
}

async function renew(current) {
  const rotate = async () => {
    if (session !== current) return;
    const saved = remember ? savedSession() : null;
    if (saved && saved.refresh_token !== current.refresh_token) {
      Object.assign(current, saved);
      if (Date.now() < current.expiresAt - 60000) return;
    }
    const updated = await api('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', body: { refresh_token: current.refresh_token }, token: null,
    });
    if (session !== current) return;
    Object.assign(current, updated, { expiresAt: Date.now() + updated.expires_in * 1000 });
    if (remember) saveSession(current);
  };
  if (remember && navigator.locks) await navigator.locks.request(storageKey, rotate);
  else await rotate();
}

function startSession(data, keep, restored = false) {
  remember = keep;
  session = restored ? data : { ...data, expiresAt: Date.now() + data.expires_in * 1000 };
  if (!restored) saveSession(remember ? session : null);
  el('access').textContent = 'Checking access…';
  el('sync').textContent = '';
  el('login').reset();
  el('login').hidden = true;
  el('workspace').hidden = false;
  showPanel(null);
}
const usernameDomain = '@podcast-guests.invalid';

function usernameAddress(input) {
  const username = input.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) || username.endsWith('.') || username.includes('..')) {
    throw new Error('Use 3–32 letters, numbers, periods, underscores, or hyphens. Avoid consecutive or trailing periods.');
  }
  return username + usernameDomain;
}

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function options(select) {
  for (const status of statuses) select.add(new Option(status, status));
}
options(el('filter'));
el('filter').querySelector('option[value="Recorded"]').hidden = true;

const recordingDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const recordingDate = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
let reminderSignature = '';
let postponed = new Set();
let postponedDay = '';

function renderReminders() {
  const host = el('recording-reminders');
  const today = recordingDay.format(new Date());
  if (postponedDay !== today) {
    postponedDay = today;
    postponed.clear();
  }
  const scheduled = guests.filter(guest => guestStatus(guest) === 'Scheduled' && guest.reserved)
    .sort((a, b) => a.reserved.localeCompare(b.reserved) || a.id - b.id);
  const next = scheduled.find(guest => guest.reserved >= today);
  const due = role === 'owner' && scheduled.find(guest => guest.reserved <= today && !postponed.has(guest.id));
  const signature = JSON.stringify([today, next?.id, next?.name, next?.reserved, due?.id, due?.name, due?.reserved]);
  if (signature === reminderSignature) return;
  reminderSignature = signature;
  host.replaceChildren();
  if (next) {
    const card = make('article', undefined, 'card recording-reminder next-up');
    card.append(make('p', 'Next up' + (next.reserved === today ? ' · Today' : ''), 'reminder-label'),
      make('h2', next.name), make('p', recordingDate.format(new Date(next.reserved + 'T00:00:00Z'))));
    host.append(card);
  }
  if (due) {
    const card = make('article', undefined, 'card recording-reminder');
    const controls = make('div', undefined, 'toolbar');
    const done = make('button', 'Mark as recorded');
    const later = make('button', 'Not yet', 'quiet');
    later.onclick = () => { postponed.add(due.id); renderReminders(); };
    done.onclick = () => action(done, async () => {
      const params = new URLSearchParams({ id: 'eq.' + due.id, status: 'eq.Scheduled', reserved: 'eq.' + due.reserved });
      const changed = await api('/rest/v1/podcast_guests?' + params, { method: 'PATCH', body: { status: 'Recorded' } });
      if (changed.length !== 1) throw new Error('This recording changed. The list will refresh shortly.');
      guests = guests.map(guest => guest.id === due.id ? changed[0] : guest);
      trackRecordings(guests);
      renderGuests();
    });
    controls.append(done, later);
    card.append(make('h2', 'Was the recording completed?'),
      make('p', due.name + ' · ' + recordingDate.format(new Date(due.reserved + 'T00:00:00Z'))), controls);
    host.append(card);
  }
}

async function api(path, { method = 'GET', body, token = session?.access_token } = {}) {
  const response = await fetch(config.url.replace(/\/$/, '') + path, {
    method, cache: 'no-store',
    headers: {
      apikey: config.publishableKey,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(path.startsWith('/rest/') ? { Prefer: 'return=representation' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    const error = new Error(data?.message || data?.msg || 'Request failed.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function showPanel(panel) {
  for (const name of ['list', 'editor', 'team']) el(name).hidden = name !== panel;
}

function agendaGroups(rows, today) {
  const dates = new Map();
  for (const guest of rows) {
    const date = guest.reserved || '';
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push(guest);
  }
  const upcoming = [...dates.keys()].filter(date => date >= today).sort();
  const past = [...dates.keys()].filter(date => date && date < today).sort().reverse();
  return [
    ['Upcoming dates', upcoming],
    ['Past dates', past],
    ['Date to be set', dates.has('') ? [''] : []],
  ].filter(([, keys]) => keys.length)
    .map(([label, keys]) => [label, keys.map(date => [date, dates.get(date)])]);
}

function renderGuests() {
  renderReminders();
  const open = new Set([...el('cards').querySelectorAll('details[open]')].map(node => node.dataset.id));
  const query = el('search').value.trim().toLowerCase();
  const filter = el('filter').value;
  el('recorded-list').setAttribute('aria-pressed', String(filter === 'Recorded'));
  const rows = guests.filter(guest => {
    const status = guestStatus(guest);
    const matchesStatus = filter === 'all' ? status !== 'Recorded' : status === filter;
    return matchesStatus &&
      [guest.name, guest.city, guest.category, guest.topic].some(value => value?.toLowerCase().includes(query));
  });
  el('count').textContent = rows.length ? rows.length + (rows.length === 1 ? ' guest' : ' guests') : 'No matching guests.';
  function guestCard(guest) {
    const card = make('details', undefined, 'card');
    card.dataset.id = guest.id;
    card.open = open.has(String(guest.id));
    const title = make('summary', guest.name);
    title.append(make('span', guestStatus(guest), 'badge'));
    const details = make('dl');
    for (const [key, label] of fields) {
      if (key === 'links') {
        const { named, other } = guestLinks(guest.links);
        for (const [name, title] of guestLinkFields) appendGuestLink(details, title, named.get(name));
        for (const line of other.split('\n')) appendGuestLink(details, 'Link', line.trim());
      } else if (key !== 'name' && key !== 'status' && guest[key]) {
        details.append(make('dt', label), make('dd', guest[key]));
      }
    }
    card.append(title, details);
    if (role === 'owner' || role === 'editor') {
      const edit = make('button', 'Edit guest', 'quiet');
      edit.onclick = () => openEditor(guest);
      card.append(edit);
    }
    return card;
  }
  const today = recordingDay.format(new Date());
  el('cards').replaceChildren(...agendaGroups(rows, today).map(([label, days]) => {
    const group = make('section', undefined, 'agenda-group');
    group.append(make('h2', label, 'agenda-heading'));
    for (const [date, entries] of days) {
      const day = make('div', undefined, 'agenda-day');
      if (date) {
        const title = make('h3', undefined, 'agenda-date');
        const time = make('time', recordingDate.format(new Date(date + 'T00:00:00Z')));
        time.dateTime = date;
        if (date === today) title.append(make('span', 'Today', 'agenda-today'));
        title.append(time);
        day.append(title);
      }
      day.append(...entries.map(guestCard));
      group.append(day);
    }
    return group;
  }));
}

function renderViewers() {
  el('viewers').replaceChildren(...viewers.map(({ email }) => {
    const username = email.endsWith(usernameDomain) ? email.slice(0, -usernameDomain.length) : email;
    const row = make('div', undefined, 'toolbar viewer');
    const revoke = make('button', 'Revoke', 'quiet');
    revoke.setAttribute('aria-label', 'Revoke access for ' + username);
    revoke.onclick = () => action(revoke, () => api('/rest/v1/podcast_viewers?' +
      new URLSearchParams({ email: 'eq.' + email }), { method: 'DELETE' }));
    row.append(make('span', username), revoke);
    return row;
  }));
}

function openEditor(guest = {}) {
  editId = guest.id;
  el('editor-title').textContent = editId ? 'Edit guest' : 'New guest';
  const { named, other } = guestLinks(guest.links);
  const editorFields = fields.flatMap(field => field[0] === 'links'
    ? [...guestLinkFields, ['links', 'Other links']] : [field]);
  el('fields').replaceChildren(...editorFields.map(([key, label]) => {
    const wrapper = make('label', label);
    const control = make(key === 'status' ? 'select' :
      ['notes', 'contact', 'links'].includes(key) ? 'textarea' : 'input');
    if (key === 'status') options(control);
    if (key === 'reserved') control.type = 'date';
    if (named.has(key) || guestLinkFields.some(([name]) => name === key)) {
      control.type = 'url';
      control.pattern = 'https?://.+';
      control.placeholder = 'https://';
    }
    control.name = key;
    control.required = key === 'name';
    control.value = key === 'status' ? guestStatus(guest) : key === 'links' ? other : named.get(key) ?? guest[key] ?? '';
    wrapper.append(control);
    return wrapper;
  }));
  showPanel('editor');
  el('editor').elements.name.focus();
}

async function refresh() {
  if (!session || document.hidden || refreshing) return;
  const current = session;
  refreshing = true;
  try {
    if (Date.now() >= current.expiresAt - 60000) {
      try {
        await renew(current);
      } catch (error) {
        if (session === current && [400, 401, 403].includes(error.status)) {
          clearSession();
          el('message').textContent = 'Your saved session expired. Sign in again.';
          return;
        }
        throw error;
      }
      if (session !== current) return;
    }
    const access = await api('/rest/v1/rpc/podcast_role', { method: 'POST', body: {} });
    const canRead = ['owner', 'editor', 'viewer'].includes(access);
    const nextGuests = canRead ? await api('/rest/v1/podcast_guests?select=*&order=id') : [];
    const nextViewers = access === 'owner' ? await api('/rest/v1/podcast_viewers?select=email&order=email') : [];
    if (session !== current) return;
    const changedRole = role !== access;
    if (canRead) trackRecordings(nextGuests);
    else {
      recordingStatuses = undefined;
      el('recording-celebrations').replaceChildren();
    }
    if (changedRole) showPanel('list');
    role = access;
    el('owner').hidden = access !== 'owner';
    el('list').hidden = !canRead || !el('editor').hidden || !el('team').hidden;
    el('access').textContent = { owner: 'Owner', editor: 'Guest editor', viewer: 'Read-only team view' }[access] ?? 'Access required';
    el('sync').textContent = canRead ? '● Live list · refreshes every 5 seconds' : 'Ask the owner to grant access to your username.';
    if (changedRole || JSON.stringify(guests) !== JSON.stringify(nextGuests)) {
      guests = nextGuests;
      renderGuests();
    } else renderReminders();
    if (changedRole || JSON.stringify(viewers) !== JSON.stringify(nextViewers)) {
      viewers = nextViewers;
      renderViewers();
    }
  } catch {
    if (session !== current) return;
    role = null;
    guests = [];
    viewers = [];
    el('owner').hidden = true;
    showPanel(null);
    renderGuests();
    renderViewers();
    el('sync').textContent = 'Could not verify access. Retrying automatically. Sign in again if this persists.';
  } finally {
    refreshing = false;
  }
}

async function action(button, run) {
  button.disabled = true;
  el('message').textContent = '';
  try {
    await run();
    await refresh();
  } catch (error) {
    el('message').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

el('login').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  action(event.submitter, async () => {
    const { identifier, password } = Object.fromEntries(new FormData(form));
    const email = identifier.includes('@') ? identifier.trim().toLowerCase() : usernameAddress(identifier);
    const data = await api('/auth/v1/token?grant_type=password', {
      method: 'POST', body: { email, password }, token: null,
    });
    startSession(data, form.elements.remember.checked);
  });
};
function clearSession(updateStorage = true) {
  if (updateStorage && remember) saveSession(null);
  remember = false;
  session = null;
  recordingStatuses = undefined;
  displayedRecordings.clear();
  el('recording-celebrations').replaceChildren();
  role = null;
  guests = [];
  viewers = [];
  renderGuests();
  renderViewers();
  el('editor').reset();
  el('workspace').hidden = true;
  el('owner').hidden = true;
  el('login').hidden = false;
  el('message').textContent = '';
}

window.addEventListener('storage', event => {
  if (event.key !== storageKey || !remember) return;
  const saved = savedSession();
  if (!saved) clearSession(false);
  else if (session?.access_token !== saved.access_token) {
    clearSession(false);
    startSession(saved, true, true);
    refresh();
  }
});

el('logout').onclick = () => {
  const token = session?.access_token;
  clearSession();
  if (token) api('/auth/v1/logout?scope=local', { method: 'POST', token }).catch(() => {});
};
el('search').oninput = renderGuests;
el('filter').onchange = renderGuests;
el('recorded-list').onclick = () => {
  const filter = el('filter');
  filter.value = filter.value === 'Recorded' ? 'all' : 'Recorded';
  el('search').value = '';
  renderGuests();
};
el('add').onclick = () => openEditor();
el('cancel').onclick = () => showPanel('list');
el('manage').onclick = () => showPanel(el('team').hidden ? 'team' : 'list');
el('editor').onsubmit = event => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(event.currentTarget));
  const namedLinks = [];
  for (const [key, label] of guestLinkFields) {
    const url = body[key].trim();
    if (url) namedLinks.push(label + ': ' + url);
    delete body[key];
  }
  body.links = [...namedLinks, body.links].filter(Boolean).join('\n');
  body.name = body.name.trim();
  body.reserved ||= null;
  action(event.submitter, async () => {
    const rows = await api('/rest/v1/podcast_guests' + (editId ? '?id=eq.' + editId : ''), {
      method: editId ? 'PATCH' : 'POST', body,
    });
    if (rows.length !== 1) throw new Error('Guest could not be saved. Check your access and try again.');
    showPanel('list');
  });
};
el('grant').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  action(event.submitter, async () => {
    await api('/rest/v1/podcast_viewers', {
      method: 'POST', body: { email: usernameAddress(form.elements.username.value) },
    });
    form.reset();
  });
};
if (config.url && config.publishableKey) {
  const saved = savedSession();
  if (saved) {
    startSession(saved, true, true);
    refresh();
  } else {
    el('login').hidden = false;
  }
  setInterval(refresh, 5000);
  document.addEventListener('visibilitychange', refresh);
} else {
  el('message').textContent = 'The shared database is waiting to be connected.';
}


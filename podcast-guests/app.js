import { config } from './config.js';

const el = id => document.getElementById(id);
const statuses = ['', 'Idea', 'Contacted', 'Confirmed', 'Recorded', 'Published'];
const fields = [
  ['name', 'Guest Name'], ['city', 'City'], ['category', 'Podcast Category'],
  ['reference', 'Reference'], ['reserved', 'Date Reserved'], ['status', 'Status'],
  ['contact', 'Contact Details'], ['topic', 'Topic'], ['links', 'Links'], ['notes', 'Notes'],
];
let session, role, editId, refreshing;
let guests = [], viewers = [];
let passkeyClient;
const supportsPasskeys = config.passkeys && window.isSecureContext && Boolean(window.PublicKeyCredential);

async function getPasskeyClient() {
  if (!passkeyClient) {
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.105.0/+esm');
    passkeyClient = createClient(config.url, config.publishableKey, {
      auth: {
        experimental: { passkey: true },
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
  }
  return passkeyClient;
}

function startSession(data) {
  session = { ...data, expiresAt: Date.now() + data.expires_in * 1000 };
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
  for (const status of statuses) select.add(new Option(status || 'Unset', status));
}
options(el('filter'));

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
  if (!response.ok) throw new Error(data?.message || data?.msg || 'Request failed.');
  return data;
}

function showPanel(panel) {
  for (const name of ['list', 'editor', 'team']) el(name).hidden = name !== panel;
}

function renderGuests() {
  const open = new Set([...el('cards').querySelectorAll('details[open]')].map(node => node.dataset.id));
  const query = el('search').value.trim().toLowerCase();
  const filter = el('filter').value;
  const rows = guests.filter(guest => (filter === 'all' || guest.status === filter) &&
    [guest.name, guest.city, guest.category, guest.topic].some(value => value?.toLowerCase().includes(query)));
  el('count').textContent = rows.length ? rows.length + (rows.length === 1 ? ' guest' : ' guests') : 'No matching guests.';
  el('cards').replaceChildren(...rows.map(guest => {
    const card = make('details', undefined, 'card');
    card.dataset.id = guest.id;
    card.open = open.has(String(guest.id));
    const title = make('summary', guest.name);
    title.append(make('span', guest.status || 'Status unset', 'badge'));
    const details = make('dl');
    for (const [key, label] of fields) {
      if (key !== 'name' && key !== 'status' && guest[key]) {
        details.append(make('dt', label), make('dd', guest[key]));
      }
    }
    card.append(title, details);
    if (role === 'owner') {
      const edit = make('button', 'Edit guest', 'quiet');
      edit.onclick = () => openEditor(guest);
      card.append(edit);
    }
    return card;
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
  el('fields').replaceChildren(...fields.map(([key, label]) => {
    const wrapper = make('label', label);
    const control = make(key === 'status' ? 'select' :
      ['notes', 'contact', 'links'].includes(key) ? 'textarea' : 'input');
    if (key === 'status') options(control);
    if (key === 'reserved') control.type = 'date';
    control.name = key;
    control.required = key === 'name';
    control.value = guest[key] ?? '';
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
      const updated = await api('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: current.refresh_token }, token: null,
      });
      if (session !== current) return;
      Object.assign(current, updated, { expiresAt: Date.now() + updated.expires_in * 1000 });
    }
    const access = await api('/rest/v1/rpc/podcast_role', { method: 'POST', body: {} });
    const canRead = access === 'owner' || access === 'viewer';
    const nextGuests = canRead ? await api('/rest/v1/podcast_guests?select=*&order=id') : [];
    const nextViewers = access === 'owner' ? await api('/rest/v1/podcast_viewers?select=email&order=email') : [];
    if (session !== current) return;
    const changedRole = role !== access;
    if (changedRole) showPanel('list');
    role = access;
    el('owner').hidden = access !== 'owner';
    el('passkey-register').hidden = !supportsPasskeys || !canRead;
    el('list').hidden = !canRead || !el('editor').hidden || !el('team').hidden;
    el('access').textContent = access === 'owner' ? 'Owner' : canRead ? 'Read-only team view' : 'Access required';
    el('sync').textContent = canRead ? '● Live list · refreshes every 5 seconds' : 'Ask the owner to grant access to your username.';
    if (changedRole || JSON.stringify(guests) !== JSON.stringify(nextGuests)) {
      guests = nextGuests;
      renderGuests();
    }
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
    el('passkey-register').hidden = true;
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
    startSession(data);
  });
};
el('passkey-login').onclick = event => action(event.currentTarget, async () => {
  const client = await getPasskeyClient();
  const { data, error } = await client.auth.signInWithPasskey();
  if (error) throw error;
  if (!data?.session) throw new Error('Passkey sign-in did not return a session.');
  startSession(data.session);
});
el('passkey-register').onclick = event => action(event.currentTarget, async () => {
  const current = session;
  const client = await getPasskeyClient();
  if (!current || session !== current || !['owner', 'viewer'].includes(role)) return;
  const { data, error } = await client.auth.setSession({
    access_token: current.access_token, refresh_token: current.refresh_token,
  });
  if (error) throw error;
  if (session !== current || !data?.session) return;
  Object.assign(current, data.session, { expiresAt: Date.now() + data.session.expires_in * 1000 });
  const result = await client.auth.registerPasskey();
  if (result.error) throw result.error;
  if (session === current) el('message').textContent = 'Passkey saved. You can use it the next time you sign in.';
});
el('logout').onclick = () => {
  const token = session?.access_token;
  session = null;
  role = null;
  guests = [];
  viewers = [];
  renderGuests();
  renderViewers();
  el('editor').reset();
  el('workspace').hidden = true;
  el('owner').hidden = true;
  el('passkey-register').hidden = true;
  el('login').hidden = false;
  el('message').textContent = '';
  if (token) api('/auth/v1/logout?scope=local', { method: 'POST', token }).catch(() => {});
};
el('search').oninput = renderGuests;
el('filter').onchange = renderGuests;
el('add').onclick = () => openEditor();
el('cancel').onclick = () => showPanel('list');
el('manage').onclick = () => showPanel(el('team').hidden ? 'team' : 'list');
el('editor').onsubmit = event => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(event.currentTarget));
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
  el('login').hidden = false;
  el('passkey-login').hidden = !supportsPasskeys;
  setInterval(refresh, 5000);
  document.addEventListener('visibilitychange', refresh);
} else {
  el('message').textContent = 'The shared database is waiting to be connected.';
}


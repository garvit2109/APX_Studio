import { config } from './config.js?v=passkey2';

const el = id => document.getElementById(id);
const statuses = ['', 'Idea', 'Contacted', 'Confirmed', 'Recorded', 'Published'];
const fields = [
  ['name', 'Guest Name'], ['city', 'City'], ['category', 'Podcast Category'],
  ['reference', 'Reference'], ['reserved', 'Date Reserved'], ['status', 'Status'],
  ['contact', 'Contact Details'], ['topic', 'Topic'], ['links', 'Links'], ['notes', 'Notes'],
];
let session, role, editId, refreshing;
let guests = [], viewers = [];
const supportsPasskeys = config.passkeys && window.isSecureContext && Boolean(window.PublicKeyCredential);

function decodeKey(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
}

function encodeKey(value) {
  return btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function credentialJSON(credential) {
  if (credential.toJSON) return credential.toJSON();
  const response = {};
  for (const field of ['clientDataJSON', 'attestationObject', 'authenticatorData', 'signature', 'userHandle']) {
    if (credential.response[field] != null) response[field] = encodeKey(credential.response[field]);
  }
  if (credential.response.getTransports) response.transports = credential.response.getTransports();
  return {
    id: credential.id, rawId: encodeKey(credential.rawId), type: credential.type,
    response, clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment,
  };
}

async function runPasskey(mode, current = null) {
  const endpoint = '/auth/v1/passkeys/' + mode;
  const { options, challenge_id } = await api(endpoint + '/options', {
    method: 'POST', body: {}, token: current?.access_token ?? null,
  });
  const publicKey = { ...options, challenge: decodeKey(options.challenge) };
  for (const field of ['allowCredentials', 'excludeCredentials']) {
    if (options[field]) publicKey[field] = options[field].map(item => ({ ...item, id: decodeKey(item.id) }));
  }
  if (options.user) publicKey.user = { ...options.user, id: decodeKey(options.user.id) };
  const credential = mode === 'registration'
    ? await navigator.credentials.create({ publicKey })
    : await navigator.credentials.get({ publicKey });
  if (!credential) throw new Error('No passkey was selected. You can still sign in with your password.');
  if (current && session !== current) throw new Error('Sign in again to finish setting up a passkey.');
  return api(endpoint + '/verify', {
    method: 'POST', body: { challenge_id, credential: credentialJSON(credential) },
    token: current?.access_token ?? null,
  });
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
  const data = await runPasskey('authentication');
  if (!data?.access_token) throw new Error('Passkey sign-in did not return a session.');
  startSession(data);
});
el('passkey-register').onclick = event => action(event.currentTarget, async () => {
  await refresh();
  const current = session;
  if (!current || !['owner', 'viewer'].includes(role)) return;
  await runPasskey('registration', current);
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


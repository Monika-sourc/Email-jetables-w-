// ============================================================
// MAILJET - Email Jetable Gratuit
// Fournisseurs : mail.tm / mail.gw (+ proxy) / DropMail / Guerrilla
// ============================================================

const MAILTM_BASES = ['https://api.mail.tm', 'https://api.mail.gw'];
const DEFAULT_MAILTM = MAILTM_BASES[0];
const PROXY_CORSPROXY = 'https://corsproxy.io/?url=';
const PROXY_CODETABS = 'https://api.codetabs.com/v1/proxy?quest=';
const GUERRILLA_API = 'https://api.guerrillamail.com/ajax.php';
const DROPMAIL_API = 'https://dropmail.me/api/graphql/web-mailjet-2025';

const STORAGE_KEY = 'mailjet_accounts_v1';
const REFRESH_INTERVAL = 10000;
const TOKEN_EXPIRY_MARGIN = 60000;
const REQUEST_TIMEOUT = 15000;

const state = {
    accounts: [],
    activeEmail: null,
    messages: [],
    currentMessageId: null,
    refreshTimer: null,
    isRefreshing: false,
    dropmailCache: {}
};

// ============================================================
// UTILITAIRES
// ============================================================
function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = 'toast ' + type;
    const icons = { success: 'fa-circle-check', error: 'fa-circle-xmark', info: 'fa-circle-info' };
    toast.innerHTML = `<i class="fa-solid ${icons[type]}"></i> <span>${message}</span>`;
    document.body.appendChild(toast);
    setTimeout(() => {
        toast.classList.add('hide');
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}

function showLoader() { document.getElementById('global-loader').classList.add('active'); }
function hideLoader() { document.getElementById('global-loader').classList.remove('active'); }
function closeModal(id) { document.getElementById(id).classList.remove('show'); }
window.closeModal = closeModal;

function safeUnixToIso(val, fallback = new Date().toISOString()) {
    const n = parseInt(val, 10);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    try {
        return new Date(n * 1000).toISOString();
    } catch {
        return fallback;
    }
}

function safeIso(val, fallback = new Date().toISOString()) {
    if (!val) return fallback;
    const d = new Date(val);
    if (isNaN(d.getTime())) return fallback;
    return d.toISOString();
}

function formatTime(dateStr) {
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return '';
    const now = new Date();
    const diffMs = now - date;
    const diffMin = Math.floor(diffMs / 60000);
    const diffH = Math.floor(diffMs / 3600000);
    const diffD = Math.floor(diffMs / 86400000);

    if (diffMin < 1) return "À l'instant";
    if (diffMin < 60) return `Il y a ${diffMin} min`;
    if (diffH < 24) return `Il y a ${diffH} h`;
    if (diffD < 7) return `Il y a ${diffD} j`;
    return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, (m) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
}

function parseFromHeader(header) {
    if (!header) return { name: '', address: '' };
    const match = String(header).match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
    if (match) return { name: match[1].trim(), address: match[2].trim() };
    return { name: String(header).trim(), address: String(header).trim() };
}

// ============================================================
// STOCKAGE (localStorage)
// ============================================================
function loadAccounts() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const data = JSON.parse(raw);
        return Array.isArray(data.accounts) ? data.accounts : [];
    } catch { return []; }
}

function saveAccounts(accounts) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ accounts, version: 1 }));
    } catch (e) {
        console.error('Erreur sauvegarde:', e);
        showToast('Stockage plein, impossible de sauvegarder', 'error');
    }
}

function updateAccount(email, updates) {
    const idx = state.accounts.findIndex(a => a.email === email);
    if (idx !== -1) {
        state.accounts[idx] = { ...state.accounts[idx], ...updates };
        saveAccounts(state.accounts);
    }
}

function removeAccount(email) {
    state.accounts = state.accounts.filter(a => a.email !== email);
    saveAccounts(state.accounts);
}

function getActiveAccount() {
    return state.accounts.find(a => a.email === state.activeEmail) || null;
}

function getProvider(account) {
    return (account && account.provider) || 'mailtm';
}

// ============================================================
// FETCH AVEC TIMEOUT
// ============================================================
async function fetchWithTimeout(url, config = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    try {
        return await fetch(url, { ...config, signal: controller.signal });
    } finally {
        clearTimeout(timeoutId);
    }
}

// ============================================================
// API MAIL.TM / MAIL.GW
// ============================================================
async function mailtmRequest(path, options = {}) {
    const base = options.base || DEFAULT_MAILTM;
    const target = base + path;

    let url = target;
    if (options.proxy === 'corsproxy') {
        url = PROXY_CORSPROXY + encodeURIComponent(target);
    } else if (options.proxy === 'codetabs') {
        url = PROXY_CODETABS + encodeURIComponent(target);
    }

    const config = {
        method: options.method || 'GET',
        headers: {
            'Accept': 'application/json',
            ...(options.headers || {})
        }
    };

    if (options.body !== undefined) {
        if (!config.headers['Content-Type']) {
            config.headers['Content-Type'] = 'application/json';
        }
        config.body = JSON.stringify(options.body);
    }
    if (options.token) config.headers['Authorization'] = `Bearer ${options.token}`;

    let response;
    try {
        response = await fetchWithTimeout(url, config);
    } catch (err) {
        if (err.name === 'AbortError') throw new Error('Délai dépassé');
        if (!navigator.onLine) throw new Error('Vous êtes hors ligne');
        const netErr = new Error('Réseau bloqué');
        netErr.network = true;
        throw netErr;
    }

    if (response.status === 204) return null;
    if (response.status === 429) throw new Error('Trop de requêtes');

    let data = {};
    try { data = await response.json(); } catch {}

    if (!response.ok) {
        const msg = data['hydra:description'] || data.message || data.detail || `Erreur ${response.status}`;
        const error = new Error(msg);
        error.status = response.status;
        throw error;
    }
    return data;
}

async function getMailtmDomains(base, proxy = null) {
    const data = await mailtmRequest('/domains', { base, proxy });
    const domains = data['hydra:member'] || [];
    const active = domains.filter(d => d.isActive !== false);
    if (active.length === 0) throw new Error('Aucun domaine');
    return active;
}

async function createMailtmAccount(address, password, base, proxy = null) {
    return mailtmRequest('/accounts', {
        method: 'POST', base, proxy, body: { address, password }
    });
}

async function loginMailtm(address, password, base, proxy = null) {
    const data = await mailtmRequest('/token', {
        method: 'POST', base, proxy, body: { address, password }
    });
    return {
        token: data.token,
        id: data.id,
        expiresAt: Date.now() + (55 * 60 * 1000)
    };
}

async function getMailtmMessages(token, base, proxy = null) {
    const data = await mailtmRequest('/messages?page=1', { token, base, proxy });
    return data['hydra:member'] || [];
}

async function getMailtmMessage(token, id, base, proxy = null) {
    return mailtmRequest(`/messages/${id}`, { token, base, proxy });
}

async function deleteMailtmMessage(token, id, base, proxy = null) {
    return mailtmRequest(`/messages/${id}`, { method: 'DELETE', token, base, proxy });
}

async function markMailtmSeen(token, id, base, proxy = null) {
    return mailtmRequest(`/messages/${id}`, {
        method: 'PATCH', token, base, proxy,
        headers: { 'Content-Type': 'application/merge-patch+json' },
        body: { seen: true }
    });
}

// ============================================================
// API DROPMAIL.ME
// ============================================================
async function dropmailQuery(query, variables = {}) {
    let response;
    try {
        response = await fetchWithTimeout(DROPMAIL_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ query, variables })
        });
    } catch (err) {
        if (err.name === 'AbortError') throw new Error('Délai dépassé');
        const netErr = new Error('Réseau bloqué');
        netErr.network = true;
        throw netErr;
    }
    if (!response.ok) throw new Error(`Erreur DropMail ${response.status}`);
    const json = await response.json();
    if (json.errors && json.errors.length) {
        throw new Error(json.errors[0].message || 'Erreur GraphQL');
    }
    return json.data;
}

async function createDropmailAccount() {
    const data = await dropmailQuery(`
        mutation {
            introduceSession {
                id
                expiresAt
                addresses { address }
            }
        }
    `);
    const session = data?.introduceSession;
    if (!session || !session.addresses || !session.addresses.length) {
        throw new Error('Création DropMail échouée');
    }
    const exp = session.expiresAt ? new Date(session.expiresAt).getTime() : NaN;
    return {
        email: session.addresses[0].address,
        provider: 'dropmail',
        token: session.id,
        tokenExpiry: Number.isFinite(exp) ? exp : (Date.now() + 1800000),
        createdAt: Date.now(),
        lastUsed: Date.now(),
        password: '',
        invalid: false
    };
}

async function getDropmailRawMessages(token) {
    const data = await dropmailQuery(`
        query ($id: String!) {
            session(id: $id) {
                addresses {
                    address
                    receivedMail {
                        id
                        headerFrom
                        subject
                        text
                        html
                        createdAt
                    }
                }
            }
        }
    `, { id: token });
    if (!data || !data.session) {
        throw new Error('Session DropMail expirée');
    }
    const addresses = data.session.addresses || [];
    const all = [];
    addresses.forEach(addr => {
        (addr.receivedMail || []).forEach(m => {
            all.push({ ...m, _toAddress: addr.address });
        });
    });
    return all;
}

async function getDropmailMessages(token) {
    const raw = await getDropmailRawMessages(token);
    state.dropmailCache[token] = {};
    const list = raw.map(m => {
        const parsed = parseFromHeader(m.headerFrom);
        state.dropmailCache[token][String(m.id)] = m;
        const textPreview = (m.text || '').replace(/\s+/g, ' ').slice(0, 120);
        return {
            id: String(m.id),
            from: parsed,
            to: [{ address: m._toAddress }],
            subject: m.subject || '(Sans sujet)',
            intro: textPreview || '(Message HTML)',
            createdAt: safeIso(m.createdAt),
            seen: false
        };
    });
    list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return list;
}

async function getDropmailMessage(token, id) {
    const cache = state.dropmailCache[token];
    let m = cache ? cache[String(id)] : null;
    if (!m) {
        await getDropmailMessages(token);
        m = state.dropmailCache[token]?.[String(id)];
    }
    if (!m) throw new Error('Message introuvable');
    const parsed = parseFromHeader(m.headerFrom);
    let htmlArr = null;
    if (Array.isArray(m.html)) htmlArr = m.html;
    else if (typeof m.html === 'string' && m.html.trim()) htmlArr = [m.html];
    return {
        id: String(m.id),
        from: parsed,
        to: [],
        subject: m.subject || '(Sans sujet)',
        text: m.text || '',
        html: htmlArr,
        createdAt: safeIso(m.createdAt),
        seen: true
    };
}

async function deleteDropmailMessage(token, id) {
    try {
        await dropmailQuery(`
            mutation ($sessionId: String!, $mailId: String!) {
                deleteMail(sessionId: $sessionId, mailId: $mailId)
            }
        `, { sessionId: token, mailId: String(id) });
    } catch (e) {
        console.warn('Suppression DropMail ignorée:', e.message);
    }
    if (state.dropmailCache[token]) {
        delete state.dropmailCache[token][String(id)];
    }
}

// ============================================================
// API GUERRILLA MAIL (améliorée)
// ============================================================
async function guerrillaFetch(params) {
    const qs = new URLSearchParams(params).toString();
    const url = `${GUERRILLA_API}?${qs}`;
    let response;
    try {
        response = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json' } });
    } catch (err) {
        if (err.name === 'AbortError') throw new Error('Délai dépassé');
        const netErr = new Error('Réseau bloqué');
        netErr.network = true;
        throw netErr;
    }
    if (!response.ok) throw new Error(`Erreur Guerrilla ${response.status}`);
    return response.json();
}

async function createGuerrillaAccount() {
    const data = await guerrillaFetch({
        f: 'get_email_address', lang: 'fr', agent: 'MailJet'
    });
    if (!data || !data.email_addr || !data.sid_token) {
        throw new Error('Création Guerrilla échouée');
    }
    return {
        email: data.email_addr,
        provider: 'guerrilla',
        token: data.sid_token,
        tokenExpiry: Date.now() + 3600000,
        createdAt: Date.now(),
        lastUsed: Date.now(),
        password: '',
        invalid: false
    };
}

async function getGuerrillaMessages(token, account) {
    const data = await guerrillaFetch({
        f: 'check_email', seq: '0', sid_token: token
    });
    if (!data || data.auth === false) {
        throw new Error('Session Guerrilla expirée');
    }
    if (data.sid_token && data.sid_token !== token && account) {
        updateAccount(account.email, { token: data.sid_token });
    }
    if (!Array.isArray(data.list)) {
        throw new Error('Réponse Guerrilla invalide');
    }
    return data.list.map(m => ({
        id: String(m.mail_id),
        from: { name: m.mail_from || '', address: m.mail_from || '' },
        to: [],
        subject: m.mail_subject || '(Sans sujet)',
        intro: m.mail_excerpt || '',
        createdAt: safeUnixToIso(m.mail_timestamp),
        seen: String(m.mail_read) === '1'
    }));
}

async function getGuerrillaMessage(token, id) {
    const data = await guerrillaFetch({
        f: 'fetch_email', email_id: String(id), sid_token: token
    });
    if (!data || data.auth === false) {
        throw new Error('Session Guerrilla expirée');
    }
    const body = data.mail_body || data.mail_excerpt || '';
    const isHtml = /<[a-z][\s\S]*>/i.test(body);
    return {
        id: String(data.mail_id || id),
        from: { name: data.mail_from || '', address: data.mail_from || '' },
        to: [],
        subject: data.mail_subject || '(Sans sujet)',
        text: isHtml ? '' : body,
        html: isHtml ? [body] : null,
        createdAt: safeUnixToIso(data.mail_timestamp),
        seen: true
    };
}

async function deleteGuerrillaMessage(token, id) {
    await guerrillaFetch({
        f: 'del_email', 'email_ids[]': String(id), sid_token: token
    });
}

// ============================================================
// GÉNÉRATION D'ADRESSE
// ============================================================
const FIRST_NAMES = ['luna', 'max', 'leo', 'zoe', 'alex', 'nova', 'echo', 'kira', 'orion', 'vega', 'atlas', 'juno', 'lyra', 'nyx', 'aria'];
const WORDS = ['spark', 'wave', 'star', 'moon', 'sun', 'fire', 'wind', 'cloud', 'stone', 'glass', 'light', 'shadow', 'dream', 'swift'];

function generateLocalPart() {
    const name = FIRST_NAMES[Math.floor(Math.random() * FIRST_NAMES.length)];
    const word = WORDS[Math.floor(Math.random() * WORDS.length)];
    const num = Math.floor(Math.random() * 9999);
    const seps = ['', '.', '_', '-'];
    const sep = seps[Math.floor(Math.random() * seps.length)];
    return `${name}${sep}${word}${num}`;
}

function generatePassword() {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
    let pw = '';
    for (let i = 0; i < 24; i++) pw += chars.charAt(Math.floor(Math.random() * chars.length));
    return pw;
}

async function tryCreateViaMailtm(base, proxy = null) {
    const domains = await getMailtmDomains(base, proxy);
    const domain = domains[0].domain;

    let account = null;
    let lastError = null;

    for (let attempts = 0; attempts < 4 && !account; attempts++) {
        const address = `${generateLocalPart()}@${domain}`;
        const password = generatePassword();
        try {
            await createMailtmAccount(address, password, base, proxy);
            account = {
                email: address,
                password,
                provider: 'mailtm',
                apiBase: base,
                proxy,
                token: null,
                tokenExpiry: 0,
                createdAt: Date.now(),
                lastUsed: Date.now(),
                invalid: false
            };
        } catch (err) {
            lastError = err;
            if (err.network) throw err;
            if (err.status === 429) throw err;
        }
    }

    if (!account) throw lastError || new Error('Création impossible');
    return account;
}

async function createNewAddress() {
    showLoader();
    try {
        let account = null;

        // 1) mail.tm / mail.gw en direct
        for (const base of MAILTM_BASES) {
            if (account) break;
            try {
                account = await tryCreateViaMailtm(base, null);
            } catch (err) {
                console.warn('Échec direct', base, err.message);
            }
        }

        // 2) mail.tm via proxies
        const proxyAttempts = [
            { base: MAILTM_BASES[0], proxy: 'codetabs' },
            { base: MAILTM_BASES[0], proxy: 'corsproxy' }
        ];
        for (const p of proxyAttempts) {
            if (account) break;
            try {
                account = await tryCreateViaMailtm(p.base, p.proxy);
            } catch (err) {
                console.warn(`Échec proxy ${p.proxy}:`, err.message);
            }
        }

        // 3) DropMail.me (session par token, résiste aux changements d'IP)
        if (!account) {
            try {
                account = await createDropmailAccount();
            } catch (err) {
                console.warn('Échec DropMail:', err.message);
            }
        }

        // 4) Guerrilla Mail
        if (!account) {
            try {
                account = await createGuerrillaAccount();
            } catch (err) {
                console.warn('Échec Guerrilla:', err.message);
            }
        }

        if (!account) {
            throw new Error('Tous les serveurs sont bloqués. Essayez un autre navigateur ou désactivez AdBlock.');
        }

        state.accounts.unshift(account);
        saveAccounts(state.accounts);
        state.activeEmail = account.email;
        state.messages = [];
        state.currentMessageId = null;

        renderActiveEmail();
        renderMessages();
        renderAccounts();

        try {
            await refreshMessages();
        } catch (err) {
            console.error('Refresh post-création échoué:', err);
        }

        const labels = { mailtm: 'Mail.tm', dropmail: 'DropMail', guerrilla: 'Guerrilla Mail' };
        showToast(`Adresse créée (${labels[account.provider] || account.provider}) !`, 'success');
        return account;
    } catch (err) {
        console.error('Erreur création:', err);
        showToast(err.message || 'Impossible de créer une adresse', 'error');
        renderActiveEmail();
        updateStatus('error', err.message || 'Création impossible');
    } finally {
        hideLoader();
    }
}

// ============================================================
// LOGIN / TOKEN
// ============================================================
async function performMailtmLogin(account) {
    const base = account.apiBase || DEFAULT_MAILTM;
    const proxy = account.proxy || null;
    try {
        const result = await loginMailtm(account.email, account.password, base, proxy);
        updateAccount(account.email, {
            token: result.token,
            tokenExpiry: result.expiresAt,
            lastUsed: Date.now(),
            invalid: false
        });
        return result.token;
    } catch (err) {
        if (err.status === 401 || err.status === 400) {
            updateAccount(account.email, { token: null, tokenExpiry: 0, invalid: true });
            throw new Error('Identifiants invalides pour cette adresse');
        }
        throw err;
    }
}

async function ensureValidToken() {
    const account = getActiveAccount();
    if (!account) return null;

    const provider = getProvider(account);
    if (provider === 'guerrilla' || provider === 'dropmail') {
        return account.token || null;
    }

    if (account.token && account.tokenExpiry > Date.now() + TOKEN_EXPIRY_MARGIN) {
        return account.token;
    }

    try {
        return await performMailtmLogin(account);
    } catch (err) {
        return null;
    }
}

// ============================================================
// RAFRAÎCHISSEMENT
// ============================================================
async function refreshMessages(silent = false) {
    if (state.isRefreshing) return;
    if (!state.activeEmail) return;

    const account = getActiveAccount();
    if (!account) return;
    const startEmail = account.email;
    const provider = getProvider(account);

    state.isRefreshing = true;
    if (!silent) document.getElementById('btn-refresh')?.classList.add('spinning');

    try {
        let messages = [];

        if (provider === 'mailtm') {
            const base = account.apiBase || DEFAULT_MAILTM;
            const proxy = account.proxy || null;
            let token = await ensureValidToken();
            if (!token) {
                if (account.invalid) throw new Error('Cette adresse est inaccessible. Créez-en une nouvelle.');
                throw new Error('Non connecté');
            }
            try {
                messages = await getMailtmMessages(token, base, proxy);
            } catch (err) {
                if (err.status === 401) {
                    token = await performMailtmLogin(account);
                    messages = await getMailtmMessages(token, base, proxy);
                } else {
                    throw err;
                }
            }
        } else if (provider === 'dropmail') {
            messages = await getDropmailMessages(account.token);
        } else if (provider === 'guerrilla') {
            messages = await getGuerrillaMessages(account.token, account);
        }

        if (state.activeEmail !== startEmail) return;

        // Protection anti-disparition :
        // si le serveur renvoie 0 message alors qu'on en a déjà, on ne les efface pas
        if (messages.length === 0 && state.messages.length > 0) {
            if (silent) {
                updateStatus('ok');
                return;
            }
            if (provider !== 'mailtm') {
                showToast('Aucun nouveau message reçu', 'info');
                updateStatus('ok');
                return;
            }
        }

        const oldIds = new Set(state.messages.map(m => m.id));
        const newMessages = messages.filter(m => !oldIds.has(m.id));

        state.messages = messages;
        renderMessages();

        if (newMessages.length > 0 && oldIds.size > 0 && silent) {
            showToast(`${newMessages.length} nouveau${newMessages.length > 1 ? 'x' : ''} message${newMessages.length > 1 ? 's' : ''} !`, 'success');
            playNotificationSound();
        }

        updateStatus('ok');
    } catch (err) {
        console.error('Erreur rafraîchissement:', err);
        if (!silent) updateStatus('error', err.message || 'Erreur réseau');
    } finally {
        state.isRefreshing = false;
        document.getElementById('btn-refresh')?.classList.remove('spinning');
    }
}

function playNotificationSound() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        osc.type = 'sine';
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.1, ctx.currentTime + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
    } catch {}
}

function startAutoRefresh() {
    stopAutoRefresh();
    state.refreshTimer = setInterval(() => {
        if (state.activeEmail && document.visibilityState === 'visible') {
            refreshMessages(true);
        }
    }, REFRESH_INTERVAL);
}

function stopAutoRefresh() {
    if (state.refreshTimer) {
        clearInterval(state.refreshTimer);
        state.refreshTimer = null;
    }
}

// ============================================================
// RENDU
// ============================================================
function updateStatus(status, message) {
    const el = document.getElementById('status-text');
    if (!el) return;
    if (status === 'ok') el.textContent = 'En attente de nouveaux messages...';
    else if (status === 'error') el.textContent = message || 'Erreur';
    else if (status === 'loading') el.textContent = 'Chargement...';
}

function renderActiveEmail() {
    const account = getActiveAccount();
    const emailEl = document.getElementById('active-email');
    if (!account) {
        emailEl.textContent = 'Aucune adresse';
        updateStatus('error', 'Créez une nouvelle adresse');
        return;
    }
    emailEl.textContent = account.email;
    if (account.invalid) updateStatus('error', 'Adresse inaccessible');
    else updateStatus('ok');
}

function renderMessages() {
    const list = document.getElementById('messages-list');
    if (!list) return;

    if (state.messages.length === 0) {
        list.innerHTML = `
            <div class="empty-state">
                <i class="fa-regular fa-envelope-open"></i>
                <p>Aucun message pour le moment</p>
                <small>Les emails apparaîtront ici automatiquement</small>
            </div>`;
        return;
    }

    list.innerHTML = state.messages.map(msg => {
        const fromName = msg.from?.name || msg.from?.address || 'Inconnu';
        const subject = msg.subject || '(Sans sujet)';
        const intro = msg.intro || msg.text?.substring(0, 100) || '...';
        const isUnread = !msg.seen;
        const time = formatTime(msg.createdAt);

        return `
            <div class="message-item ${isUnread ? 'unread' : ''}" data-msg-id="${escapeHtml(msg.id)}">
                <div class="message-item-icon"><i class="fa-solid fa-envelope"></i></div>
                <div class="message-item-content">
                    <div class="message-item-from">${escapeHtml(fromName)}</div>
                    <div class="message-item-subject">${escapeHtml(subject)}</div>
                    <div class="message-item-preview">${escapeHtml(intro)}</div>
                </div>
                <div class="message-item-time">${time}</div>
            </div>`;
    }).join('');

    list.querySelectorAll('.message-item').forEach(el => {
        el.addEventListener('click', () => openMessage(el.dataset.msgId));
    });
}

function renderAccounts() {
    const badge = document.getElementById('accounts-count');
    if (badge) badge.textContent = state.accounts.length;

    const list = document.getElementById('accounts-list');
    if (!list) return;

    if (state.accounts.length === 0) {
        list.innerHTML = `
            <div class="empty-state" style="padding: 40px 20px;">
                <i class="fa-regular fa-folder-open"></i>
                <p>Aucune adresse enregistrée</p>
                <small>Créez votre première adresse !</small>
            </div>`;
        return;
    }

    list.innerHTML = state.accounts.map(acc => {
        const isActive = acc.email === state.activeEmail;
        const isInvalid = acc.invalid === true;
        return `
            <div class="account-item ${isActive ? 'active' : ''}" data-email="${escapeHtml(acc.email)}">
                <div class="account-item-email">${escapeHtml(acc.email)}${isInvalid ? ' <i class="fa-solid fa-triangle-exclamation" style="color:#f59e0b;" title="Identifiants invalides"></i>' : ''}</div>
                <div class="account-item-actions">
                    ${!isActive ? `<button class="account-item-switch" data-action="switch">Utiliser</button>` : ''}
                    <button class="account-item-btn" data-action="copy" title="Copier"><i class="fa-regular fa-copy"></i></button>
                    <button class="account-item-btn danger" data-action="delete" title="Supprimer"><i class="fa-solid fa-trash"></i></button>
                </div>
            </div>`;
    }).join('');

    list.querySelectorAll('.account-item').forEach(el => {
        const email = el.dataset.email;
        el.querySelector('[data-action="switch"]')?.addEventListener('click', () => switchAccount(email));
        el.querySelector('[data-action="copy"]')?.addEventListener('click', () => {
            navigator.clipboard.writeText(email).then(() => showToast('Copié !', 'success')).catch(() => showToast('Erreur copie', 'error'));
        });
        el.querySelector('[data-action="delete"]')?.addEventListener('click', () => deleteAccount(email));
    });
}

// ============================================================
// ACTIONS
// ============================================================
async function openMessage(messageId) {
    showLoader();
    try {
        const account = getActiveAccount();
        if (!account) throw new Error('Aucun compte actif');
        const provider = getProvider(account);
        let msg;

        if (provider === 'mailtm') {
            const base = account.apiBase || DEFAULT_MAILTM;
            const proxy = account.proxy || null;
            const token = await ensureValidToken();
            if (!token) throw new Error('Non connecté');
            msg = await getMailtmMessage(token, messageId, base, proxy);

            if (!msg.seen) {
                try {
                    await markMailtmSeen(token, messageId, base, proxy);
                    const localMsg = state.messages.find(m => m.id === messageId);
                    if (localMsg) localMsg.seen = true;
                    renderMessages();
                } catch (e) {
                    console.warn('Marquage lu échoué:', e);
                }
            }
        } else if (provider === 'dropmail') {
            msg = await getDropmailMessage(account.token, messageId);
            const localMsg = state.messages.find(m => m.id === messageId);
            if (localMsg) localMsg.seen = true;
            renderMessages();
        } else if (provider === 'guerrilla') {
            try {
                msg = await getGuerrillaMessage(account.token, messageId);
            } catch (e) {
                const localMsg = state.messages.find(m => m.id === messageId);
                if (localMsg) {
                    msg = {
                        id: localMsg.id,
                        from: localMsg.from,
                        to: localMsg.to || [],
                        subject: localMsg.subject,
                        text: localMsg.intro || 'Impossible de charger le contenu complet.',
                        html: null,
                        createdAt: localMsg.createdAt,
                        seen: true
                    };
                } else {
                    throw e;
                }
            }
            const localMsg = state.messages.find(m => m.id === messageId);
            if (localMsg) localMsg.seen = true;
            renderMessages();
        }

        state.currentMessageId = messageId;
        renderMessageViewer(msg);
        document.getElementById('message-modal').classList.add('show');
    } catch (err) {
        console.error('Erreur ouverture message:', err);
        showToast(err.message || 'Impossible de charger le message', 'error');
    } finally {
        hideLoader();
    }
}

function renderMessageViewer(msg) {
    document.getElementById('message-subject').textContent = msg.subject || '(Sans sujet)';

    const fromStr = msg.from
        ? (msg.from.name && msg.from.address
            ? `${msg.from.name} <${msg.from.address}>`
            : (msg.from.name || msg.from.address || '--'))
        : '--';
    document.getElementById('message-from').textContent = fromStr;

    const toStr = Array.isArray(msg.to) && msg.to.length > 0
        ? msg.to.map(t => t.name ? `${t.name} <${t.address}>` : (t.address || '')).filter(Boolean).join(', ')
        : '--';
    document.getElementById('message-to').textContent = toStr;

    const d = msg.createdAt ? new Date(msg.createdAt) : null;
    document.getElementById('message-date').textContent =
        (d && !isNaN(d.getTime())) ? d.toLocaleString('fr-FR') : '--';

    const contentEl = document.getElementById('message-content');
    contentEl.innerHTML = '';

    if (Array.isArray(msg.html) && msg.html.length > 0) {
        const htmlContent = msg.html.join('\n');
        const iframe = document.createElement('iframe');
        iframe.style.width = '100%';
        iframe.style.border = 'none';
        iframe.style.display = 'block';
        iframe.style.minHeight = '200px';
        iframe.sandbox = 'allow-same-origin';
        iframe.srcdoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><base target="_blank"><style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 16px; margin: 0; color: #0f172a; line-height: 1.6; font-size: 14px; }
            a { color: #7c3aed; }
            img { max-width: 100%; height: auto; }
            table { max-width: 100%; }
        </style></head><body>${htmlContent}</body></html>`;
        iframe.onload = () => {
            try {
                const doc = iframe.contentDocument || iframe.contentWindow.document;
                const h = doc.documentElement.scrollHeight;
                iframe.style.height = Math.min(Math.max(h, 150), 600) + 'px';
            } catch (e) {
                iframe.style.height = '400px';
            }
        };
        contentEl.appendChild(iframe);
    } else if (msg.text) {
        const pre = document.createElement('pre');
        pre.style.cssText = 'white-space: pre-wrap; word-wrap: break-word; padding: 16px; margin: 0; font-family: inherit; font-size: 14px; line-height: 1.6; color: #0f172a;';
        pre.textContent = msg.text;
        contentEl.appendChild(pre);
    } else {
        contentEl.innerHTML = '<p style="padding: 20px; color: #64748b; text-align: center;">Ce message est vide.</p>';
    }
}

async function deleteCurrentMessage() {
    if (!state.currentMessageId) return;
    if (!confirm('Supprimer ce message ?')) return;

    showLoader();
    try {
        const account = getActiveAccount();
        if (!account) throw new Error('Aucun compte actif');
        const provider = getProvider(account);
        const id = state.currentMessageId;

        if (provider === 'mailtm') {
            const base = account.apiBase || DEFAULT_MAILTM;
            const proxy = account.proxy || null;
            const token = await ensureValidToken();
            if (!token) throw new Error('Non connecté');
            await deleteMailtmMessage(token, id, base, proxy);
        } else if (provider === 'dropmail') {
            await deleteDropmailMessage(account.token, id);
        } else if (provider === 'guerrilla') {
            await deleteGuerrillaMessage(account.token, id);
        }

        state.messages = state.messages.filter(m => m.id !== id);
        state.currentMessageId = null;
        renderMessages();
        closeModal('message-modal');
        showToast('Message supprimé', 'success');
    } catch (err) {
        console.error('Erreur suppression:', err);
        showToast(err.message || 'Erreur suppression', 'error');
    } finally {
        hideLoader();
    }
}

async function switchAccount(email) {
    const target = state.accounts.find(a => a.email === email);
    if (!target) return;

    closeModal('accounts-modal');
    state.activeEmail = email;
    state.messages = [];
    state.currentMessageId = null;

    renderActiveEmail();
    renderMessages();
    renderAccounts();

    await refreshMessages();
}

async function deleteAccount(email) {
    if (!confirm(`Supprimer l'adresse ${email} ?\n\nLes messages de cette adresse ne seront plus accessibles.`)) return;

    removeAccount(email);

    if (state.activeEmail === email) {
        if (state.accounts.length > 0) {
            state.activeEmail = state.accounts[0].email;
            state.messages = [];
            state.currentMessageId = null;
            renderActiveEmail();
            renderMessages();
            await refreshMessages();
        } else {
            state.activeEmail = null;
            state.messages = [];
            state.currentMessageId = null;
            renderActiveEmail();
            renderMessages();
            await createNewAddress();
        }
    }

    renderAccounts();
    showToast('Adresse supprimée', 'success');
}

function copyActiveEmail() {
    const account = getActiveAccount();
    if (!account) {
        showToast('Aucune adresse à copier', 'error');
        return;
    }
    navigator.clipboard.writeText(account.email)
        .then(() => showToast('Adresse copiée !', 'success'))
        .catch(() => showToast('Erreur copie', 'error'));
}

// ============================================================
// INITIALISATION
// ============================================================
async function init() {
    state.accounts = loadAccounts();
    renderAccounts();

    document.getElementById('btn-copy').addEventListener('click', copyActiveEmail);
    document.getElementById('email-display').addEventListener('click', copyActiveEmail);
    document.getElementById('btn-new').addEventListener('click', createNewAddress);
    document.getElementById('btn-refresh').addEventListener('click', () => refreshMessages());
    document.getElementById('btn-accounts').addEventListener('click', () => {
        renderAccounts();
        document.getElementById('accounts-modal').classList.add('show');
    });
    document.getElementById('btn-info').addEventListener('click', () => {
        document.getElementById('info-modal').classList.add('show');
    });
    document.getElementById('btn-delete-message').addEventListener('click', deleteCurrentMessage);

    document.querySelectorAll('.modal-overlay').forEach(overlay => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.classList.remove('show');
        });
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal-overlay.show').forEach(m => m.classList.remove('show'));
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.activeEmail) {
            refreshMessages(true);
        }
    });

    if (state.accounts.length > 0) {
        state.activeEmail = state.accounts[0].email;
    }
    renderActiveEmail();

    if (state.accounts.length > 0) {
        await refreshMessages();
    } else {
        await createNewAddress();
    }

    startAutoRefresh();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

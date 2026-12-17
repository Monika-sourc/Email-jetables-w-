// ============================================================
// MAILJET - Email Jetable Gratuit (Basé sur mail.tm / mail.gw)
// ============================================================

const API_BASES = ['https://api.mail.tm', 'https://api.mail.gw'];
const DEFAULT_API_BASE = API_BASES[0];
const STORAGE_KEY = 'mailjet_accounts_v1';
const REFRESH_INTERVAL = 10000; // 10 secondes
const TOKEN_EXPIRY_MARGIN = 60000; // Marge de 1 minute avant expiration
const REQUEST_TIMEOUT = 15000; // 15 secondes max par requête

const state = {
    accounts: [],
    activeEmail: null,
    messages: [],
    currentMessageId: null,
    refreshTimer: null,
    isRefreshing: false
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

function formatTime(dateStr) {
    const date = new Date(dateStr);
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

function getAccountBase(account) {
    return (account && account.apiBase) || DEFAULT_API_BASE;
}

// ============================================================
// API MAIL.TM / MAIL.GW
// ============================================================
async function apiRequest(path, options = {}) {
    const base = options.base || DEFAULT_API_BASE;
    const url = base + path;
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

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    config.signal = controller.signal;

    let response;
    try {
        response = await fetch(url, config);
    } catch (err) {
        if (err.name === 'AbortError') {
            throw new Error('Le serveur ne répond pas. Réessayez.');
        }
        if (!navigator.onLine) {
            throw new Error('Vous êtes hors ligne. Vérifiez votre connexion.');
        }
        throw new Error('Impossible de joindre le serveur mail. Vérifiez votre connexion ou désactivez votre bloqueur de publicités.');
    } finally {
        clearTimeout(timeoutId);
    }

    if (response.status === 204) return null;
    if (response.status === 429) throw new Error('Trop de requêtes. Patientez quelques secondes.');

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

async function getDomains(base) {
    const data = await apiRequest('/domains', { base });
    const domains = data['hydra:member'] || [];
    const active = domains.filter(d => d.isActive !== false);
    if (active.length === 0) throw new Error('Aucun domaine disponible');
    return active;
}

async function findWorkingBase() {
    let lastError = null;
    for (const base of API_BASES) {
        try {
            const domains = await getDomains(base);
            return { base, domains };
        } catch (err) {
            lastError = err;
            console.warn(`API ${base} injoignable :`, err.message);
        }
    }
    throw lastError || new Error('Aucun serveur mail disponible');
}

async function createAccount(address, password, base) {
    return apiRequest('/accounts', {
        method: 'POST',
        base,
        body: { address, password }
    });
}

async function loginAccount(address, password, base) {
    const data = await apiRequest('/token', {
        method: 'POST',
        base,
        body: { address, password }
    });
    return {
        token: data.token,
        id: data.id,
        expiresAt: Date.now() + (55 * 60 * 1000) // 55 min de sécurité
    };
}

async function getMessages(token, base) {
    const data = await apiRequest('/messages?page=1', { token, base });
    return data['hydra:member'] || [];
}

async function getMessage(token, id, base) {
    return apiRequest(`/messages/${id}`, { token, base });
}

async function deleteMessage(token, id, base) {
    return apiRequest(`/messages/${id}`, { method: 'DELETE', token, base });
}

async function markMessageAsSeen(token, id, base) {
    return apiRequest(`/messages/${id}`, {
        method: 'PATCH',
        token,
        base,
        headers: { 'Content-Type': 'application/merge-patch+json' },
        body: { seen: true }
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

async function createNewAddress() {
    showLoader();
    try {
        const { base, domains } = await findWorkingBase();
        const domain = domains[0].domain;

        let account = null;
        let attempts = 0;
        let lastError = null;

        while (!account && attempts < 5) {
            attempts++;
            const localPart = generateLocalPart();
            const address = `${localPart}@${domain}`;
            const password = generatePassword();

            try {
                await createAccount(address, password, base);
                account = {
                    email: address,
                    password: password,
                    apiBase: base,
                    createdAt: Date.now(),
                    lastUsed: Date.now(),
                    token: null,
                    tokenExpiry: 0,
                    invalid: false
                };
            } catch (err) {
                lastError = err;
                // Si erreur réseau (pas de status HTTP), on arrête les tentatives
                if (!err.status) break;
            }
        }

        if (!account) {
            throw lastError || new Error('Impossible de créer une adresse');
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
            await performLogin(account);
            await refreshMessages();
        } catch (err) {
            console.error('Login post-création échoué:', err);
        }

        showToast('Nouvelle adresse créée !', 'success');
        return account;
    } catch (err) {
        console.error('Erreur création:', err);
        showToast(err.message || 'Impossible de créer une adresse', 'error');
        renderActiveEmail();
        updateStatus('error', err.message || 'Impossible de créer une adresse');
    } finally {
        hideLoader();
    }
}

// ============================================================
// LOGIN / TOKEN
// ============================================================
async function performLogin(account) {
    const base = getAccountBase(account);
    try {
        const result = await loginAccount(account.email, account.password, base);
        updateAccount(account.email, {
            token: result.token,
            tokenExpiry: result.expiresAt,
            lastUsed: Date.now(),
            invalid: false
        });
        return result.token;
    } catch (err) {
        // On ne marque "invalide" que si le serveur a rejeté les identifiants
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

    if (account.token && account.tokenExpiry > Date.now() + TOKEN_EXPIRY_MARGIN) {
        return account.token;
    }

    try {
        return await performLogin(account);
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
    const base = getAccountBase(account);

    state.isRefreshing = true;
    if (!silent) document.getElementById('btn-refresh')?.classList.add('spinning');

    try {
        let token = await ensureValidToken();
        if (!token) {
            if (account.invalid) {
                throw new Error('Cette adresse est inaccessible. Créez-en une nouvelle.');
            }
            throw new Error('Non connecté');
        }

        let messages;
        try {
            messages = await getMessages(token, base);
        } catch (err) {
            if (err.status === 401) {
                try {
                    token = await performLogin(account);
                    messages = await getMessages(token, base);
                } catch (e2) {
                    throw new Error('Session expirée. Reconnectez-vous.');
                }
            } else {
                throw err;
            }
        }

        if (state.activeEmail !== startEmail) return;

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
        if (!silent) updateStatus('error', err.message);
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
    if (account.invalid) {
        updateStatus('error', 'Adresse inaccessible');
    } else {
        updateStatus('ok');
    }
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
            <div class="message-item ${isUnread ? 'unread' : ''}" data-msg-id="${msg.id}">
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
        const base = getAccountBase(account);
        const token = await ensureValidToken();
        if (!token) throw new Error('Non connecté');

        const msg = await getMessage(token, messageId, base);
        state.currentMessageId = messageId;

        // Marquer comme lu
        if (!msg.seen) {
            try {
                await markMessageAsSeen(token, messageId, base);
                const localMsg = state.messages.find(m => m.id === messageId);
                if (localMsg) localMsg.seen = true;
                renderMessages();
            } catch (e) {
                console.warn('Marquage lu échoué:', e);
            }
        }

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

    document.getElementById('message-date').textContent = msg.createdAt
        ? new Date(msg.createdAt).toLocaleString('fr-FR')
        : '--';

    const contentEl = document.getElementById('message-content');
    contentEl.innerHTML = '';

    if (Array.isArray(msg.html) && msg.html.length > 0) {
        // Rendu HTML dans un iframe sandboxé (sécurité XSS)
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
        const base = getAccountBase(account);
        const token = await ensureValidToken();
        if (!token) throw new Error('Non connecté');

        await deleteMessage(token, state.currentMessageId, base);
        state.messages = state.messages.filter(m => m.id !== state.currentMessageId);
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

    // Bindings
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

    // Fermer les modales en cliquant sur l'overlay
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.classList.remove('show');
        });
    });

    // Touche Échap
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal-overlay.show').forEach(m => m.classList.remove('show'));
        }
    });

    // Refresh auto au retour sur l'onglet
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.activeEmail) {
            refreshMessages(true);
        }
    });

    // Afficher un état initial propre (évite "Chargement..." bloqué)
    if (state.accounts.length > 0) {
        state.activeEmail = state.accounts[0].email;
    }
    renderActiveEmail();

    // Démarrer
    if (state.accounts.length > 0) {
        await refreshMessages();
    } else {
        await createNewAddress();
    }

    // Auto-refresh
    startAutoRefresh();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

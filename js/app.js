// ============================================================
// MAILJET - Email Jetable Gratuit (Basé sur mail.tm)
// ============================================================

const API_BASE = 'https://api.mail.tm';
const STORAGE_KEY = 'mailjet_accounts_v1';
const REFRESH_INTERVAL = 10000; // 10 secondes
const TOKEN_EXPIRY_MARGIN = 60000; // Marge de 1 minute avant expiration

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
    }, 3000);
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

// ============================================================
// API MAIL.TM
// ============================================================
async function apiRequest(path, options = {}) {
    const url = API_BASE + path;
    const config = {
        method: options.method || 'GET',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...(options.headers || {})
        }
    };
    if (options.body !== undefined) config.body = JSON.stringify(options.body);
    if (options.token) config.headers['Authorization'] = `Bearer ${options.token}`;

    let response;
    try {
        response = await fetch(url, config);
    } catch (err) {
        throw new Error('Erreur réseau. Vérifiez votre connexion.');
    }

    if (response.status === 204) return null;
    if (response.status === 429) throw new Error('Trop de requêtes. Patientez.');

    let data = {};
    try { data = await response.json(); } catch {}

    if (!response.ok) {
        const msg = data['hydra:description'] || data.message || data.detail || `Erreur ${response.status}`;
        throw new Error(msg);
    }
    return data;
}

async function getDomains() {
    const data = await apiRequest('/domains');
    const domains = data['hydra:member'] || [];
    const active = domains.filter(d => d.isActive !== false);
    if (active.length === 0) throw new Error('Aucun domaine disponible');
    return active;
}

async function createAccount(address, password) {
    return apiRequest('/accounts', {
        method: 'POST',
        body: { address, password }
    });
}

async function loginAccount(address, password) {
    const data = await apiRequest('/token', {
        method: 'POST',
        body: { address, password }
    });
    return {
        token: data.token,
        id: data.id,
        expiresAt: Date.now() + (55 * 60 * 1000) // 55 min de sécurité
    };
}

async function getMessages(token) {
    const data = await apiRequest('/messages?page=1', { token });
    return data['hydra:member'] || [];
}

async function getMessage(token, id) {
    return apiRequest(`/messages/${id}`, { token });
}

async function deleteMessage(token, id) {
    return apiRequest(`/messages/${id}`, { method: 'DELETE', token });
}

async function markMessageAsSeen(token, id) {
    return apiRequest(`/messages/${id}`, {
        method: 'PATCH',
        token,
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
        const domains = await getDomains();
        const domain = domains[0].domain;
        
        let created = false;
        let attempts = 0;
        let lastError = null;
        
        while (!created && attempts < 5) {
            attempts++;
            const localPart = generateLocalPart();
            const address = `${localPart}@${domain}`;
            const password = generatePassword();
            
            try {
                await createAccount(address, password);
                created = true;
                
                const account = {
                    email: address,
                    password: password,
                    createdAt: Date.now(),
                    lastUsed: Date.now(),
                    token: null,
                    tokenExpiry: 0,
                    invalid: false
                };
                state.accounts.unshift(account);
                saveAccounts(state.accounts);
                state.activeEmail = address;
                
                await performLogin(account);
                await refreshMessages();
                renderActiveEmail();
                renderAccounts();
                showToast('Nouvelle adresse créée !', 'success');
                return account;
            } catch (err) {
                lastError = err;
                // Continue si l'adresse existe déjà
                if (attempts >= 5) throw lastError;
            }
        }
    } catch (err) {
        console.error('Erreur création:', err);
        showToast(err.message || 'Impossible de créer une adresse', 'error');
    } finally {
        hideLoader();
    }
}

// ============================================================
// LOGIN / TOKEN
// ============================================================
async function performLogin(account) {
    try {
        const result = await loginAccount(account.email, account.password);
        updateAccount(account.email, {
            token: result.token,
            tokenExpiry: result.expiresAt,
            lastUsed: Date.now(),
            invalid: false
        });
        return result.token;
    } catch (err) {
        updateAccount(account.email, { token: null, tokenExpiry: 0, invalid: true });
        throw new Error('Identifiants invalides pour cette adresse');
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
    
    state.isRefreshing = true;
    if (!silent) document.getElementById('btn-refresh')?.classList.add('spinning');
    
    try {
        const token = await ensureValidToken();
        if (!token) {
            if (account.invalid) {
                throw new Error('Cette adresse est inaccessible. Créez-en une nouvelle.');
            }
            throw new Error('Non connecté');
        }
        
        const messages = await getMessages(token);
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
    updateStatus('ok');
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
        const token = await ensureValidToken();
        if (!token) throw new Error('Non connecté');
        
        const msg = await getMessage(token, messageId);
        state.currentMessageId = messageId;
        
        // Marquer comme lu
        if (!msg.seen) {
            try {
                await markMessageAsSeen(token, messageId);
                const localMsg = state.messages.find(m => m.id === messageId);
                if (localMsg) localMsg.seen = true;

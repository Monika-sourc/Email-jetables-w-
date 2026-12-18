// ============================================================
// MAILJET - Email Jetable Gratuit (Domaine perso + Réponse + Auth + Adresse choisie)
// API : Cloudflare Worker + D1 + Resend sur zenpaybj.xyz
// ============================================================

const WORKER_API = 'https://mailjet-api.noreplyinfo-pl.workers.dev';
const CUSTOM_DOMAIN = 'zenpaybj.xyz';
const STORAGE_KEY = 'mailjet_accounts_v2';
const REFRESH_INTERVAL = 10000;
const REQUEST_TIMEOUT = 15000;

const state = {
    accounts: [],
    activeEmail: null,
    messages: [],
    currentMessageId: null,
    currentMessage: null,
    refreshTimer: null,
    isRefreshing: false,
    replyUiReady: false,
    customUiReady: false
};

// ============================================================
// STYLES GLOBAUX (Police Cabin + Interface réduite à 72% + Icônes OK)
// ============================================================
function injectGlobalStyles() {
    if (document.getElementById('mailjet-global-style')) return;
    const style = document.createElement('style');
    style.id = 'mailjet-global-style';
    style.innerHTML = `
        @import url('https://fonts.googleapis.com/css2?family=Cabin:wght@400;500;600;700&display=swap');

        /* Police Cabin pour les textes (sans toucher aux pseudo-éléments FontAwesome) */
        html, body, #app, button, input, textarea, select, div, span, p, a, h1, h2, h3, h4, small, strong, pre, label {
            font-family: 'Cabin', sans-serif !important;
        }

        /* Restaurer les polices FontAwesome pour les icônes */
        i, .fa, .fas, .far, .fab,
        .fa-solid, .fa-regular, .fa-brands {
            font-family: "Font Awesome 6 Free", "Font Awesome 6 Brands", "Font Awesome 5 Free", "Font Awesome 5 Brands" !important;
        }
        .fa-solid, .fas, i.fa-solid, i.fas {
            font-family: "Font Awesome 6 Free", "Font Awesome 5 Free" !important;
            font-weight: 900 !important;
        }
        .fa-regular, .far, i.fa-regular, i.far {
            font-family: "Font Awesome 6 Free", "Font Awesome 5 Free" !important;
            font-weight: 400 !important;
        }
        .fa-brands, .fab, i.fa-brands, i.fab {
            font-family: "Font Awesome 6 Brands", "Font Awesome 5 Brands" !important;
            font-weight: 400 !important;
        }

        /* Réduire toute l'interface #app à ~72% tout en gardant 100% de largeur mobile */
        #app {
            zoom: 0.72;
            width: calc(100% / 0.72);
            max-width: calc(720px / 0.72);
            min-height: calc(100vh / 0.72);
            margin: 0 auto;
            padding: 16px;
        }

        /* Modales légèrement plus compactes aussi */
        .modal-overlay .modal {
            zoom: 0.85;
        }
    `;
    document.head.appendChild(style);
}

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

function generateToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

// ============================================================
// STOCKAGE LOCAL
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
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ accounts, version: 2 }));
    } catch (e) {
        console.error('Erreur sauvegarde:', e);
        showToast('Stockage plein', 'error');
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
// GÉNÉRATION / VALIDATION ADRESSE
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

function extractLocalPart(raw) {
    let s = String(raw || '').trim().toLowerCase();
    if (!s) return { local: '', error: 'Entrez une adresse' };

    if (s.includes('@')) {
        const [local, domain] = s.split('@');
        if (domain && domain !== CUSTOM_DOMAIN) {
            return { local: '', error: `Le domaine est fixe : @${CUSTOM_DOMAIN}` };
        }
        s = local;
    }
    return { local: s, error: null };
}

function isValidLocalPart(local) {
    if (!local) return false;
    if (local.length < 3 || local.length > 30) return false;
    if (!/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(local)) return false;
    if (local.includes('..')) return false;
    return true;
}

async function registerAddress(email, token) {
    await workerFetch('/register', {
        method: 'POST',
        token,
        body: { email }
    });
}

async function addAccountToState(email, token) {
    const account = {
        email,
        provider: 'custom',
        token,
        createdAt: Date.now(),
        lastUsed: Date.now(),
        invalid: false
    };
    state.accounts.unshift(account);
    saveAccounts(state.accounts);
    state.activeEmail = account.email;
    state.messages = [];
    state.currentMessageId = null;
    state.currentMessage = null;

    renderActiveEmail();
    renderMessages();
    renderAccounts();

    refreshMessages(true);
    return account;
}

async function createNewAddress() {
    const email = `${generateLocalPart()}@${CUSTOM_DOMAIN}`;
    const token = generateToken();

    try {
        await registerAddress(email, token);
    } catch (err) {
        console.error('Erreur inscription adresse:', err);
        showToast(err.message || 'Impossible de créer une adresse', 'error');
        return null;
    }

    await addAccountToState(email, token);
    showToast(`Nouvelle adresse @${CUSTOM_DOMAIN} créée !`, 'success');
    return getActiveAccount();
}

async function createCustomAddress(rawLocal) {
    const { local, error } = extractLocalPart(rawLocal);
    if (error) { showToast(error, 'error'); return null; }

    const localClean = local.trim();
    if (!isValidLocalPart(localClean)) {
        showToast('Format invalide : 3-30 caractères, lettres/chiffres/._-', 'error');
        return null;
    }

    const email = `${localClean}@${CUSTOM_DOMAIN}`;

    const existing = state.accounts.find(a => a.email.toLowerCase() === email.toLowerCase());
    if (existing) {
        showToast('Adresse déjà dans votre liste', 'info');
        await switchAccount(existing.email);
        return existing;
    }

    const token = generateToken();
    showLoader();
    try {
        await registerAddress(email, token);
    } catch (err) {
        console.error('Erreur inscription adresse perso:', err);
        if (err.status === 409) {
            showToast('Cette adresse est déjà utilisée sur un autre appareil', 'error');
        } else {
            showToast(err.message || 'Impossible de créer cette adresse', 'error');
        }
        return null;
    } finally {
        hideLoader();
    }

    await addAccountToState(email, token);
    showToast(`Adresse ${email} créée !`, 'success');
    return getActiveAccount();
}

// ============================================================
// API CLOUDFLARE WORKER
// ============================================================
async function workerFetch(path, options = {}) {
    const url = WORKER_API + path;
    const config = {
        method: options.method || 'GET',
        headers: {
            'Accept': 'application/json',
            ...(options.headers || {})
        }
    };

    if (options.token) config.headers['X-Auth-Token'] = options.token;
    if (options.body !== undefined) {
        config.headers['Content-Type'] = 'application/json';
        config.body = JSON.stringify(options.body);
    }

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
            throw new Error('Vous êtes hors ligne.');
        }
        throw new Error('Impossible de joindre le serveur mail.');
    } finally {
        clearTimeout(timeoutId);
    }

    let data = {};
    try { data = await response.json(); } catch {}

    if (!response.ok) {
        const msg = data.error || `Erreur ${response.status}`;
        const error = new Error(msg);
        error.status = response.status;
        throw error;
    }
    return data;
}

async function getMessagesFromWorker(email, token) {
    const data = await workerFetch(`/messages?to=${encodeURIComponent(email)}`, { token });
    return Array.isArray(data.messages) ? data.messages : [];
}

async function getMessageFromWorker(id, email, token) {
    return workerFetch(`/message?id=${encodeURIComponent(id)}&to=${encodeURIComponent(email)}`, { token });
}

async function markMessageAsSeenWorker(id, email, token) {
    return workerFetch(`/message/seen?id=${encodeURIComponent(id)}&to=${encodeURIComponent(email)}`, { method: 'PATCH', token });
}

async function deleteMessageWorker(id, email, token) {
    return workerFetch(`/message?id=${encodeURIComponent(id)}&to=${encodeURIComponent(email)}`, { method: 'DELETE', token });
}

async function sendReplyFromWorker(payload, token) {
    return workerFetch('/send', { method: 'POST', body: payload, token });
}

// ============================================================
// MIGRATION : ajoute un token aux anciennes adresses
// ============================================================
async function migrateAccountsTokens() {
    let changed = false;
    for (const acc of state.accounts) {
        if (acc.token && !acc.needsRegister) continue;
        const token = acc.token || generateToken();
        try {
            await registerAddress(acc.email, token);
            acc.token = token;
            acc.needsRegister = false;
            acc.invalid = false;
            changed = true;
        } catch (err) {
            if (err.status === 409) {
                acc.token = token;
                acc.needsRegister = false;
                acc.invalid = true;
                changed = true;
            } else {
                acc.token = token;
                acc.needsRegister = true;
                changed = true;
            }
        }
    }
    if (changed) saveAccounts(state.accounts);
}

// ============================================================
// UI ADRESSE PERSONNALISÉE (compacte sur 1 ligne)
// ============================================================
function setupCustomAddressUi() {
    if (state.customUiReady) return;
    const emailCard = document.querySelector('.email-card');
    const actions = document.querySelector('.email-actions');
    if (!emailCard || !actions) return;
    if (document.getElementById('custom-address-box')) { state.customUiReady = true; return; }

    const box = document.createElement('div');
    box.id = 'custom-address-box';
    box.style.cssText = `
        margin-top: 10px;
        padding: 8px;
        background: rgba(255,255,255,0.12);
        border: 1px solid rgba(255,255,255,0.3);
        border-radius: 8px;
        display: flex;
        flex-wrap: nowrap;
        gap: 6px;
        align-items: center;
        width: 100%;
        box-sizing: border-box;
    `;
    box.innerHTML = `
        <input id="custom-local-input" type="text" placeholder="mon.adresse"
            autocomplete="off" spellcheck="false"
            style="flex:1; min-width:0; padding:8px 10px; border:none; border-radius:6px; font-size:13px; color:#0f172a; outline:none; background:#ffffff;">
        <span style="color:#ffffff; font-size:13px; font-weight:600; white-space:nowrap;">@${CUSTOM_DOMAIN}</span>
        <button id="btn-create-custom" type="button"
            style="padding:8px 12px; border:none; border-radius:6px; background:#ffffff; color:#5b21b6; font-weight:700; font-size:13px; cursor:pointer; white-space:nowrap;">
            Créer
        </button>
    `;

    actions.parentNode.insertBefore(box, actions.nextSibling);

    const input = document.getElementById('custom-local-input');
    const btn = document.getElementById('btn-create-custom');

    const submit = async () => {
        const value = input.value;
        if (!value.trim()) { showToast('Entrez le nom de votre adresse', 'error'); return; }
        btn.disabled = true;
        const old = btn.textContent;
        btn.textContent = '...';
        try {
            const acc = await createCustomAddress(value);
            if (acc) input.value = '';
        } finally {
            btn.disabled = false;
            btn.textContent = old;
        }
    };

    btn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
    });

    state.customUiReady = true;
}

// ============================================================
// UI RÉPONSE (injectée dynamiquement)
// ============================================================
function setupReplyUi() {
    if (state.replyUiReady) return;
    const modal = document.querySelector('#message-modal .modal');
    const footer = document.querySelector('#message-modal .modal-footer');
    const body = document.querySelector('#message-modal .modal-body');
    if (!modal || !footer || !body) return;

    if (!document.getElementById('btn-reply-message')) {
        const replyBtn = document.createElement('button');
        replyBtn.id = 'btn-reply-message';
        replyBtn.className = 'btn-primary';
        replyBtn.style.cssText = 'background:#7c3aed;color:#fff;';
        replyBtn.innerHTML = '<i class="fa-solid fa-reply"></i> Répondre';
        footer.insertBefore(replyBtn, footer.firstChild);
        replyBtn.addEventListener('click', openReplyBox);
    }

    if (!document.getElementById('reply-box')) {
        const box = document.createElement('div');
        box.id = 'reply-box';
        box.style.cssText = 'display:none;margin-top:16px;padding-top:16px;border-top:1px dashed #e2e8f0;';
        box.innerHTML = `
            <div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:8px;">
                <i class="fa-solid fa-reply" style="color:#7c3aed;"></i> Répondre à l'expéditeur
            </div>
            <div id="reply-from-info" style="font-size:12px;color:#64748b;margin-bottom:8px;"></div>
            <textarea id="reply-text" rows="4" placeholder="Écrivez votre réponse..."
                style="width:100%;padding:12px;border:1px solid #e2e8f0;border-radius:10px;font-family:inherit;font-size:14px;resize:vertical;outline:none;color:#0f172a;"></textarea>
            <div style="display:flex;gap:10px;margin-top:10px;">
                <button id="btn-send-reply" class="btn-primary" style="background:#7c3aed;color:#fff;">
                    <i class="fa-solid fa-paper-plane"></i> Envoyer
                </button>
                <button id="btn-cancel-reply" class="btn-secondary" style="background:#f1f5f9;color:#0f172a;border:1px solid #e2e8f0;">
                    Annuler
                </button>
            </div>
        `;
        body.appendChild(box);

        document.getElementById('btn-cancel-reply').addEventListener('click', closeReplyBox);
        document.getElementById('btn-send-reply').addEventListener('click', sendCurrentReply);
    }

    state.replyUiReady = true;
}

function openReplyBox() {
    if (!state.currentMessage) return;
    setupReplyUi();

    const msg = state.currentMessage;
    const toAddress = msg.from?.address || '';
    const account = getActiveAccount();

    if (!toAddress || !toAddress.includes('@')) {
        showToast("Impossible de répondre : expéditeur inconnu", 'error');
        return;
    }
    if (!account || !account.token) {
        showToast("Aucune adresse active valide", 'error');
        return;
    }

    const info = document.getElementById('reply-from-info');
    if (info) {
        info.innerHTML = `De : <strong>${escapeHtml(account.email)}</strong> &nbsp;→&nbsp; À : <strong>${escapeHtml(toAddress)}</strong>`;
    }

    const textarea = document.getElementById('reply-text');
    if (textarea) {
        textarea.value = '';
        textarea.focus();
    }

    const box = document.getElementById('reply-box');
    if (box) {
        box.style.display = 'block';
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

function closeReplyBox() {
    const box = document.getElementById('reply-box');
    if (box) box.style.display = 'none';
}

async function sendCurrentReply() {
    const msg = state.currentMessage;
    const account = getActiveAccount();
    const textarea = document.getElementById('reply-text');
    if (!msg || !account || !textarea) return;

    const replyText = textarea.value.trim();
    if (!replyText) {
        showToast('Écrivez un message avant d’envoyer', 'error');
        return;
    }

    const toAddress = msg.from?.address;
    if (!toAddress) {
        showToast('Adresse destinataire introuvable', 'error');
        return;
    }

    const originalSubject = msg.subject || '(Sans sujet)';
    const subject = /^re\s*:/i.test(originalSubject) ? originalSubject : `Re: ${originalSubject}`;

    const btn = document.getElementById('btn-send-reply');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Envoi...'; }

    showLoader();
    try {
        await sendReplyFromWorker({
            fromLocal: account.email,
            fromName: 'MailJet',
            to: toAddress,
            subject,
            text: replyText,
            replyTo: account.email
        }, account.token);
        showToast('Réponse envoyée !', 'success');
        textarea.value = '';
        closeReplyBox();
    } catch (err) {
        console.error('Erreur envoi réponse:', err);
        showToast(err.message || "Impossible d'envoyer la réponse", 'error');
    } finally {
        hideLoader();
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Envoyer'; }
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
    if (!account.token) {
        if (!silent) updateStatus('error', 'Adresse non initialisée. Rechargez la page.');
        return;
    }
    const startEmail = account.email;

    state.isRefreshing = true;
    if (!silent) document.getElementById('btn-refresh')?.classList.add('spinning');

    try {
        const messages = await getMessagesFromWorker(account.email, account.token);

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
        if (err.status === 403 && account) {
            account.invalid = true;
            saveAccounts(state.accounts);
            renderAccounts();
        }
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
                <div class="account-item-email">${escapeHtml(acc.email)}${isInvalid ? ' <i class="fa-solid fa-triangle-exclamation" style="color:#f59e0b;" title="Adresse non valide"></i>' : ''}</div>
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
        if (!account || !account.token) throw new Error('Aucune adresse active valide');

        const msg = await getMessageFromWorker(messageId, account.email, account.token);
        state.currentMessageId = messageId;
        state.currentMessage = msg;

        if (!msg.seen) {
            try {
                await markMessageAsSeenWorker(messageId, account.email, account.token);
                const localMsg = state.messages.find(m => m.id === messageId);
                if (localMsg) localMsg.seen = true;
                renderMessages();
            } catch (e) {
                console.warn('Marquage lu échoué:', e);
            }
        }

        setupReplyUi();
        closeReplyBox();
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

    const isMobile = window.innerWidth <= 520;
    const maxBoxHeight = isMobile ? 280 : 450;

    if (Array.isArray(msg.html) && msg.html.length > 0) {
        const htmlContent = msg.html.join('\n');
        const iframe = document.createElement('iframe');
        iframe.style.width = '100%';
        iframe.style.border = 'none';
        iframe.style.display = 'block';
        iframe.style.height = Math.min(maxBoxHeight, 240) + 'px';
        iframe.style.overflow = 'auto';
        iframe.setAttribute('scrolling', 'yes');
        iframe.sandbox = 'allow-same-origin';
        iframe.srcdoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank"><style>
            html, body { margin: 0; padding: 0; }
            body { font-family: 'Cabin', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 14px; color: #0f172a; line-height: 1.6; font-size: 14px; overflow-x: hidden; }
            a { color: #7c3aed; }
            img { max-width: 100%; height: auto; }
            table { max-width: 100%; }
        </style></head><body>${htmlContent}</body></html>`;
        iframe.onload = () => {
            try {
                const doc = iframe.contentDocument || iframe.contentWindow.document;
                const h = doc.documentElement.scrollHeight;
                iframe.style.height = Math.min(Math.max(h, 140), maxBoxHeight) + 'px';
            } catch (e) {
                iframe.style.height = maxBoxHeight + 'px';
            }
        };
        contentEl.appendChild(iframe);
    } else if (msg.text) {
        const pre = document.createElement('pre');
        pre.style.cssText = `white-space: pre-wrap; word-wrap: break-word; padding: 14px; margin: 0; font-family: inherit; font-size: 14px; line-height: 1.6; color: #0f172a; max-height: ${maxBoxHeight}px; overflow-y: auto;`;
        pre.textContent = msg.text;
        contentEl.appendChild(pre);
    } else {
        contentEl.innerHTML = '<p style="padding: 20px; color: #64748b; text-align: center;">Ce message est vide.</p>';
    }
}

async function deleteCurrentMessage() {
    if (!state.currentMessageId) return;
    if (!confirm('Supprimer ce message ?')) return;

    const account = getActiveAccount();
    if (!account || !account.token) {
        showToast('Aucune adresse active valide', 'error');
        return;
    }

    showLoader();
    try {
        await deleteMessageWorker(state.currentMessageId, account.email, account.token);
        state.messages = state.messages.filter(m => m.id !== state.currentMessageId);
        state.currentMessageId = null;
        state.currentMessage = null;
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
    state.currentMessage = null;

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
            state.currentMessage = null;
            renderActiveEmail();
            renderMessages();
            await refreshMessages();
        } else {
            state.activeEmail = null;
            state.messages = [];
            state.currentMessageId = null;
            state.currentMessage = null;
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
    injectGlobalStyles();

    state.accounts = loadAccounts().filter(a => a.provider === 'custom' || (a.email && a.email.endsWith('@' + CUSTOM_DOMAIN)));
    renderAccounts();

    document.getElementById('btn-copy').addEventListener('click', copyActiveEmail);
    document.getElementById('email-display').addEventListener('click', copyActiveEmail);
    document.getElementById('btn-new').addEventListener('click', () => createNewAddress());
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

    setupCustomAddressUi();

    if (state.accounts.length > 0) {
        showLoader();
        try {
            await migrateAccountsTokens();
        } finally {
            hideLoader();
        }
        renderAccounts();
    }

    if (state.accounts.length > 0) {
        state.activeEmail = state.accounts[0].email;
        renderActiveEmail();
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

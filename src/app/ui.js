/*
 * Toasts, screen reader announcements, and the info and confirm dialogs.
 */
import {APP_TIMINGS} from '../lib/constants.js';
import {S, el} from './state.js';

// ==========================================
// MICRO-INTERACTIONS & TOASTS (B6)
// ==========================================
export const showToast = (messageKey, type = 'success', fallback = "") => {
    const container = el("toast-container");
    if (!container) return;

    const toast = document.createElement("div");
    const bgClass = type === 'success' ? 'bg-emerald-500' : (type === 'error' ? 'bg-rose-500' : 'bg-slate-800 dark:bg-slate-200');
    const textClass = type === 'neutral' ? 'text-white dark:text-slate-900' : 'text-white';

    toast.className = `px-4 py-2 rounded-full shadow-lg text-xs font-bold tracking-wide animate-fade-in ${bgClass} ${textClass}`;
    toast.textContent = S(messageKey, fallback);

    container.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(10px)';
        toast.style.transition = 'all 0.3s ease';
        setTimeout(() => toast.remove(), APP_TIMINGS.TOAST_FADE_MS);
    }, APP_TIMINGS.TOAST_VISIBLE_MS);
};

// Accessibility: Announce to screen readers
export const announce = (msg) => {
    const announcerNode = el("sr-announcer");
    if (announcerNode) {
        announcerNode.innerText = ""; // Clear
        setTimeout(() => announcerNode.innerText = msg, APP_TIMINGS.ANNOUNCER_UPDATE_MS); // Force re-read
    }
};

export const showInfoModal = (titleKey, messageKey) => {
    const container = document.createElement("div");
    const modal = document.createElement("div");
    modal.id = "customInfoModal";
    modal.className = "fixed inset-0 flex items-center justify-center p-4 animate-fade-in";
    modal.style.zIndex = "99999";

    const backdrop = document.createElement("div");
    backdrop.className = "absolute inset-0 bg-slate-900/60 backdrop-blur-sm modal-backdrop";
    modal.appendChild(backdrop);

    const card = document.createElement("div");
    card.className = "relative w-full max-w-sm bg-white dark:bg-[#1a1617] rounded-3xl p-6 shadow-2xl border border-rose-100 dark:border-rose-900/30 text-center";

    const icon = document.createElement("div");
    icon.className = "w-10 h-10 bg-slate-50 dark:bg-white/5 text-slate-400 rounded-full flex items-center justify-center mx-auto mb-4 text-lg";
    icon.textContent = "ℹ️";
    card.appendChild(icon);

    const title = document.createElement("h3");
    title.className = "text-lg font-bold text-slate-700 dark:text-slate-200 mb-2";
    title.textContent = S(titleKey);
    card.appendChild(title);

    const message = document.createElement("p");
    message.className = "text-xs text-slate-500 dark:text-slate-400 mb-6 leading-relaxed";
    message.textContent = S(messageKey);
    card.appendChild(message);

    const closeBtn = document.createElement("button");
    closeBtn.className = "modal-close-btn w-full py-3 text-xs text-white bg-rose-500 font-bold uppercase rounded-full shadow-lg shadow-rose-500/30 active:scale-95 transition-transform";
    closeBtn.setAttribute("data-i18n-aria", "aria_close");
    closeBtn.textContent = S("btn_close");
    card.appendChild(closeBtn);

    modal.appendChild(card);
    container.appendChild(modal);
    document.body.appendChild(container);

    // Bind events after adding to DOM
    backdrop.addEventListener('click', closeInfoModal);
    closeBtn.addEventListener('click', closeInfoModal);
};

export const closeInfoModal = () => {
    const modal = document.getElementById("customInfoModal");
    if (modal) modal.parentElement.remove();
};

export const showConfirmModal = (titleKey, messageKey, confirmBtnKey, onConfirmCallback) => {
    if (el("customConfirmModal")) return;

    const container = document.createElement("div");
    const modal = document.createElement("div");
    modal.id = "customConfirmModal";
    modal.className = "fixed inset-0 flex items-center justify-center p-4 animate-fade-in";
    // Above the lock screen (100000): "Emergency Reset" asks from there.
    modal.style.zIndex = "100001";

    const backdrop = document.createElement("div");
    backdrop.className = "absolute inset-0 bg-slate-900/60 backdrop-blur-sm modal-backdrop";
    modal.appendChild(backdrop);

    const card = document.createElement("div");
    card.className = "relative w-full max-w-sm bg-white dark:bg-[#1a1617] rounded-3xl p-6 shadow-2xl border border-rose-100 dark:border-rose-900/30 text-center";

    const icon = document.createElement("div");
    icon.className = "w-12 h-12 bg-rose-50 dark:bg-rose-900/20 text-rose-500 rounded-full flex items-center justify-center mx-auto mb-4 text-xl";
    icon.textContent = "⚠️";
    card.appendChild(icon);

    const title = document.createElement("h3");
    title.className = "text-lg font-bold text-slate-700 dark:text-slate-200 mb-2";
    title.textContent = S(titleKey);
    card.appendChild(title);

    const message = document.createElement("p");
    message.className = "text-xs text-slate-500 dark:text-slate-400 mb-6 leading-relaxed";
    message.textContent = S(messageKey);
    card.appendChild(message);

    const btnRow = document.createElement("div");
    btnRow.className = "flex gap-2";

    const cancelBtn = document.createElement("button");
    cancelBtn.className = "modal-cancel-btn flex-1 py-3 text-xs text-slate-500 font-bold uppercase rounded-full border border-slate-200 dark:border-white/10 hover:bg-slate-50 dark:hover:bg-white/5 transition-colors";
    cancelBtn.setAttribute("data-i18n-aria", "aria_close");
    cancelBtn.textContent = S("btn_cancel");
    btnRow.appendChild(cancelBtn);

    const confirmBtn = document.createElement("button");
    confirmBtn.className = "modal-confirm-btn flex-1 py-3 text-xs text-white bg-rose-500 font-bold uppercase rounded-full shadow-lg shadow-rose-500/30 transition-transform active:scale-95";
    confirmBtn.textContent = S(confirmBtnKey);
    btnRow.appendChild(confirmBtn);

    card.appendChild(btnRow);
    modal.appendChild(card);
    container.appendChild(modal);
    document.body.appendChild(container);

    // Bind events
    backdrop.addEventListener('click', closeConfirmModal);
    cancelBtn.addEventListener('click', closeConfirmModal);
    confirmBtn.addEventListener('click', () => {
        closeConfirmModal();
        onConfirmCallback();
    });
};

export const closeConfirmModal = () => {
    const modal = document.getElementById("customConfirmModal");
    if (modal) modal.parentElement.remove();
};

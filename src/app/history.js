/*
 * The full history list: averages, entries, change and delete.
 */
import {STORES} from '../lib/db.js';
import {App, S, el, formatDateTime} from './state.js';
import {syncStatusStateUI} from './status.js';
import {commitChange} from './storage.js';
import {showConfirmModal, showToast} from './ui.js';

export function renderFullInsights() {
    const fullList = el("fullHistoryList");
    if (!fullList) return;

    if (App.history.length === 0) {
        fullList.replaceChildren();
        const empty = document.createElement("div");
        empty.className = "text-center text-slate-400 text-sm py-12 italic";
        empty.textContent = S("no_history");
        fullList.appendChild(empty);
        return;
    }

    const fragment = document.createDocumentFragment();
    App.history.forEach((entry, index) => {
        const label = entry.status === 'hayd' ? S("status_hayd") : S("status_purity");
        const color = entry.status === 'hayd' ? 'text-rose-600 dark:text-rose-200' : 'text-amber-700 dark:text-amber-100';
        const bgClass = entry.status === 'hayd' ? 'bg-rose-50 dark:bg-rose-900/10 border-rose-100 dark:border-rose-900/20' : 'bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/20';

        const row = document.createElement("div");
        row.className = `p-4 rounded-3xl ${bgClass} border flex justify-between items-center animate-fade-in mb-2 group`;

        const left = document.createElement("div");
        left.className = "flex flex-col";

        const status = document.createElement("span");
        status.className = `text-sm font-bold ${color}`;
        status.textContent = label;
        left.appendChild(status);

        const when = document.createElement("span");
        when.className = "text-xs text-slate-500 dark:text-slate-400 font-medium";
        when.textContent = formatDateTime(entry.time);
        left.appendChild(when);

        // Two labelled buttons, 44 px: change the time, or delete.
        const entryName = `${label}, ${formatDateTime(entry.time)}`;
        const makeButton = (attr, iconText, ariaKey) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "w-11 h-11 flex items-center justify-center rounded-full bg-white/70 dark:bg-white/5 border border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-300 hover:text-rose-500 transition-all";
            btn.setAttribute(attr, String(index));
            btn.setAttribute("aria-label", S(ariaKey).replace("%entry%", entryName));
            const icon = document.createElement("span");
            icon.setAttribute("aria-hidden", "true");
            icon.className = "text-base";
            icon.textContent = iconText;
            btn.appendChild(icon);
            return btn;
        };
        const buttons = document.createElement("div");
        buttons.className = "flex gap-2 shrink-0";
        buttons.appendChild(makeButton("data-edit-index", "✎", "aria_change_time"));
        buttons.appendChild(makeButton("data-delete-index", "🗑️", "aria_delete_entry"));

        row.appendChild(left);
        row.appendChild(buttons);
        fragment.appendChild(row);
    });
    fullList.replaceChildren(fragment);
}

export async function deleteSpecificEntry(index) {
    showConfirmModal("delete_title", "delete_confirm", "btn_delete", async () => {
        const saved = await commitChange([STORES.HISTORY, STORES.STATUS], () => {
            App.history.splice(index, 1);

            // If we deleted the "active" status (index 0), update current app state
            if (index === 0) {
                if (App.history.length > 0) {
                    App.status = App.history[0].status;
                    App.lastChanged = App.history[0].time;
                } else {
                    App.status = "purity";
                    App.lastChanged = new Date().toISOString();
                }
            }
        });
        syncStatusStateUI({includeHistory: true});
        if (saved) showToast("toast_entry_deleted", "neutral");
    });
}

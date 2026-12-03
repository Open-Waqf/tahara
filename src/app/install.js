/*
 * The install banner, the service worker and the update toast (website only), and the version.
 */
import {APP_TIMINGS} from '../lib/constants.js';
import {S, el} from './state.js';

// ==========================================
// 8. INSTALL & INIT
// ==========================================
let deferredPrompt;

export function checkInstall() {
    if (window.Capacitor && window.Capacitor.isNativePlatform()) return;
    if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true) return;
    const lastDismiss = localStorage.getItem("tahara_install_dismissed");
    if (lastDismiss && (new Date() - new Date(lastDismiss)) < (7 * 24 * 60 * 60 * 1000)) return;
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    if (isIOS) showInstallBanner("ios");
}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    showInstallBanner("android");
});

function showInstallBanner(platform) {
    const banner = el("installBanner");
    const iosText = el("iosInstallText");
    const androidBtn = el("androidInstallBtn");
    if (!banner) return;
    if (platform === "ios") {
        iosText.classList.remove("hidden");
        const rawText = S("install_ios_desc");
        iosText.replaceChildren();
        const parts = rawText.split(/(%share_icon%|%plus_icon%)/g);
        for (const part of parts) {
            if (!part) continue;
            if (part === "%share_icon%") {
                const shareIcon = document.createElement("span");
                shareIcon.className = "text-blue-500 text-base";
                shareIcon.textContent = "⎋";
                iosText.appendChild(shareIcon);
                continue;
            }
            if (part === "%plus_icon%") {
                const plusIcon = document.createElement("span");
                plusIcon.className = "text-slate-700 dark:text-slate-300 font-bold text-base";
                plusIcon.textContent = "⊞";
                iosText.appendChild(plusIcon);
                continue;
            }
            iosText.appendChild(document.createTextNode(part));
        }
    } else {
        androidBtn.classList.remove("hidden");
        androidBtn.onclick = async () => {
            if (deferredPrompt) {
                deferredPrompt.prompt();
                const {outcome} = await deferredPrompt.userChoice;
                if (outcome === 'accepted') dismissInstall();
                deferredPrompt = null;
            }
        };
    }
    banner.classList.remove("hidden");
    setTimeout(() => banner.classList.remove("translate-y-20"), APP_TIMINGS.INSTALL_BANNER_ANIMATE_MS);
}

export const dismissInstall = () => {
    const banner = el("installBanner");
    banner.classList.add("translate-y-20");
    setTimeout(() => banner.classList.add("hidden"), APP_TIMINGS.INSTALL_BANNER_HIDE_MS);
    localStorage.setItem("tahara_install_dismissed", new Date().toISOString());
};

export async function checkVersion() {
    try {
        const swRes = await fetch("sw.js");
        const text = await swRes.text();
        const match = text.match(/CACHE_NAME\s*=\s*["']([^"']+)["']/);
        const ver = match ? match[1].replace("tahara-", "") : "Dev";
        const vEl = el("appVersion");
        if (vEl) vEl.innerText = ver;
    } catch (e) {
    }
}

/* =========================================
   SERVICE WORKER SETUP (Updates & Offline)
   ========================================= */

// 1. Define the function
let userApprovedRefresh = false;

export function initServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    // Don't run SW on native Capacitor (it handles its own caching)
    if (window.Capacitor && window.Capacitor.isNativePlatform()) return;

    navigator.serviceWorker.register("sw.js").then((reg) => {
        console.log("✅ SW Registered");

        // 1. If a worker is already waiting (user refreshed but didn't click update before)
        if (reg.waiting) {
            showUpdateToast(reg);
        }

        // 2. If a new worker is discovered
        reg.addEventListener("updatefound", () => {
            const newWorker = reg.installing;
            newWorker.addEventListener("statechange", () => {
                if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                    showUpdateToast(reg);
                }
            });
        });
    });

    // 3. The actual reload trigger
    navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (userApprovedRefresh) {
            window.location.reload();
        }
    });
}

function showUpdateToast(reg) {
    const container = el("toast-container");
    if (!container || el("update-toast")) return;

    const toast = document.createElement("div");
    toast.id = "update-toast";

    toast.className = "w-full max-w-sm p-4 rounded-2xl shadow-2xl flex justify-between items-center pointer-events-auto bg-white dark:bg-[#2d2426] text-slate-700 dark:text-rose-100 border border-slate-200 dark:border-white/10 animate-fade-in";
    const content = document.createElement("div");
    content.className = "flex flex-col";
    const appName = document.createElement("span");
    appName.className = "text-xs uppercase tracking-widest opacity-70";
    appName.textContent = S("app_title");
    const updateLabel = document.createElement("span");
    updateLabel.className = "text-xs font-bold";
    updateLabel.textContent = S("update_available");
    content.appendChild(appName);
    content.appendChild(updateLabel);
    toast.appendChild(content);

    const refreshBtn = document.createElement("button");
    refreshBtn.id = "execRefresh";
    refreshBtn.className = "bg-rose-500 hover:bg-rose-600 text-white px-6 py-2 rounded-full text-xs font-black shadow-lg active:scale-95 transition-all";
    refreshBtn.textContent = S("btn_refresh");
    toast.appendChild(refreshBtn);
    container.appendChild(toast);

    const btn = el("execRefresh");
    btn.onclick = (e) => {
        e.stopPropagation(); // Prevent the click from bubbling up
        userApprovedRefresh = true;

        const worker = reg.waiting || reg.installing || reg.active;
        if (worker) {
            worker.postMessage({type: 'SKIP_WAITING'});
            // Force reload if SW is stubborn
            setTimeout(() => window.location.reload(), APP_TIMINGS.SW_RELOAD_FALLBACK_MS);
        } else {
            window.location.reload();
        }
    };
}

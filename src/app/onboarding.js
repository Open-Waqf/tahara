/*
 * The first-start guide, with the school choice.
 */
import {APP_TIMINGS} from '../lib/constants.js';
import {App, S, el} from './state.js';

// ==========================================
// ONBOARDING LOGIC (B2)
// ==========================================
let currentOnbStep = 1;

// A school counts as chosen only once the user picked it (or picked it before).
const schoolChosen = () => localStorage.getItem("tahara_madhhab") !== null;

export function markOnboardingSchool() {
    document.querySelectorAll("#onbSchools [data-madhhab]").forEach((option) => {
        const checked = schoolChosen() && option.getAttribute("data-madhhab") === App.madhhab;
        option.setAttribute("aria-checked", String(checked));
    });
}

export const startOnboarding = () => {
    currentOnbStep = 1;
    markOnboardingSchool();
    updateOnboardingUI();
    const modal = el("onboardingModal");
    if (modal) {
        modal.classList.remove("hidden");
        // Tiny delay to allow display block to apply before animating opacity
        setTimeout(() => modal.classList.remove("opacity-0"), APP_TIMINGS.ONBOARDING_FADE_IN_DELAY_MS);
    }
};

export const nextOnboardingStep = () => {
    if (currentOnbStep === 2 && !schoolChosen()) return;
    if (currentOnbStep < 3) {
        currentOnbStep++;
        updateOnboardingUI();
        const title = document.querySelector(`#onb-step-${currentOnbStep} h2`);
        if (title) {
            title.setAttribute("tabindex", "-1");
            title.focus();
        }
    } else {
        finishOnboarding();
    }
};

function finishOnboarding() {
    localStorage.setItem("tahara_onboarded", "true");
    const modal = el("onboardingModal");
    if (modal) {
        modal.classList.add("opacity-0");
        setTimeout(() => modal.classList.add("hidden"), APP_TIMINGS.ONBOARDING_HIDE_MS);
    }
}

export function updateOnboardingUI() {
    // Hide all steps
    document.querySelectorAll(".onb-step").forEach(s => s.classList.add("hidden"));
    // Show current step
    const step = el(`onb-step-${currentOnbStep}`);
    if (step) step.classList.remove("hidden");

    // Update indicator dots
    const dots = document.querySelectorAll(".onb-dot");
    dots.forEach((d, i) => {
        if (i === currentOnbStep - 1) {
            d.classList.remove("bg-slate-200", "dark:bg-white/10");
            d.classList.add("bg-rose-500");
        } else {
            d.classList.add("bg-slate-200", "dark:bg-white/10");
            d.classList.remove("bg-rose-500");
        }
    });

    // On the school step, "Next" waits for a choice.
    const waiting = currentOnbStep === 2 && !schoolChosen();
    el("onbChooseHint")?.classList.toggle("hidden", !waiting);
    const btn = el("onbNextBtn");
    if (btn) {
        btn.disabled = waiting;
        btn.innerText = currentOnbStep === 3 ? S("onb_start") : S("onb_next");
    }
}

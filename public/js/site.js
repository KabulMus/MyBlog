const THEME_STORAGE_KEY = 'user-theme';
const SHARED_THEME_COOKIE = 'ethan-user-theme';
const SHARED_THEME_DOMAIN = 'ethan929.com';
let themeSwitchVersion = 0;

function canShareThemeCookie() {
    const hostname = window.location.hostname;
    return window.location.protocol === 'https:' &&
        (hostname === SHARED_THEME_DOMAIN || hostname.endsWith(`.${SHARED_THEME_DOMAIN}`));
}

function readSharedTheme() {
    if (!canShareThemeCookie()) return null;
    try {
        const match = document.cookie.match(/(?:^|;\s*)ethan-user-theme=(dark|light)(?:;|$)/);
        return match ? match[1] : null;
    } catch {
        return null;
    }
}

function readSessionTheme() {
    try {
        const savedTheme = sessionStorage.getItem(THEME_STORAGE_KEY);
        return savedTheme === 'dark' || savedTheme === 'light' ? savedTheme : null;
    } catch {
        return null;
    }
}

function getSavedTheme() {
    return readSharedTheme() || readSessionTheme();
}

function saveTheme(theme) {
    try {
        sessionStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
        // The shared cookie still allows sibling sites to use the preference.
    }
    if (canShareThemeCookie()) {
        document.cookie = `${SHARED_THEME_COOKIE}=${theme}; Path=/; Domain=${SHARED_THEME_DOMAIN}; SameSite=Lax; Secure`;
    }
}

function clearSavedTheme() {
    try {
        sessionStorage.removeItem(THEME_STORAGE_KEY);
    } catch {
        // Clear the shared preference even when sessionStorage is unavailable.
    }
    if (canShareThemeCookie()) {
        document.cookie = `${SHARED_THEME_COOKIE}=; Max-Age=0; Path=/; Domain=${SHARED_THEME_DOMAIN}; SameSite=Lax; Secure`;
    }
}

function applyTheme(theme) {
    const root = document.documentElement;
    const version = ++themeSwitchVersion;
    root.setAttribute('data-theme-switching', '');
    root.setAttribute('data-theme', theme);
    if (typeof window.syncThemeAssets === 'function') window.syncThemeAssets(theme);
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (version === themeSwitchVersion) root.removeAttribute('data-theme-switching');
    }));
}

function getSystemTheme() {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function initTheme() {
    const sharedTheme = readSharedTheme();
    const savedTheme = sharedTheme || readSessionTheme();
    if (savedTheme && !sharedTheme) saveTheme(savedTheme);
    applyTheme(savedTheme || getSystemTheme());
}

function toggleTheme() {
    const newTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const viewportScale = window.visualViewport?.scale ?? 1;
    const isPinchZoomed = Math.abs(viewportScale - 1) > 0.01;
    if (typeof document.startViewTransition === 'function' &&
        !prefersReducedMotion &&
        !isPinchZoomed &&
        document.visibilityState === 'visible') {
        const transition = document.startViewTransition(() => applyTheme(newTheme));
        transition.finished.catch((error) => {
            if (error.name !== 'AbortError') console.error('Theme view transition failed:', error);
        });
    } else {
        applyTheme(newTheme);
    }
    saveTheme(newTheme);
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
    clearSavedTheme();
    applyTheme(event.matches ? 'dark' : 'light');
});

document.addEventListener('DOMContentLoaded', initTheme);

function toggleMenu(show) {
    const dropdown = document.getElementById('nav-dropdown');
    const toggleBtn = document.querySelector('.menu-toggle');
    const shouldShow = show === undefined ? !dropdown.classList.contains('active') : show;
    dropdown.classList.toggle('active', shouldShow);
    if (toggleBtn) toggleBtn.classList.toggle('active', shouldShow);
}

document.addEventListener('DOMContentLoaded', () => {
    document.addEventListener('click', (event) => {
        const dropdown = document.getElementById('nav-dropdown');
        const toggleBtn = document.querySelector('.menu-toggle');
        if (dropdown?.classList.contains('active') && !dropdown.contains(event.target) && !toggleBtn.contains(event.target)) {
            toggleMenu(false);
        }
    }, true);

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            document.querySelectorAll('.modal-overlay').forEach((overlay) => window.toggleModal(overlay.id, false));
        }
    });
});

function showToast(message, isError = false) {
    const toast = document.getElementById('global-toast');
    if (!toast) return;
    const icon = toast.querySelector('svg');
    const text = toast.querySelector('span');

    text.innerText = message;
    if (isError) {
        toast.style.borderColor = '#ef4444';
        icon.innerHTML = '<path d="M18 6L6 18M6 6l12 12" style="stroke: #ef4444"/>';
    } else {
        toast.style.borderColor = 'var(--primary-blue)';
        icon.innerHTML = '<path d="M20 6L9 17l-5-5" style="stroke: var(--primary-blue)"/>';
    }

    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 3000);
}

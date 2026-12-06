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

// 主题切换走 View Transition 时命中测试落在快照层上，按钮会先收到 pointerout、转场结束才补回
// pointerover，:hover 于是一掉一涨。这里不依赖 :hover，改用指针坐标自己判断是否悬停：
// 指针事件在转场期间照常派发，所以外观始终跟手，快速移开也会立刻恢复。
const POINTER_HOVER_CLASS = 'is-pointer-hover';
const POINTER_CURSOR_CLASS = 'is-pointer-over-toggle';
const POINTER_HOVER_SELECTOR = '.theme-toggle-btn, .lang-toggle-btn';

function initPointerHover() {
    const targets = Array.from(document.querySelectorAll(POINTER_HOVER_SELECTOR));
    if (!targets.length) return;
    let boxes = [];
    const measure = () => {
        boxes = targets.map((el) => {
            const rect = el.getBoundingClientRect();
            return {
                el,
                cx: rect.left + rect.width / 2,
                cy: rect.top + rect.height / 2,
                halfWidth: el.offsetWidth / 2,
                halfHeight: el.offsetHeight / 2,
            };
        });
    };
    const update = (event) => {
        if (event.pointerType === 'touch') return;
        let overToggle = false;
        for (const box of boxes) {
            const dx = Math.abs(event.clientX - box.cx);
            const dy = Math.abs(event.clientY - box.cy);
            const inside = dx <= box.halfWidth && dy <= box.halfHeight;
            box.el.classList.toggle(POINTER_HOVER_CLASS, inside);
            overToggle = overToggle || inside;
        }
        // 转场期间命中测试落在快照层，指针光标会退回默认箭头；在根上补一个 pointer 兜住。
        document.documentElement.classList.toggle(POINTER_CURSOR_CLASS, overToggle);
    };
    const clear = () => {
        for (const box of boxes) box.el.classList.remove(POINTER_HOVER_CLASS);
        document.documentElement.classList.remove(POINTER_CURSOR_CLASS);
    };
    measure();
    document.addEventListener('pointermove', update, { passive: true });
    document.addEventListener('pointerdown', update, { passive: true });
    document.addEventListener('pointerleave', clear, { passive: true });
    window.addEventListener('blur', clear);
    window.addEventListener('resize', measure);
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
document.addEventListener('DOMContentLoaded', initPointerHover);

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

const ANNOTATION_TRIGGER_SELECTOR = '[data-site-annotation], .typography-body a[data-footnote-ref]';
const ANNOTATION_EXPLICIT_SELECTOR = '[data-site-annotation]';
const ANNOTATION_TOOLTIP_ID = 'site-annotation-tooltip';
const ANNOTATION_HOVER_DELAY = 1000;
const ANNOTATION_LINE_END_CLASS = 'site-annotation-line-end';
const ANNOTATION_SENTENCE_END = new Set(['\u3002', '\uff01', '\uff1f']);
const ANNOTATION_CLOSERS = new Set([
    '\uff09', '\u300d', '\u300f', '\u300b', '\u3011', '\u3015', '\u3009',
    '\uff5d', '\uff3d', '\u3017', '\u201d', '\u2019',
]);

// 注释内容搬进悬浮窗后脱离了正文的排版脚本，末尾那句号得自己按行末处理：
// 全角那半格在窄框里会顶出一块空白。
function compressTooltipLineEnds(root) {
    root.querySelectorAll('.' + ANNOTATION_LINE_END_CLASS)
        .forEach((el) => el.classList.remove(ANNOTATION_LINE_END_CLASS));
    const fontSize = parseFloat(getComputedStyle(root).fontSize) || 16;
    root.querySelectorAll('p, li, blockquote, figcaption, dd, dt, td, th').forEach((block) => {
        const lines = [];
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            const text = node.nodeValue;
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                if (!ch.trim()) continue;
                const range = document.createRange();
                range.setStart(node, i);
                range.setEnd(node, i + 1);
                const rect = range.getBoundingClientRect();
                if (!rect.width && !rect.height) continue;
                const line = lines[lines.length - 1];
                const item = { node, ch };
                if (line && Math.abs(rect.top - line.top) <= fontSize * 0.5) line.items.push(item);
                else lines.push({ top: rect.top, items: [item] });
            }
        }
        for (const line of lines) {
            const last = line.items[line.items.length - 1];
            if (!last) continue;
            const before = line.items[line.items.length - 2];
            const isCloser = ANNOTATION_CLOSERS.has(last.ch) && before &&
                ANNOTATION_SENTENCE_END.has(before.ch);
            if (!ANNOTATION_SENTENCE_END.has(last.ch) && !isCloser) continue;
            const span = last.node.parentElement;
            if (span?.classList.contains('punct-full')) span.classList.add(ANNOTATION_LINE_END_CLASS);
        }
    });
}

function getAnnotationTrigger(target) {
    const element = target?.nodeType === 1 ? target : target?.parentElement;
    return element?.closest?.(ANNOTATION_TRIGGER_SELECTOR) ?? null;
}

function canHover() {
    return !window.matchMedia?.('(hover: none)').matches;
}

// 脚注序号点一下就该跳转：只有鼠标/触控笔这类能悬停的输入才给它悬浮窗，
// 手指点按（以及没有悬停能力的设备）一律放行原生的跳转行为。
function allowsTooltip(trigger, pointerType) {
    if (trigger.hasAttribute('data-site-annotation')) return true;
    if (pointerType === 'touch') return false;
    if (pointerType === 'mouse' || pointerType === 'pen') return true;
    return canHover();
}

function getAnnotationContent(trigger) {
    const annotation = trigger.getAttribute('data-site-annotation');
    if (annotation !== null) return { text: annotation };

    const targetId = trigger.hash.slice(1);
    if (!targetId) return null;

    const scope = trigger.closest('.typography-body, .rant-card-body');
    const notes = scope
        ? Array.from(scope.querySelectorAll('.footnotes li[id]'))
        : [document.getElementById(targetId)].filter(Boolean);
    const note = notes.find((item) => item.id === targetId);
    if (!note) return null;

    const content = note.cloneNode(true);
    content.removeAttribute('id');
    content.querySelectorAll('[data-footnote-backref]').forEach((backref) => backref.remove());
    // 正文那套行末脚本留下的标记是给原位置算的，搬进悬浮窗会把换行搞乱
    content.querySelectorAll('.punct-line-head').forEach((span) => span.replaceWith(...span.childNodes));
    content.querySelectorAll('.punct-line-end').forEach((span) => span.classList.remove('punct-line-end'));
    return { content };
}

function initAnnotationTooltips() {
    // 没有悬停能力、又只有脚注序号可用时（比如手机上的博客）：不接管，点了直接跳转
    const hasExplicit = Boolean(document.querySelector(ANNOTATION_EXPLICIT_SELECTOR));
    if (!hasExplicit && !canHover()) return;
    if (!document.querySelector(ANNOTATION_TRIGGER_SELECTOR)) return;

    let tooltip = null;

    // 用到才创建：没有悬停能力的设备上，脚注页面可能一次都用不到这个节点
    function getTooltip() {
        if (tooltip) return tooltip;
        tooltip = document.createElement('div');
        tooltip.id = ANNOTATION_TOOLTIP_ID;
        tooltip.className = 'site-annotation-tooltip';
        tooltip.setAttribute('role', 'tooltip');
        tooltip.setAttribute('aria-hidden', 'true');
        document.body.appendChild(tooltip);
        tooltip.addEventListener('pointerenter', clearHideTimer);
        tooltip.addEventListener('pointerleave', scheduleHide);
        return tooltip;
    }

    let activeTrigger = null;
    let hideTimer = 0;
    let showTimer = 0;
    let pointer = null;
    let lastPointerType = 'mouse';
    let lastPointerDownAt = 0;
    let shownAt = 0;
    let compressedWidth = -1;

    // 折行位置变了就得重判行末；宽度没变就不重复扫
    function refreshLineEnds() {
        if (!tooltip) return;
        const width = tooltip.getBoundingClientRect().width;
        if (Math.abs(width - compressedWidth) < 0.5) return;
        compressTooltipLineEnds(tooltip);
        compressedWidth = tooltip.getBoundingClientRect().width;
    }

    function recordPointer(event) {
        pointer = { x: event.clientX, y: event.clientY };
    }

    function clearHideTimer() {
        window.clearTimeout(hideTimer);
    }

    function clearShowTimer() {
        window.clearTimeout(showTimer);
    }

    function hide(force = false) {
        clearHideTimer();
        clearShowTimer();
        if (!activeTrigger || (!force &&
            (activeTrigger.matches(':focus') || (tooltip && tooltip.contains(document.activeElement))))) return;

        const descriptions = (activeTrigger.getAttribute('aria-describedby') || '')
            .split(/\s+/)
            .filter((id) => id && id !== ANNOTATION_TOOLTIP_ID);
        if (descriptions.length) activeTrigger.setAttribute('aria-describedby', descriptions.join(' '));
        else activeTrigger.removeAttribute('aria-describedby');

        activeTrigger = null;
        tooltip?.classList.remove('is-visible');
        tooltip?.setAttribute('aria-hidden', 'true');
    }

    function position(trigger) {
        const tooltipRect = tooltip.getBoundingClientRect();
        const padding = 12;
        const gap = 8;
        // 触发词折行时按「光标所在的那一行」定位，而不是整块居中
        const rect = hoveredLine(trigger);
        const left = Math.max(
            padding,
            Math.min(
                rect.left + (rect.width - tooltipRect.width) / 2,
                window.innerWidth - tooltipRect.width - padding,
            ),
        );
        let top = rect.top - tooltipRect.height - gap;
        if (top < padding) top = Math.min(rect.bottom + gap, window.innerHeight - tooltipRect.height - padding);
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${Math.max(padding, top)}px`;
    }

    function hoveredLine(trigger) {
        const lines = Array.from(trigger.getClientRects());
        if (lines.length <= 1) return lines[0] ?? trigger.getBoundingClientRect();
        if (pointer) {
            const hit = lines.find((rect) =>
                pointer.y >= rect.top - 2 && pointer.y <= rect.bottom + 2);
            if (hit) return hit;
            return lines.reduce((best, rect) =>
                Math.abs((rect.top + rect.bottom) / 2 - pointer.y) <
                Math.abs((best.top + best.bottom) / 2 - pointer.y) ? rect : best);
        }
        return lines[0];
    }

    function show(trigger) {
        getTooltip();
        const content = getAnnotationContent(trigger);
        if (!content) {
            hide(true);
            return;
        }
        if (activeTrigger && activeTrigger !== trigger) hide(true);

        activeTrigger = trigger;
        if (content.content) {
            tooltip.replaceChildren(...Array.from(content.content.childNodes));
        } else {
            tooltip.textContent = content.text;
        }
        const descriptions = new Set((trigger.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
        descriptions.add(ANNOTATION_TOOLTIP_ID);
        trigger.setAttribute('aria-describedby', [...descriptions].join(' '));
        tooltip.setAttribute('aria-hidden', 'false');
        // 先落到「隐藏」那一帧再点亮：新建节点 / 换目标时浏览器没有前一帧可比，
        // 直接加类会被当成初始状态，进入动画就丢了。
        tooltip.classList.remove('is-visible');
        void tooltip.offsetWidth;
        compressedWidth = -1;
        refreshLineEnds();
        position(trigger);
        tooltip.classList.add('is-visible');
        shownAt = Date.now();
    }

    function scheduleHide() {
        clearShowTimer();
        clearHideTimer();
        hideTimer = window.setTimeout(() => hide(), 160);
    }

    document.addEventListener('pointerover', (event) => {
        if (event.pointerType === 'touch') return;
        recordPointer(event);
        const trigger = getAnnotationTrigger(event.target);
        if (!trigger || (event.relatedTarget && trigger.contains(event.relatedTarget))) return;
        if (!allowsTooltip(trigger, event.pointerType)) return;
        if (activeTrigger === trigger) return;
        clearShowTimer();
        // 悬停满 1 秒才展开，扫过不算
        showTimer = window.setTimeout(() => show(trigger), ANNOTATION_HOVER_DELAY);
    });

    document.addEventListener('pointermove', (event) => {
        if (event.pointerType !== 'touch') recordPointer(event);
    }, { passive: true });

    document.addEventListener('pointerout', (event) => {
        // 手指抬起后浏览器也会补一个 pointerout，照它收起来就成了「点两次才出来」
        if (event.pointerType === 'touch') return;
        const trigger = getAnnotationTrigger(event.target);
        if (!trigger) return;
        if (event.relatedTarget &&
            (trigger.contains(event.relatedTarget) || tooltip?.contains(event.relatedTarget))) return;
        clearShowTimer();
        if (trigger !== activeTrigger) return;
        scheduleHide();
    });

    document.addEventListener('focusin', (event) => {
        const trigger = getAnnotationTrigger(event.target);
        if (!trigger) return;
        // 手指/鼠标点出来的焦点不算键盘导航：那一路交给 click 处理，
        // 否则同一次点按会先被这里展开、再被 click 当「再点一次」收起来。
        let keyboardFocus;
        try {
            keyboardFocus = trigger.matches(':focus-visible');
        } catch {
            // 老浏览器没有 :focus-visible：用「刚才有没有按过指针」兜底
            keyboardFocus = Date.now() - lastPointerDownAt > 500;
        }
        if (keyboardFocus) show(trigger);
    });

    document.addEventListener('focusout', (event) => {
        if (!activeTrigger) return;
        const trigger = getAnnotationTrigger(event.target);
        if (trigger === activeTrigger || tooltip?.contains(event.target)) {
            if (event.relatedTarget &&
                (activeTrigger.contains(event.relatedTarget) || tooltip?.contains(event.relatedTarget))) return;
            scheduleHide();
        }
    });

    document.addEventListener('pointerdown', (event) => {
        lastPointerType = event.pointerType || 'mouse';
        lastPointerDownAt = Date.now();
        recordPointer(event);
    }, true);

    document.addEventListener('click', (event) => {
        const trigger = getAnnotationTrigger(event.target);
        if (trigger) {
            const input = lastPointerType;
            // 触摸下的脚注序号：不接管，让它照常跳转
            if (!allowsTooltip(trigger, input)) return;
            if (input !== 'mouse' || !canHover()) {
                // 触屏、触控笔没有 hover：点一下展开，再点一下收起
                if (activeTrigger === trigger && tooltip.classList.contains('is-visible')) {
                    // 同一次点按里刚被别的事件展开的，不要立刻当成「再点一次」
                    if (Date.now() - shownAt > 400) hide(true);
                } else {
                    show(trigger);
                }
                return;
            }
        }
        if (trigger === activeTrigger) return;
        if (!tooltip?.contains(event.target)) hide(true);
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') hide(true);
    });

    function reposition() {
        if (!activeTrigger || !tooltip) return;
        const rect = activeTrigger.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight) {
            hide(true);
            return;
        }
        refreshLineEnds();
        position(activeTrigger);
    }

    // 手指/鼠标一滑就走：固定定位的浮窗留在原地只会碍事
    document.addEventListener('scroll', () => {
        clearShowTimer();
        if (!activeTrigger) return;
        // 键盘聚焦带出来的滚动紧跟展开那一瞬间，别把刚展开的又收掉
        if (Date.now() - shownAt < 250) return;
        hide(true);
    }, true);
    window.addEventListener('resize', reposition);

    // 字体换完后折行位置会变，量出来的行末就不准了
    if (document.fonts?.ready) {
        document.fonts.ready.then(() => {
            if (!activeTrigger) return;
            compressedWidth = -1;
            reposition();
        });
    }
}

document.addEventListener('DOMContentLoaded', initAnnotationTooltips);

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

// 站点专属：同步赞赏码图片
function syncThemeAssets(theme) {
    const isDark = theme === 'dark';
    const qrImg = document.querySelector('.modal-qr');
    const qrSource = document.querySelector('#modal-overlay picture source');
    if (qrImg) qrImg.src = isDark ? "images/reward_code_dark.webp" : "images/reward_code.webp";
    if (qrSource) qrSource.srcset = isDark ? "images/reward_code_dark.webp" : "images/reward_code.webp";
}

// 弹窗控制
function toggleModal(id, show) {
    const overlay = document.getElementById(id);
    if (!overlay) return;
    
    if (show) {
        document.body.style.overflow = 'hidden';
        overlay.classList.add('active');
    } else {
        overlay.classList.remove('active');
        setTimeout(() => {
            // 只有当没有激活的弹窗时才恢复滚动
            if (!document.querySelector('.modal-overlay.active')) {
                document.body.style.overflow = '';
            }
        }, 300);
    }
}

// 复制功能
function copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
        const isEn = document.documentElement.lang === 'en-US';
        const msg = isEn ? 'Copied to clipboard' : '已复制群号到剪贴板';
        showToast(msg);
    }).catch(err => {
        console.error('Failed to copy: ', err);
        showToast('Copy failed', true);
    });
}

// public/js/core.js

// 2. 纯正文标题锚点生成与平滑跳转（精准排除首页卡片标题）
function initHeadingAnchors() {
    // ⚡️ 核心修复：添加 :not(.post-title-link h3)，让 JS 彻底忽略首页卡片里的 h3
    // 吐槽信息流（/ramblings）：正文直接排在卡片里 ⇒ 标题不要锚点、也不要可点光标
    if (document.querySelector('.rants-wrapper')) return;
    const headings = document.querySelectorAll('.typography-body:not(.editor-prose) h1:not(.post-title-link h1), .typography-body:not(.editor-prose) h2:not(.post-title-link h2), .typography-body:not(.editor-prose) h3:not(.post-title-link h3), .typography-body:not(.editor-prose) h4:not(.post-title-link h4), .typography-body:not(.editor-prose) h5:not(.post-title-link h5), .typography-body:not(.editor-prose) h6:not(.post-title-link h6)');
    
    headings.forEach((heading) => {
        // 如果 Markdown 生成时没有带 id，根据文字自动生成一个标准的 id 锚点
        if (!heading.id) {
            heading.id = heading.textContent.trim().toLowerCase().replace(/\s+/g, '-');
        }
        heading.style.cursor = 'pointer';
        heading.addEventListener('click', () => {
            const id = heading.id;
            history.pushState(null, '', `#${id}`);
            heading.scrollIntoView({ behavior: 'smooth' });
        });
    });
}
// 3. 页面加载完成后自动运行
document.addEventListener('DOMContentLoaded', initHeadingAnchors);

// 4. 首页卡片点赞数（只读展示：数量 + 是否已赞，不可点击）
function loadCardLikes() {
    document.querySelectorAll('[data-like-meta]').forEach((el) => {
        const slug = el.dataset.likeMeta;
        if (!slug) return;
        const countEl = el.querySelector('.like-count');
        fetch(`/api/likes/${encodeURIComponent(slug)}`)
            .then((res) => res.json())
            .then((data) => {
                if (countEl) countEl.textContent = String(data.count);
                if (data.liked) el.classList.add('is-liked');
            })
            .catch(() => { /* 保持初始占位 */ });
    });
}
document.addEventListener('DOMContentLoaded', loadCardLikes);
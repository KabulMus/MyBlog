(function () {
    var theme;
    var hostname = window.location.hostname;
    var canShareCookie = window.location.protocol === 'https:' &&
        (hostname === 'ethan929.com' || hostname.endsWith('.ethan929.com'));
    if (canShareCookie) {
        try {
            var match = document.cookie.match(/(?:^|;\s*)ethan-user-theme=(dark|light)(?:;|$)/);
            if (match) theme = match[1];
        } catch (e) {}
    }
    if (theme !== 'dark' && theme !== 'light') {
        try { theme = sessionStorage.getItem('user-theme'); } catch (e) {}
    }
    if (theme !== 'dark' && theme !== 'light') {
        theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', theme);
})();

// El propietario de este navegador nunca sustituye la identidad de Supabase.
window.localOwner = (() => {
    'use strict';
    const profiles = 'gestoery.localProfiles.v1';
    const session = 'gestoery.ownerSession.v1';
    const revision = 'gestoery.ownerRevision.v1';
    const normalize = value => value.trim().normalize('NFC').toLowerCase();
    const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
    async function digest(password, salt = crypto.getRandomValues(new Uint8Array(16))) {
        const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password),
            'PBKDF2', false, ['deriveBits']);
        const options = {name:'PBKDF2', hash:'SHA-256', salt, iterations:600000};
        const hash = await crypto.subtle.deriveBits(options, material, 256);
        return {algorithm:'PBKDF2-SHA256', iterations:options.iterations, salt:encode(salt), hash:encode(hash)};
    }
    function owner() {
        return JSON.parse(localStorage.getItem(profiles) ?? '[]').find(row => row.role === 'owner');
    }
    function active(user) {
        if (!user?.enabled || !user.credential?.salt) return false;
        const stamp = localStorage.getItem(revision);
        if (!stamp) return false;
        const expected = JSON.stringify([user.id, user.credential.salt, stamp]);
        return localStorage.getItem(session) === expected || sessionStorage.getItem(session) === expected;
    }
    function begin(user, remember) {
        const stamp = localStorage.getItem(revision) || crypto.randomUUID();
        localStorage.setItem(revision,stamp);
        sessionStorage.removeItem(session);
        localStorage.removeItem(session);
        (remember ? localStorage : sessionStorage).setItem(session,JSON.stringify([user.id,user.credential.salt,stamp]));
    }
    function logout() {
        localStorage.removeItem(revision);
        localStorage.removeItem(session);
        sessionStorage.removeItem(session);
        location.replace('login.html?local=1');
    }
    async function login(name,password,remember) {
        const user = owner();
        if (!user?.enabled || normalize(name) !== normalize(user.full_name)) return false;
        const salt = Uint8Array.from(atob(user.credential.salt),c => c.charCodeAt(0));
        const check = await digest(password,salt);
        if (check.hash !== user.credential.hash) return false;
        begin(user,remember);
        return active(owner());
    }
    function guard() {
        const user = owner();
        const check = () => {
            const current = owner();
            if (current && !active(current)) {
                document.documentElement.classList.remove('access-ready');
                location.replace('login.html?local=1');
                return false;
            }
            return true;
        };
        if (!check()) return false;
        window.addEventListener('storage',event => {
            if (![null,profiles,revision,session].includes(event.key)) return;
            if (check() && user?.id !== owner()?.id) location.reload();
        });
        window.addEventListener('pageshow',event => {
            if (event.persisted && check()) location.reload();
        });
        window.addEventListener('pagehide',() => document.documentElement.classList.remove('access-ready'));
        return true;
    }
    return {owner, active, begin, logout, login, guard, digest, normalize};
})();

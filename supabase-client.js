/**
 * supabase-client.js
 * Configuración y cliente oficial de Supabase para Gestor de Autos
 */

const SUPABASE_URL = 'https://evicohbaegbdtbifmzjs.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV2aWNvaGJhZWdiZHRiaWZtempzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjkzNjU5OTMsImV4cCI6MjA4NDk0MTk5M30.N7nXyCkMX_cs_SMbaTYDkTCX-F16JoJwZjefKTHxBPY';

const sessionModeKey = 'gestoery.tabSession';
let temporarySession = false;
try { temporarySession = sessionStorage.getItem(sessionModeKey) === '1'; } catch {}

// Keep the Auth client and its refresh lock shared across all private pages.
const sessionStore = {
    getItem(key) { return (temporarySession ? sessionStorage : localStorage).getItem(key); },
    setItem(key, value) { (temporarySession ? sessionStorage : localStorage).setItem(key,value); },
    removeItem(key) { (temporarySession ? sessionStorage : localStorage).removeItem(key); }
};
function createAuthClient() {
    return window.supabase?.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {storage: sessionStore, detectSessionInUrl:false}
    }) || null;
}
let supabaseClient = null;
try { supabaseClient = createAuthClient(); } catch { /* Access remains unavailable. */ }

window.gaSupabase = {
    client: supabaseClient,
    url: SUPABASE_URL,
    anonKey: SUPABASE_ANON_KEY,
    
    async setRemember(remember) {
        if (!this.client) throw new Error('Servicio no disponible');
        const desiredTemporary = !remember;
        if (temporarySession === desiredTemporary) return;
        const {data,error} = await this.client.auth.getSession();
        if (error) throw error;
        if (data.session) {
            const result = await this.client.auth.signOut({scope:'local'});
            if (result.error) throw result.error;
        }
        temporarySession = !remember;
        if (temporarySession) sessionStorage.setItem(sessionModeKey,'1');
        else sessionStorage.removeItem(sessionModeKey);
    },

    // Iniciar Sesión con Correo y Contraseña
    async login(email, password) {
        if (!this.client && window.supabase) {
            this.client = createAuthClient();
        }
        if (!this.client) {
            throw new Error('Servicio no disponible');
        }
        return await this.client.auth.signInWithPassword({
            email: email,
            password: password
        });
    },

    // Obtener sesión activa
    async getSession() {
        if (!this.client && window.supabase) {
            this.client = createAuthClient();
        }
        if (this.client) {
            const { data } = await this.client.auth.getSession();
            return data?.session || null;
        }
        return null;
    },

    // Obtener perfil y rol real desde Supabase (admin | partner)
    async getProfile() {
        const session = await this.getSession();
        if (!session || !session.user) return null;
        if (!this.client) {
            return { user_id: 'local', email: session.user.email || session.user, role: 'unauthorized', legacyMode: false, partner: null };
        }
        const { data, error } = await this.client
            .from('profiles')
            .select('user_id, email, full_name, role, status, partner_id, partners(id, code, name, commission_mxn, validity_days)')
            .eq('user_id', session.user.id)
            .maybeSingle();

        // Antes de la migración RBAC no existe status. Exigir también la
        // autorización del servidor para el mismo usuario de la sesión.
        if (error?.code === '42703' && error.message === 'column profiles.status does not exist') {
            const denied = { user_id: session.user.id, role: 'unauthorized' };
            const legacy = await this.client.from('profiles')
                .select('user_id, email, full_name, role, partner_id')
                .eq('user_id', session.user.id).maybeSingle();
            if (legacy.error) return { ...denied, error: legacy.error.message };
            if (!legacy.data) return { ...denied, profileMissing: true };
            if (legacy.data.user_id !== session.user.id || !['owner', 'admin'].includes(legacy.data.role)) {
                return denied;
            }
            const permission = await this.client.rpc('is_admin');
            if (permission.error) return { ...denied, error: permission.error.message };
            if (permission.data !== true) return denied;
            return { ...legacy.data, status: 'active', legacyMode: true, partner: null };
        }
        if (error) {
            return { user_id: session.user.id, email: session.user.email, role: 'unauthorized', error: error.message };
        }
        if (!data || data.status === 'suspended') {
            return { user_id: session.user.id, email: session.user.email, role: 'unauthorized', profileMissing: !data, suspended: data?.status === 'suspended' };
        }
        return {
            ...data,
            legacyMode: false,
            partner: data.partners || null
        };
    },

    // Cerrar sesión
    async logout() {
        if (this.client) {
            try {
                await this.client.auth.signOut();
            } catch (e) {
                console.warn(e);
            }
        }
        localStorage.removeItem('ga_active_session');
        sessionStorage.removeItem('ga_active_session');
    }
};

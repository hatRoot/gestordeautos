import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('Admin y superadministrador abren el dashboard con navegación completa', async () => {
    const [accessSource, page, login] = await Promise.all([
        read('dashboard-role-access.js'), read('dashboard.html'), read('login.js')
    ]);
    const window = {};
    runInNewContext(accessSource, {window, Object});
    for (const role of ['owner','admin']) {
        for (const module of ['dashboard','cotizador','remisiones','autolavado','config']) {
            assert.equal(window.canAccessDashboardModule(role,module),true,`${role} debe ver ${module}`);
        }
    }
    assert.match(login,/if \(!\['owner', 'admin'\]\.includes\(profile\.role\)\) return null/);
    assert.match(login,/return 'dashboard\.html\?admin=1'/);
    assert.match(page,/switchView\(publicAutoLavado \|\| role === 'standard' \? 'autolavado' : 'dashboard'\)/);
    assert.match(page,/data-dashboard-module="config"/);
});

test('La matriz puede ocultar cotizador y notas a admin sin cambiar permisos de root', async () => {
    const source = await read('dashboard-role-access.js');
    assert.match(source,/admin:\s*\{[^}]*cotizador:true, remisiones:true/s);
    assert.match(source,/owner:\s*\{[^}]*cotizador:true, remisiones:true/s);
    assert.match(source,/Para ocultar un módulo a administradores/);
});

test('Usuario estándar queda limitado a Autolavado y Usuarios sigue reservado a root', async () => {
    const [accessSource, page] = await Promise.all([
        read('dashboard-role-access.js'), read('dashboard.html')
    ]);
    const window = {};
    runInNewContext(accessSource,{window,Object});
    assert.equal(window.canAccessDashboardModule('standard','autolavado'),true);
    for (const module of ['dashboard','cotizador','remisiones','config']) {
        assert.equal(window.canAccessDashboardModule('standard',module),false);
    }
    assert.match(page,/role !== 'owner'\) document\.getElementById\('showUsers'\)\.hidden = true/);
});

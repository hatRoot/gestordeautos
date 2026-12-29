(() => {
    'use strict';

    // Matriz de navegación por rol. Para ocultar un módulo a administradores
    // en el futuro, cambia su valor en `admin` a false; root conserva el acceso.
    const modulesByRole = {
        owner: { dashboard:true, cotizador:true, remisiones:true, autolavado:true, config:true },
        admin: { dashboard:true, cotizador:true, remisiones:true, autolavado:true, config:true },
        standard: { dashboard:false, cotizador:false, remisiones:false, autolavado:true, config:false }
    };

    window.dashboardModuleAccess = Object.freeze(Object.fromEntries(
        Object.entries(modulesByRole).map(([role, modules]) => [role, Object.freeze({...modules})])
    ));
    window.canAccessDashboardModule = (role, module) =>
        window.dashboardModuleAccess[role]?.[module] === true;
})();

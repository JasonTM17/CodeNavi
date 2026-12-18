// Public API compat: workspace-view.mjs and game/level-view.mjs import the workbench here.
// Catalog data used to live here too — keep the original re-exports at this facade.
export { createSysDesignWorkbench } from './system-design/workbench.mjs';
export { SYSDESIGN_CATALOG } from '../domain/sysdesign/catalog.mjs';
export { CRASH_DIAGNOSES, diagnoseSysDesignReason } from '../domain/sysdesign/diagnoses.mjs';

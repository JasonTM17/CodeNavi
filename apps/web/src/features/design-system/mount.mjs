/**
 * U7.2 entry point for the internal Design System sample page.
 *
 * Kept as a real module (not an inline script) because the shipped CSP is
 * `script-src 'self'` — inline scripts are blocked in the running app.
 */
import { mountDesignSystemGallery } from './sample-gallery.mjs';

const root = document.querySelector('#ds-gallery');
if (root) mountDesignSystemGallery(root);

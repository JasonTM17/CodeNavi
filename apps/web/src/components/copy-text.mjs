/**
 * Clipboard helper shared by the workspace surfaces (statement samples, editor
 * toolbar, run results). Extracted from `workspace-view.mjs` in Phase 2 so the
 * view keeps headroom under the 600-LOC ceiling.
 *
 * Order of attempts: async clipboard API → legacy `execCommand('copy')` in an
 * off-screen textarea (still required by non-secure contexts and some WebViews)
 * → localized error toast. Every branch is guarded: a denied permission or a
 * missing API reports failure instead of throwing into a click handler.
 */
import { toast } from '../core/ui/dom.mjs';
import { t } from '../core/i18n/i18n.mjs';

export async function copyText(text, okVi = 'Đã sao chép', okEn = 'Copied') {
    const str = String(text ?? '');
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(str);
            toast(t(okVi, okEn), { kind: 'success', timeout: 2200 });
            return true;
        }
    } catch {}
    try {
        const helper = document.createElement('textarea');
        helper.value = str;
        helper.setAttribute('readonly', '');
        helper.className = 'cn-hidden-copy';
        document.body.append(helper);
        helper.select();
        const ok = document.execCommand('copy');
        helper.remove();
        if (ok) {
            toast(t(okVi, okEn), { kind: 'success', timeout: 2200 });
            return true;
        }
    } catch {}
    toast(t('Không thể sao chép tự động.', 'Unable to copy automatically.'), { kind: 'error', timeout: 2800 });
    return false;
}

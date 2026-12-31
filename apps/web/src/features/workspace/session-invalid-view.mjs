/**
 * Session-changed screen (Phase 2 extraction of `workspace-view.mjs`).
 *
 * When the API reports that the signed-in account changed (`sessionInvalid`),
 * the workspace replaces its body in place: stop `aria-busy`, explain why, and
 * offer one restart that reprovisions the session instead of a silent reload.
 */
import { empty, button } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { navigateTo } from '../../core/router/navigation.mjs';

export function renderSessionInvalidView(main) {
    main.removeAttribute('aria-busy');
    main.replaceChildren(
        empty(
            t('Phiên làm việc đã thay đổi', 'Session changed'),
            t(
                'Tài khoản đã thay đổi hoặc phiên đăng nhập không còn hợp lệ. Hãy tải lại trang để tiếp tục.',
                'Your account changed or your session is no longer valid. Reload the page to continue.',
            ),
        ),
        button(t('Mở lại trang', 'Open the page'), () => navigateTo(location.href, { restartSession: true })),
    );
}

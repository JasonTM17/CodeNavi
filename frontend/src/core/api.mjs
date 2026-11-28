import { sameSession, stringifyJson } from './state.mjs';
import { empty, button } from './dom.mjs';
import { t } from './i18n.mjs';

const idx = location.pathname.indexOf('/codenavi');
export const prefix = idx >= 0 ? location.pathname.slice(0, idx) : '';
export const base = `${prefix}/codenavi`;

export const clientState = {
    session: null,
    sessionInvalid: false,
    suppressDraftWrite: false,
    capabilities: [],
    editor: null,
    monacoInstance: null,
};

export async function api(path, body) {
    const response = await fetch(`${base}/api/v1${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: {
            Accept: 'application/json',
            ...(body === undefined
                ? {}
                : {
                      'Content-Type': 'application/json',
                      'X-CodeNavi-CSRF': clientState.session?.csrfToken || '',
                  }),
        },
        ...(body === undefined ? {} : { body: stringifyJson(body) }),
    });
    if (!response.headers.get('content-type')?.includes('json')) {
        throw Object.assign(new Error('Invalid response'), { code: 'SESSION_REQUIRED' });
    }
    const data = await response.json();
    if (!response.ok) {
        throw Object.assign(new Error('API error'), {
            code: data.error?.code || `HTTP_${response.status}`,
        });
    }
    return data;
}

export async function freshSession(main) {
    if (clientState.sessionInvalid) {
        throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
    }
    const fresh = await api('/session');
    if (!sameSession(clientState.session, fresh)) {
        clientState.sessionInvalid = true;
        clientState.suppressDraftWrite = true;
        clientState.capabilities = [];
        clientState.session = fresh;
        clientState.editor?.setValue('');
        clientState.editor = null;
        clientState.monacoInstance = null;
        if (main) {
            main.replaceChildren(
                empty(
                    t('Tài khoản đã thay đổi', 'Account changed'),
                    t(
                        'Tải lại trang để mở không gian của tài khoản hiện tại. Bản nháp trước đó vẫn được giữ nguyên.',
                        'Reload to open the current account workspace. Previous drafts are preserved.',
                    ),
                ),
                button(t('Tải lại', 'Reload'), () => location.reload()),
            );
        }
        throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
    }
    clientState.session = fresh;
}

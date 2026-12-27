import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import { handleAdminUserApi } from './admin-user-controller.ts';
import { handleAuthApi } from './auth-controller.ts';
import { handleOidcApi } from './oidc-controller.ts';

/**
 * Identity context HTTP dispatcher composing local auth/session, OIDC
 * federation, and admin/dev user management sub-controllers.
 */
export const handleIdentityApi: ApiRouteHandler = async (ctx: ApiContext) => {
    if (await handleAuthApi(ctx)) return true;
    if (await handleOidcApi(ctx)) return true;
    if (await handleAdminUserApi(ctx)) return true;
    return false;
};

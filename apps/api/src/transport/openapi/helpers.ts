/** Shared OpenAPI 3.1 operation/response builders. */

export const JSON_CONTENT = (schema: Record<string, unknown>) => ({
    'application/json': { schema },
});

export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
export const respRef = (name: string) => ({ $ref: `#/components/responses/${name}` });

export const okJson = (description: string, schema: Record<string, unknown>) => ({
    description,
    content: JSON_CONTENT(schema),
});

export const pathParam = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({
    name,
    in: 'path',
    required: true,
    description,
    schema,
});

export const queryParam = (name: string, description: string, schema: Record<string, unknown>) => ({
    name,
    in: 'query',
    required: false,
    description,
    schema,
});

export const mutationSecurity = [{ cookieAuth: [], csrfHeader: [] }];
export const sessionSecurity = [{ cookieAuth: [] }];

export interface ApiRouteEndpoint {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    legacyAlias?: string;
    summary: string;
}

export interface ApiRouteGroup {
    domain: string;
    prefix: string;
    description: string;
    endpoints: readonly ApiRouteEndpoint[];
}

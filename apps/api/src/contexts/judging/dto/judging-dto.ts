/**
 * Response mapping for GET /capabilities: the contract version travels with
 * the advertisement so a worker pool and an operator console never disagree
 * about the shape they are reading.
 */
export function capabilitiesResponseDto(capabilities: any[]) {
    return { contractVersion: 1, capabilities };
}

export interface OperationsOverviewInput {
    capabilities: any[];
    ownRecentSubmissions: any;
    activeValidations: number;
}

/**
 * Response mapping for GET /admin/operations: the operator view of queue
 * pressure. The limitations list is derived here, next to the response shape
 * it describes, not inside the use cases that feed it.
 */
export function operationsOverviewDto(input: OperationsOverviewInput) {
    const { capabilities, ownRecentSubmissions, activeValidations } = input;
    return {
        capabilities,
        ownRecentSubmissions,
        activeValidations,
        limitations: [
            ...(!capabilities.some((c: any) => c.customRunAvailable) ? ['CUSTOM_INPUT_NOT_CERTIFIED'] : []),
        ],
    };
}

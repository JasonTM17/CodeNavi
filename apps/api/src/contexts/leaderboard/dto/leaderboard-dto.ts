export function leaderboardLimitDto(raw: string | null): number {
    return Math.max(1, Math.min(100, Math.floor(Number(raw))) || 50);
}

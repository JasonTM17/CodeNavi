import { getLocale } from '../i18n.mjs';

/**
 * Game-owned copy is deliberately separate from the shell's `t()` catalog.
 * Values are frozen [vi, en] pairs; `tg` only interpolates named, escaped-by-
 * textContent placeholders and never evaluates HTML or code.
 */
export const GAME_STRINGS = Object.freeze({
    'game.eyebrow': ['SYSTEM DESIGN CRASH LAB', 'SYSTEM DESIGN CRASH LAB'],
    'game.title': ['Giữ hệ thống không sập', 'Keep it standing'],
    'game.subtitle': [
        'Xây dựng, chạy mô phỏng và cứu hệ thống trước khi traffic đánh sập từng node. Mỗi sao đều được suy ra từ bài nộp đã hoàn tất.',
        'Build, simulate and rescue the system before traffic takes down each node. Every star is derived from finished submissions.',
    ],
    'game.mapAria': ['Bản đồ chiến dịch', 'Campaign map'],
    'game.campaignProgress': ['Tiến độ toàn chiến dịch', 'Campaign progress'],
    'game.campaignProgressValue': ['{earned}/{max} ★ · {percent}% hoàn thành', '{earned}/{max} ★ · {percent}% complete'],
    'game.rank': ['Danh hiệu', 'Rank'],
    'game.stars': ['Tổng sao', 'Total stars'],
    'game.runs': ['Lượt hôm nay', 'Runs today'],
    'game.signIn': ['Đăng nhập để lưu tiến trình.', 'Sign in to save progress.'],
    'game.signedOutQuota': ['Chưa đăng nhập — chỉ xem được đề.', 'Signed out — statements only.'],
    'game.quota': ['Lượt hôm nay {used}/{limit} · Chạy lại thiết kế đã chạy hôm nay: miễn phí', 'Runs today {used}/{limit} · Re-running a design from today is free'],
    'game.quotaShort': ['{used}/{limit} lượt', '{used}/{limit} runs'],
    'game.worldUnlocked': ['Đang mở', 'Unlocked'],
    'game.worldLocked': ['Xem trước', 'Preview'],
    'game.worldProgress': ['{earned}/{max} sao · {cleared}/{levels} level đã qua', '{earned}/{max} stars · {cleared}/{levels} levels cleared'],
    'game.level': ['Level {id}', 'Level {id}'],
    'game.levelAria': ['Level {id}: {title}. {stars} sao{suffix}', 'Level {id}: {title}. {stars} stars{suffix}'],
    'game.youAreHere': ['Bạn ở đây', 'You are here'],
    'game.boss': ['Boss', 'Boss'],
    'game.cleared': ['Đã qua', 'Cleared'],
    'game.notStarted': ['Chưa làm', 'Not started'],
    'game.openLevel': ['Vào level →', 'Open level →'],
    'game.difficulty.easy': ['Cơ bản', 'Easy'],
    'game.difficulty.medium': ['Trung bình', 'Medium'],
    'game.difficulty.hard': ['Nâng cao', 'Hard'],
    'game.backToMap': ['← Bản đồ', '← Map'],
    'game.run': ['Chạy', 'Run'],
    'game.submit': ['Nộp bài', 'Submit'],
    'game.running': ['Đang chạy mô phỏng…', 'Simulating…'],
    'game.runHint': ['Ctrl/⌘ + Enter để chạy · Shift + Ctrl/⌘ + Enter để nộp', 'Ctrl/⌘ + Enter to run · Shift + Ctrl/⌘ + Enter to submit'],
    'game.hintsTitle': ['Gợi ý theo nhu cầu', 'Hints when you need them'],
    'game.hintsSubtitle': ['Mở từng bậc khi bạn cần. Chi phí sao được hiển thị trước khi xác nhận; lời giải luôn có cảnh báo rõ ràng.', 'Open one tier at a time when needed. Star cost is shown before confirmation; the solution tier always carries a clear warning.'],
    'game.hint.nudge': ['Gợi ý nhỏ', 'Nudge'],
    'game.hint.diagram': ['Sơ đồ', 'Diagram'],
    'game.hint.solution': ['Lời giải', 'Solution'],
    'game.hint.available': ['Bấm để mở bậc này', 'Select to open this tier'],
    'game.hint.opened': ['Đã mở · bấm để xem lại', 'Opened · select to review'],
    'game.hint.free': ['Xem gợi ý không trừ sao.', 'Reading this hint costs no stars.'],
    'game.hint.solutionCost': ['Cảnh báo: level này chỉ tính tối đa 1 sao cho danh hiệu và huy hiệu sau khi mở lời giải.', 'Warning: after opening the solution, this level counts as at most 1 star for titles and badges.'],
    'game.hint.solutionFree': ['Bạn đã ở mức 1 sao hoặc chưa có sao; mở lời giải không làm giảm thêm sao.', 'You already have at most 1 star; opening the solution cannot reduce it further.'],
    'game.hint.confirm': ['Mở lời giải và chấp nhận giới hạn 1 sao?', 'Open the solution and accept the 1-star cap?'],
    'game.hint.unavailable': ['Chưa thể mở gợi ý này.', 'This hint is not available yet.'],
    'game.hint.openError': ['Không thể mở gợi ý. Vui lòng thử lại.', 'The hint could not be opened. Please try again.'],
    'game.note': ['Giá và sức tải là số của game, không phải bảng giá nhà cung cấp.', 'Prices and capacities are game numbers, not vendor pricing.'],
    'game.statusHeld': ['Hệ thống trụ vững.', 'The system held.'],
    'game.statusCrashed': ['Có node gục — xem lý do bên dưới.', 'A node collapsed — see the reason below.'],
    'game.statusFailed': ['Chạy thất bại.', 'Run failed.'],
    'game.quotaExhausted': ['Hết lượt chạy hôm nay. Thử lại thiết kế đã chạy trước đó thì miễn phí.', 'Out of runs today. Re-running a design you already ran today stays free.'],
    'game.emailRequired': ['Xác minh email để chạy level.', 'Verify your email to run levels.'],
    'game.runTimeout': ['Mô phỏng quá lâu. Vui lòng thử lại.', 'The simulation took too long. Please try again.'],
    'game.levelFallback': ['Level {id}', 'Level {id}'],
    'world.patterns-behavioral': ['Design Pattern · Hành vi', 'Design Patterns · Behavioral'],
    'world.patterns-creational': ['Design Pattern · Khởi tạo', 'Design Patterns · Creational'],
    'world.patterns-structural': ['Design Pattern · Cấu trúc', 'Design Patterns · Structural'],
    'world.patterns-resilience': ['Design Pattern · Bền vững', 'Design Patterns · Resilience'],
    'world.world-1-surge': ['Nền tảng', 'Foundations'],
    'world.world-2-bottleneck': ['Hệ thống tải cao', 'High-Traffic Systems'],
    'world.world-3-chaos': ['Ứng dụng AI', 'AI Applications'],
    'world.world-4-ai': ['Agent Harness', 'Agent Harness'],
    'game.worldFallback': ['World {id}', 'World {id}'],
    'game.loading': ['Đang tải bản đồ…', 'Loading campaign…'],
    'game.loadError': ['Không tải được chiến dịch.', 'The campaign could not be loaded.'],
    'game.retry': ['Thử lại', 'Retry'],
    'game.profileUnavailable': ['Hồ sơ tạm thời chưa khả dụng', 'Profile temporarily unavailable'],
    'rank.bronze': ['Đồng', 'Bronze'],
    'rank.silver': ['Bạc', 'Silver'],
    'rank.gold': ['Vàng', 'Gold'],
    'rank.platinum': ['Bạch kim', 'Platinum'],
    'rank.diamond': ['Kim cương', 'Diamond'],
    'rank.master': ['Cao thủ', 'Master'],
    'rank.grandmaster': ['Đại kiện tướng', 'Grandmaster'],
});

export function tg(key, params = {}) {
    const pair = GAME_STRINGS[key] || [key, key];
    const template = String(pair[getLocale() === 'en' ? 1 : 0] ?? pair[0]);
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) =>
        Object.hasOwn(params, name) ? String(params[name]) : match,
    );
}

export function gameRankLabel(rank) {
    return tg(`rank.${rank}`);
}

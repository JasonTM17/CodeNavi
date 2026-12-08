"""Public-safe error vocabulary: never expose a database exception string."""

class JudgeError(Exception):
    def __init__(self, code: str, verdict: str = "SE") -> None:
        super().__init__(code)
        self.code = code
        self.verdict = verdict


class ConfigurationError(JudgeError):
    def __init__(self, code: str = "INVALID_CONFIGURATION") -> None:
        super().__init__(code)


class PolicyError(JudgeError):
    def __init__(self, code: str = "SQL_POLICY_VIOLATION") -> None:
        super().__init__(code, "RE")


class OutputLimit(JudgeError):
    def __init__(self, code: str = "OUTPUT_LIMIT_EXCEEDED") -> None:
        super().__init__(code, "OLE")

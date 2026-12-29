"""Optional local cross-process duplicate suppression. Spring owns finalization."""
from contextlib import contextmanager
import os
import secrets
import sys


_RELEASE = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0
"""


class AttemptGuard:
    def __init__(self):
        self.client = None
        port = os.getenv("CODENAVI_SQL_REDIS_PORT")
        if not port:
            return
        password = os.getenv("CODENAVI_SQL_REDIS_PASSWORD")
        if not password or not port.isdecimal() or not 1 <= int(port) <= 65535:
            raise ValueError("Invalid local SQL Redis configuration")
        from redis import Redis, RedisError
        self.error = RedisError
        self.client = Redis(host="127.0.0.1", port=int(port), password=password,
                            socket_connect_timeout=0.2, socket_timeout=0.2,
                            retry_on_timeout=False, max_connections=16)

    @contextmanager
    def hold(self, identity_digest: str, ttl_ms: int):
        if self.client is None:
            yield True
            return
        key = "cn:sql:active:v1:" + identity_digest
        owner = secrets.token_hex(24)
        try:
            acquired = self.client.set(key, owner, nx=True, px=ttl_ms)
        except self.error:
            # Never retry a possibly committed SET or delete an unknown owner.
            print("sql-redis: local duplicate check only", file=sys.stderr)
            yield True
            return
        if not acquired:
            yield False
            return
        try:
            yield True
        finally:
            try:
                self.client.eval(_RELEASE, 1, key, owner)
            except self.error:
                print("sql-redis: release deferred to TTL", file=sys.stderr)

    def close(self):
        if self.client is not None:
            self.client.close()

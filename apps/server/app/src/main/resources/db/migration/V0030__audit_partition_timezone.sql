-- Keep scheduled partition creation independent of the caller's session timezone.
ALTER FUNCTION platform.ensure_audit_partitions(integer) SET TimeZone TO 'UTC';

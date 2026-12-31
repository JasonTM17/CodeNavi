-- C09 follow-up: the submission flow enqueues and cancels judging work in the same
-- transaction that admits/cancels a record (`ProductionSubmissionDispatcher` ->
-- `JudgingApi.enqueueTask` / `cancelDispatchedTask`). Under the NOINHERIT + `SET LOCAL ROLE`
-- model the request runs as `role_submission_rw`, which only had SELECT on `judging.tasks`, so
-- a real submit would fail with a permission error. Grant exactly the enqueue/cancel authority
-- the flow needs and leave claim/lease/result writes to `role_judging_rw`.
GRANT SELECT, INSERT, UPDATE ON TABLE judging.tasks TO role_submission_rw;
GRANT SELECT, UPDATE ON TABLE judging.task_attempts TO role_submission_rw;

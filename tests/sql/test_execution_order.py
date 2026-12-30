"""Locks SQL worker validation, slot cleanup and terminal-ack ordering."""
from pathlib import Path
import http.client
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'workers/sql/src'))

from codenavi_sql.certification.integration import job
from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import JudgeError, PolicyError
from codenavi_sql.execution import executor as executor_module
from codenavi_sql.execution.executor import execute_job, parse_job
from codenavi_sql.execution.slots import SlotConfig
from codenavi_sql.transport.server import WorkerServer
from codenavi_sql.transport.attempt_guard import AttemptGuard

COLUMNS = [{'name': 'value', 'type': 'integer', 'nullable': True}]
SPEC = {'dialect': 'postgresql', 'tables': ['numbers'], 'columns': COLUMNS}
DATASET = {
    'id': 'hidden',
    'visibility': 'hidden',
    'schema': ['CREATE TABLE numbers (value BIGINT)'],
    'seed': ['INSERT INTO numbers(value) VALUES (1)'],
    'expected': {'columns': COLUMNS, 'rows': [[{'type': 'integer', 'value': '1'}]]},
}


def request(datasets=None, purpose='submit'):
    return job(SPEC, 'SELECT value FROM numbers', datasets or [DATASET], purpose)


class ExecutionOrderTests(unittest.TestCase):
    def setUp(self):
        self.config = SlotConfig(Path('/tmp/unused-codenavi-order-test'), {'postgresql': '', 'mysql': ''})

    def test_lookahead_cleans_both_slots_before_return_on_wa_or_cancel(self):
        for reason in ('WA', 'CANCELED', 'late_cancel', 'deadline', 'cleanup_failure'):
            live = set()
            executed = []
            cancel = threading.Event()
            timers = []

            class Timer:
                def __init__(self, _, callback):
                    timers.append(callback)

                def start(self):
                    pass

                def cancel(self):
                    pass

            class FakeSlot:
                def __init__(self, *_args):
                    pass

                def __enter__(self):
                    live.add(self)
                    return self

                def __exit__(self, *_args):
                    live.remove(self)
                    if not live:
                        if reason == 'late_cancel':
                            cancel.set()
                        if reason in ('deadline', 'cleanup_failure'):
                            timers[0]()
                        if reason == 'cleanup_failure':
                            raise JudgeError('SLOT_CLEANUP_FAILED')

            class Driver:
                @staticmethod
                def provision(*_args):
                    return {}

                @staticmethod
                def execute(slot, spec, *_args):
                    executed.append(len(live))
                    if reason == 'CANCELED':
                        cancel.set()
                    return parse_table(dict(DATASET['expected'], rows=[]), spec.limits, oracle=True)

            with (patch.dict(os.environ, {'CODENAVI_SQL_LOOKAHEAD': '1', 'CODENAVI_SQL_PROFILE': '0'}),
                  patch.object(threading, 'Timer', Timer),
                  patch.object(executor_module, 'Slot', FakeSlot),
                  patch.object(executor_module, 'validate_sql'),
                  patch.object(executor_module.importlib, 'import_module', return_value=Driver)):
                result = execute_job(request([DATASET, dict(DATASET, id='second')]), self.config, cancel)
            self.assertEqual(executed, [2])
            self.assertFalse(live)
            expected = {'WA': 'RESULT_MISMATCH', 'CANCELED': 'CANCELED', 'late_cancel': 'CANCELED',
                        'deadline': 'SUBMISSION_DEADLINE_EXCEEDED', 'cleanup_failure': 'SLOT_CLEANUP_FAILED'}
            self.assertEqual(result['reasonCode'], expected[reason])
            self.assertEqual(result['lifecycle'], 'canceled' if expected[reason] == 'CANCELED' else 'finished')

    def test_redis_duplicate_and_outage_do_not_delete_other_attempts(self):
        with patch.dict(os.environ, {'CODENAVI_SQL_REDIS_PORT': ''}):
            guard = AttemptGuard()
        guard.error = ConnectionError
        class Offline:
            def set(self, *_args, **opts):
                if not opts.get('nx') or opts.get('px') != 60001:
                    raise AssertionError('missing bounded lease')
                if self.offline:
                    raise ConnectionError()
                return None
        guard.client = Offline()
        for offline in (False, True):
            guard.client.offline = offline
            with patch.object(sys, 'stderr', io.StringIO()) as warnings:
                with guard.hold('a'*64, 60001) as admitted:
                    self.assertEqual(admitted, offline)
                self.assertEqual('local duplicate check only' in warnings.getvalue(), offline)

    def test_source_and_every_fixture_are_validated_before_slot_acquisition(self):
        events = []

        class ForbiddenSlot:
            def __init__(self, *_args):
                events.append('slot')

            def __enter__(self):
                raise AssertionError('slot acquired before validation completed')

            def __exit__(self, *_args):
                return False

        def fake_validate(_source, _dialect, _tables, _limits, *, purpose='query'):
            events.append('validate:' + purpose)
            if purpose == 'seed' and events.count('validate:seed') == 2:
                raise PolicyError('AUTHOR_SEED_POLICY')

        second = {**DATASET, 'id': 'hidden-2'}
        payload = request([DATASET, second])
        with (
            patch.object(executor_module, 'Slot', ForbiddenSlot),
            patch.object(executor_module, 'validate_sql', side_effect=fake_validate),
            patch.object(executor_module.importlib, 'import_module', side_effect=AssertionError('driver loaded early')),
        ):
            result = execute_job(payload, self.config)
        self.assertEqual(events, [
            'validate:query',
            'validate:schema',
            'validate:seed',
            'validate:schema',
            'validate:seed',
        ])
        self.assertEqual(result['verdict'], 'SE')
        self.assertEqual(result['reasonCode'], 'AUTHOR_FIXTURE_POLICY_VIOLATION')
        self.assertEqual(result['completedDatasets'], 0)

    def test_rejected_candidate_query_never_reaches_fixtures_or_slot(self):
        events = []

        class ForbiddenSlot:
            def __init__(self, *_args):
                events.append('slot')

            def __enter__(self):
                raise AssertionError('slot acquired after rejected query')

            def __exit__(self, *_args):
                return False

        def fake_validate(_source, _dialect, _tables, _limits, *, purpose='query'):
            events.append('validate:' + purpose)
            if purpose == 'query':
                raise PolicyError('SQL_AST_NODE_NOT_ALLOWED')

        with (
            patch.object(executor_module, 'Slot', ForbiddenSlot),
            patch.object(executor_module, 'validate_sql', side_effect=fake_validate),
        ):
            result = execute_job(request(), self.config)
        self.assertEqual(events, ['validate:query'])
        self.assertEqual(result['verdict'], 'RE')
        self.assertEqual(result['reasonCode'], 'SQL_AST_NODE_NOT_ALLOWED')
        self.assertEqual(result['completedDatasets'], 0)

    def test_parse_job_is_independent_of_execution_and_executor_exports_entrypoints(self):
        self.assertIs(executor_module.parse_job, parse_job)
        self.assertIs(executor_module.execute_job, execute_job)
        payload = request()
        parsed, spec, datasets = parse_job(payload)
        self.assertEqual(parsed['identity'], payload['identity'])
        self.assertEqual(spec.dialect, 'postgresql')
        self.assertEqual(len(datasets), 1)
        with patch.object(executor_module, 'Slot', side_effect=AssertionError('parse_job executed work')):
            self.assertEqual(parse_job(payload)[0], payload)

    def test_slot_cleanup_confirmation_precedes_dataset_acceptance(self):
        events = []

        class CleanupFailingSlot:
            def __init__(self, *_args):
                events.append('slot')

            def __enter__(self):
                events.append('enter')
                return self

            def __exit__(self, *_args):
                events.append('cleanup')
                raise JudgeError('SLOT_CLEANUP_FAILED')

        class FakeDriver:
            @staticmethod
            def provision(_slot, _spec, _dataset, _cancel):
                events.append('provision')
                return {'dialect': 'postgresql', 'serverVersion': 'test', 'driverVersion': 'test'}

            @staticmethod
            def execute(_slot, spec, _source, _cancel):
                events.append('execute')
                return parse_table(DATASET['expected'], spec.limits, oracle=True)

        with (
            patch.object(executor_module, 'Slot', CleanupFailingSlot),
            patch.object(executor_module, 'validate_sql', return_value={}),
            patch.object(executor_module.importlib, 'import_module', return_value=FakeDriver),
            patch.object(executor_module, 'compare', side_effect=AssertionError('dataset accepted before cleanup')),
        ):
            result = execute_job(
                request([{**DATASET, 'visibility': 'public'}], purpose='run'),
                self.config,
            )
        self.assertEqual(events, ['slot', 'enter', 'provision', 'execute', 'cleanup'])
        self.assertEqual(result['verdict'], 'SE')
        self.assertEqual(result['reasonCode'], 'SLOT_CLEANUP_FAILED')
        self.assertEqual(result['completedDatasets'], 0)
        self.assertEqual(result['passed'], 0)
        self.assertNotIn('publicFeedback', result)

    def test_failed_execution_still_confirms_cleanup_before_returning(self):
        events = []

        class RecordingSlot:
            def __init__(self, *_args):
                events.append('slot')

            def __enter__(self):
                events.append('enter')
                return self

            def __exit__(self, *_args):
                events.append('cleanup')
                return False

        class FailingDriver:
            @staticmethod
            def provision(_slot, _spec, _dataset, _cancel):
                events.append('provision')
                return {'dialect': 'postgresql', 'serverVersion': 'test', 'driverVersion': 'test'}

            @staticmethod
            def execute(_slot, _spec, _source, _cancel):
                events.append('execute')
                raise JudgeError('SQL_EXECUTION_ERROR', 'RE')

        with (
            patch.object(executor_module, 'Slot', RecordingSlot),
            patch.object(executor_module, 'validate_sql', return_value={}),
            patch.object(executor_module.importlib, 'import_module', return_value=FailingDriver),
        ):
            result = execute_job(request(), self.config)
        self.assertEqual(events, ['slot', 'enter', 'provision', 'execute', 'cleanup'])
        self.assertEqual(result['verdict'], 'RE')
        self.assertEqual(result['reasonCode'], 'SQL_EXECUTION_ERROR')
        self.assertEqual(result['completedDatasets'], 0)


class TerminalAckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.token = 'unit-test-terminal-ack-' + 'x' * 32
        self.server = WorkerServer(
            ('127.0.0.1', 0),
            SlotConfig(Path(self.tmp.name), {'postgresql': '', 'mysql': ''}),
            self.token,
            slots=1,
        )
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.tmp.cleanup()

    def send(self, payload):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_address[1], timeout=5)
        try:
            headers = {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + self.token}
            connection.request('POST', '/v1/execute', json.dumps(payload), headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def test_capacity_is_released_only_after_execute_returns_and_response_is_written(self):
        release = threading.Event()
        seen = []

        def slow_execute(_job, _config, _event):
            seen.append('execute-started')
            release.wait(5)
            seen.append('execute-returning')
            return {'verdict': 'AC', 'reasonCode': 'ACCEPTED'}

        first = {}

        def first_request():
            with patch('codenavi_sql.transport.server.execute_job', side_effect=slow_execute):
                first['response'] = self.send(request())

        worker = threading.Thread(target=first_request, daemon=True)
        worker.start()
        for _ in range(200):
            if seen:
                break
            time.sleep(0.01)
        self.assertEqual(seen, ['execute-started'])
        self.assertEqual(self.send(request())[0], 429)
        release.set()
        worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(first['response'][0], 200)
        self.assertEqual(first['response'][1]['verdict'], 'AC')
        self.assertEqual(seen, ['execute-started', 'execute-returning'])
        with patch('codenavi_sql.transport.server.execute_job', return_value={'verdict': 'AC', 'reasonCode': 'ACCEPTED'}):
            self.assertEqual(self.send(request())[0], 200)


if __name__ == '__main__':
    unittest.main()

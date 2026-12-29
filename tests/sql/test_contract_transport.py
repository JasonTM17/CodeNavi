from pathlib import Path
import hashlib
import http.client
import json
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'workers/sql/src'))
from codenavi_sql.contracts.payload import Limits, SqlSpec, dataset_digest
from codenavi_sql.contracts.codec import (
    validate_cancel_state,
    validate_csrf_error_code,
    validate_job_wire_keys,
)
from codenavi_sql.contracts.errors import ConfigurationError, JudgeError
from codenavi_sql.execution.executor import execute_job, parse_job
from codenavi_sql.certification.integration import job
from codenavi_sql.contracts.protocol import SCHEMA_PATH, VERDICTS
from codenavi_sql.transport.server import WorkerServer, serve
from codenavi_sql.execution.slots import SlotConfig

COLUMNS = [{'name': 'value', 'type': 'integer', 'nullable': True}]
SPEC = {'dialect': 'postgresql', 'tables': ['numbers'], 'columns': COLUMNS}
DATASET = {
    'id': 'hidden',
    'visibility': 'hidden',
    'schema': ['CREATE TABLE numbers (value BIGINT)'],
    'seed': ['INSERT INTO numbers(value) VALUES (1)'],
    'expected': {'columns': COLUMNS, 'rows': [[{'type': 'integer', 'value': '1'}]]},
}

def request():
    return job(SPEC, 'SELECT value FROM numbers', [DATASET])

class ContractTests(unittest.TestCase):
    def test_reads_canonical_protocol(self):
        self.assertEqual(SCHEMA_PATH.resolve(), (ROOT / 'packages/contracts/schema/protocol-v1.schema.json').resolve())
        self.assertEqual(VERDICTS, frozenset(json.loads(SCHEMA_PATH.read_text())['$defs']['verdict']['enum']))

    def test_canonical_wire_enums_reject_legacy_aliases(self):
        self.assertEqual(validate_csrf_error_code('CSRF_INVALID'), 'CSRF_INVALID')
        with self.assertRaises(ConfigurationError):
            validate_csrf_error_code('CSRF')
        self.assertEqual(validate_cancel_state('canceled'), 'canceled')
        with self.assertRaises(ConfigurationError):
            validate_cancel_state('cancelled')
        self.assertEqual(validate_job_wire_keys({'problemId': 42, 'lifecycle': 'canceled'})['problemId'], 42)
        with self.assertRaises(ConfigurationError):
            validate_job_wire_keys({'pid': 42})
        with self.assertRaises(ConfigurationError):
            validate_job_wire_keys({'lifecycle': 'cancelled'})

    def test_digest_binds_fixture_and_expected(self):
        data = request()
        data['datasets'][0] = {**DATASET, 'seed': ['INSERT INTO numbers(value) VALUES (2)']}
        with self.assertRaises(JudgeError) as error:
            parse_job(data)
        self.assertEqual(error.exception.code, 'TEST_PACKAGE_DIGEST_MISMATCH')

    def test_rejects_new_major_version(self):
        data = request()
        data['contractVersion'] = 2
        with self.assertRaises(JudgeError):
            parse_job(data)

    def test_rejects_bool_for_generation(self):
        data = request()
        data['identity']['generation'] = True
        with self.assertRaises(JudgeError):
            parse_job(data)

    def test_rejects_server_fields_from_other_contract(self):
        data = request()
        data['command'] = 'curl example.com'
        with self.assertRaises(JudgeError):
            parse_job(data)

    def test_run_cannot_access_hidden(self):
        data = request()
        data['purpose'] = 'run'
        with self.assertRaises(JudgeError) as error:
            parse_job(data)
        self.assertEqual(error.exception.code, 'RUN_HIDDEN_DATA_FORBIDDEN')

    def test_config_budget_cannot_expand(self):
        with self.assertRaises(JudgeError):
            Limits.parse({'max_rows': 10001})
        with self.assertRaises(JudgeError):
            Limits.parse({'query_ms': False})

    def test_dialect_never_falls_back(self):
        with self.assertRaises(JudgeError):
            SqlSpec.parse({**SPEC, 'dialect': 'sqlite'})

    def test_malformed_worker_config_returns_no_hidden_marker(self):
        data = request()
        data['datasets'][0] = {**DATASET, 'seed': ['INSERT INTO numbers(value) VALUES (1) /* HIDDEN_ORACLE_MARKER */']}
        data['testPackageDigest'] = dataset_digest(data['datasets'])
        result = execute_job(data, SlotConfig(Path('/tmp/unused-codenavi-test'), {'postgresql': '', 'mysql': ''}))
        self.assertEqual(result['verdict'], 'SE')
        self.assertNotIn('HIDDEN_ORACLE_MARKER', json.dumps(result))
        self.assertNotIn('publicFeedback', result)
        self.assertEqual(result['identity']['sequence'], data['identity']['sequence'] + 1)

    def test_serve_warms_parser_before_opening_listener(self):
        events = []

        class FakeServer:
            def __init__(self, *_args):
                events.append('listen')

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def serve_forever(self, *_args, **_kwargs):
                events.append('serve')

        config = SlotConfig(Path('/tmp/unused-codenavi-test'), {'postgresql': '', 'mysql': ''})
        with patch('codenavi_sql.transport.server.reap_expired', side_effect=lambda _config: events.append('reap')), \
             patch('codenavi_sql.transport.server.warm_parser', side_effect=lambda: events.append('warm')), \
             patch('codenavi_sql.transport.server.WorkerServer', FakeServer):
            serve('127.0.0.1', 0, config, 'x' * 32)
        self.assertEqual(events, ['reap', 'warm', 'listen', 'serve'])

class SharedContractFixtureParityTests(unittest.TestCase):
    def test_shared_contract_fixture_digests_match_cross_stack_lock(self):
        lock_path = ROOT / 'packages/contracts/fixture-parity-v1.json'
        lock = json.loads(lock_path.read_text(encoding='utf-8'))
        self.assertEqual(lock['schemaVersion'], 1)
        self.assertEqual(lock['algorithm'], 'sha256-lf-normalized-file-lines-v1')
        schema = json.loads((ROOT / 'packages/contracts/schema/protocol-v1.schema.json').read_text(encoding='utf-8'))
        self.assertEqual(lock['contractVersion'], schema['properties']['contractVersion']['const'])
        self.assertEqual(sorted(lock['bundles']), ['compat', 'judging', 'mobile-v1'])

        combined = hashlib.sha256()
        for name in sorted(lock['bundles']):
            bundle = lock['bundles'][name]
            fixture_dir = ROOT / bundle['dir']
            actual = sorted(p.name for p in fixture_dir.iterdir() if p.is_file() and p.name.endswith('.json'))
            self.assertEqual(actual, sorted(bundle['files']), name)
            hasher = hashlib.sha256()
            for file_name in sorted(bundle['files']):
                text = (fixture_dir / file_name).read_text(encoding='utf-8').replace('\r\n', '\n')
                file_sha = hashlib.sha256(text.encode('utf-8')).hexdigest()
                hasher.update(f'{file_name}\n{file_sha}\n'.encode('utf-8'))
            self.assertEqual(hasher.hexdigest(), bundle['sha256'], name)
            combined.update(f'{name}\n{hasher.hexdigest()}\n'.encode('utf-8'))
        combined.update(f"contractVersion={lock['contractVersion']}\n".encode('utf-8'))
        self.assertEqual(combined.hexdigest(), lock['combinedSha256'])

        mobile_dir = ROOT / 'packages/contracts/fixtures/mobile-v1'
        manifest = json.loads((mobile_dir / 'manifest.json').read_text(encoding='utf-8'))
        for entry in manifest['files']:
            text = (mobile_dir / entry['file']).read_text(encoding='utf-8').replace('\r\n', '\n')
            self.assertEqual(
                hashlib.sha256(text.encode('utf-8')).hexdigest(),
                entry['sha256'],
                entry['file'],
            )


class TransportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.token = 'unit-test-private-token-' + 'x' * 32
        cls.server = WorkerServer(('127.0.0.1', 0), SlotConfig(Path(cls.tmp.name), {'postgresql': '', 'mysql': ''}), cls.token)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls.tmp.cleanup()

    def send(self, method, path, data=None, authorized=True):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_address[1], timeout=5)
        headers = {'Content-Type': 'application/json'}
        if authorized:
            headers['Authorization'] = 'Bearer ' + self.token
        body = json.dumps(data) if data is not None else None
        connection.request(method, path, body, headers)
        response = connection.getresponse()
        status = response.status
        value = json.loads(response.read())
        connection.close()
        return status, value

    def test_private_health_requires_auth(self):
        self.assertEqual(self.send('GET', '/healthz', authorized=False)[0], 401)

    def test_health_does_not_claim_native_verification(self):
        status, value = self.send('GET', '/healthz')
        self.assertEqual(status, 200)
        self.assertTrue(all(not c['available'] for c in value['capabilities'].values()))

    def test_unknown_cancel_does_not_cancel_other_attempt(self):
        self.assertEqual(self.send('POST', '/v1/cancel', {'identity': request()['identity']})[0], 202)

    def test_cancel_arriving_before_execute_prevents_dispatch(self):
        payload = request()
        status, _ = self.send('POST', '/v1/cancel', {'identity': payload['identity']})
        self.assertEqual(status, 202)
        with patch('codenavi_sql.transport.server.execute_job') as execute:
            status, value = self.send('POST', '/v1/execute', payload)
            self.assertEqual(status, 200)
            self.assertEqual(value['reasonCode'], 'CANCELED')
            self.assertEqual(value['lifecycle'], 'canceled')
            execute.assert_not_called()

    def test_cancel_tombstone_does_not_affect_other_generation(self):
        payload = request()
        self.send('POST', '/v1/cancel', {'identity': payload['identity']})
        payload['identity'] = {**payload['identity'], 'generation': 2}
        with patch('codenavi_sql.transport.server.execute_job', return_value={'verdict': 'SE', 'reasonCode': 'TEST_ONLY'}) as execute:
            status, value = self.send('POST', '/v1/execute', payload)
            self.assertEqual(status, 200)
            execute.assert_called_once()

    def test_unknown_route(self):
        self.assertEqual(self.send('POST', '/v1/submissions', {})[0], 404)

    def test_forged_server_fields_rejected(self):
        data = request()
        data['verdict'] = 'AC'
        status, value = self.send('POST', '/v1/execute', data)
        self.assertEqual(status, 400)
        self.assertEqual(value['error'], 'INVALID_CONTRACT')

    def test_capacity_returns_backpressure(self):
        self.server.capacity.acquire()
        self.server.capacity.acquire()
        try:
            status, value = self.send('POST', '/v1/execute', request())
            self.assertEqual(status, 429)
            self.assertEqual(value['error'], 'WORKER_CAPACITY_EXCEEDED')
        finally:
            self.server.capacity.release()
            self.server.capacity.release()

    def test_duplicate_running_key_returns_409_before_429_when_full(self):
        from codenavi_sql.transport.server import identity_key

        payload = request()
        key = identity_key(payload['identity'])
        self.server.capacity.acquire()
        self.server.capacity.acquire()
        with self.server.active_lock:
            self.server.active[key] = threading.Event()
        try:
            status, value = self.send('POST', '/v1/execute', payload)
            self.assertEqual(status, 409)
            self.assertEqual(value['error'], 'ATTEMPT_ALREADY_RUNNING')
        finally:
            with self.server.active_lock:
                self.server.active.pop(key, None)
            self.server.capacity.release()
            self.server.capacity.release()

if __name__ == '__main__':
    unittest.main()

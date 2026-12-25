from pathlib import Path
import json
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'workers/sql/src'))
from codenavi_sql.certification.integration import manifest_job
from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.payload import SqlSpec
from codenavi_sql.execution.executor import parse_job
from codenavi_sql.execution.policy import _inspect

class CatalogTests(unittest.TestCase):
    def test_all_20_packages_have_typed_dialect_variants_and_valid_ast(self):
        files = sorted((ROOT / 'content/problems/sql').glob('*/manifest.json'))
        self.assertEqual(len(files), 20)
        for path in files:
            with self.subTest(problem=path.parent.name):
                manifest = json.loads(path.read_text(encoding='utf-8'))
                self.assertEqual(sum(not t['hidden'] for t in manifest['testcases']), 1)
                self.assertGreaterEqual(sum(t['hidden'] for t in manifest['testcases']), 3)
                for dialect in ('postgresql', 'mysql'):
                    spec = SqlSpec.parse(manifest['sql']['dialects'][dialect])
                    parse_job(manifest_job(manifest, dialect, manifest['referenceSolutions'][dialect]))
                    _inspect(manifest['referenceSolutions'][dialect], dialect, list(spec.tables), spec.limits)
                    for mutant in manifest['mutantSolutions'][dialect]:
                        _inspect(mutant, dialect, list(spec.tables), spec.limits)
                    for test in manifest['testcases']:
                        expected = parse_table(test['expected'][dialect], spec.limits, oracle=True)
                        self.assertEqual(expected.columns, spec.columns)
                        for kind in ('schema', 'seed'):
                            for statement in test['input'][dialect][kind]:
                                _inspect(statement, dialect, list(spec.tables), spec.limits, kind)

if __name__ == '__main__':
    unittest.main()

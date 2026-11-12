import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('audit', Path(__file__).with_name('import-audit.py'))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)

class AuditTests(unittest.TestCase):
    def test_only_finished_error_free_pass_can_be_audited(self):
        status = {'backfill': {'phase': 'idle', 'zst': {'archives': 3, 'done': 3}}}
        self.assertEqual(audit.assess(status)['state'], 'ready_for_audit')
        for phase, count, done, error in [('zst heatmap',3,3,None),('idle',3,2,None),
                                          ('idle',0,0,None),('idle',3,3,'broken pack')]:
            status = {'backfill': {'phase': phase, 'zst': {'archives':count,'done':done,'error':error}}}
            self.assertNotEqual(audit.assess(status)['state'], 'ready_for_audit')

    def test_database_check_reads_real_coverage_without_writes(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'test.db'
            with sqlite3.connect(file) as db:
                db.executescript('CREATE TABLE trades(sym TEXT,ts INTEGER);CREATE TABLE heat(sym TEXT,m INTEGER);'
                                 "INSERT INTO trades VALUES('NQZ6',1000),('NQZ6',2000);INSERT INTO heat VALUES('NQZ6',0);")
            before = file.read_bytes()
            result = audit.inspect_db(file)
            self.assertEqual(result['sqlite'], 'ok')
            self.assertEqual(result['coverage']['trades'][0], {'symbol':'NQZ6','rows':2,'first_ms':1000,'last_ms':2000})
            self.assertEqual(file.read_bytes(), before)

if __name__ == '__main__': unittest.main()

from pathlib import Path
import os
from codenavi_sql.cli import main

os.environ['CODENAVI_SQL_TOKEN'] = Path('/run/secrets/sql_token').read_text().strip()
main()

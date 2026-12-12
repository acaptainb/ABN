"""Entry point that works under `python -I` (isolated mode ignores PYTHONPATH and the cwd)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ingest.__main__ import main  # noqa: E402

sys.exit(main())

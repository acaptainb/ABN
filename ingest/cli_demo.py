"""Entry point for the demo generator under `python -I`."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ingest.demo import main  # noqa: E402

main()

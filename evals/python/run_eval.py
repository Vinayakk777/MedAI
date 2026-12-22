#!/usr/bin/env python3
"""Bootstrap script for the MedAI live LLM-as-judge eval harness.

Usage:
    python evals/python/run_eval.py --dataset extended --base-url http://localhost:5000
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from medai_evals.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())

import shutil
from pathlib import Path

import pytest

FIXTURE = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "barony.pdf"


@pytest.fixture(scope="session")
def job(tmp_path_factory):
    d = tmp_path_factory.mktemp("job")
    shutil.copy(FIXTURE, d / "input.pdf")
    from pdftr.extract import extract
    extract(d / "input.pdf", d)
    return d

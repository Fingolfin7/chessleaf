from pathlib import Path

import pytest

from tools.association_study import external


def test_study_output_rejects_a_worktree_git_file_before_creating_output(tmp_path):
    checkout = tmp_path / "checkout"
    checkout.mkdir()
    (checkout / ".git").write_text("gitdir: somewhere",encoding="utf-8")
    output = checkout / "nested" / "study"
    with pytest.raises(ValueError,match="outside every git checkout"):
        external(str(output))
    assert not output.exists()


def test_study_output_accepts_external_path_without_writing_it(tmp_path):
    output = tmp_path / "study"
    assert external(str(output)) == Path(output).resolve()
    assert not output.exists()

"""
Tests for URL construction and the review() validation/instructions flow.
No server is involved — review() never blocks, so it is tested directly.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from cytorecorder.main import build_app_url, review


def test_build_app_url_carries_only_the_project_name() -> None:
    url = build_app_url("https://example.org/app/", "Bandicoot")
    assert url == "https://example.org/app/?project=Bandicoot"


def test_build_app_url_with_no_project_returns_the_bare_app_url() -> None:
    assert build_app_url("https://example.org/app/", "") == "https://example.org/app/"


def test_build_app_url_omits_voice_by_default() -> None:
    url = build_app_url("https://example.org/app/", "Bandicoot")
    assert "voice" not in url


def test_build_app_url_adds_voice_when_enabled() -> None:
    url = build_app_url(
        "https://example.org/app/", "Bandicoot", enable_voice_notes=True
    )
    assert url == "https://example.org/app/?project=Bandicoot&voice=1"


@pytest.mark.parametrize(
    ("enable_voice_notes", "expected_query"),
    [
        (False, "label=A&label=B&project=Plate+2"),
        (True, "label=A&label=B&project=Plate+2&voice=1"),
    ],
)
def test_build_app_url_preserves_existing_query_and_fragment(
    enable_voice_notes: bool, expected_query: str
) -> None:
    url = build_app_url(
        "https://example.org/app/?label=A&project=Old&label=B&voice=1#review",
        "Plate 2",
        enable_voice_notes=enable_voice_notes,
    )
    assert url == f"https://example.org/app/?{expected_query}#review"


def test_build_app_url_ignores_enable_voice_notes_without_a_project() -> None:
    # Nothing to suppress in the browser without a project hint in the
    # first place, so the demo already runs by default either way.
    assert (
        build_app_url("https://example.org/app/", "", enable_voice_notes=True)
        == "https://example.org/app/"
    )


def test_review_defaults_the_project_name_to_the_input_folder_name(
    tmp_path: Path,
) -> None:
    input_dir = tmp_path / "my-plate"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    url = review(str(input_dir), str(tmp_path / "out"), open_browser=False)
    assert "project=my-plate" in url


def test_review_resolves_a_dot_input_dir_to_the_real_folder_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    input_dir = tmp_path / "my-plate"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    monkeypatch.chdir(input_dir)
    url = review(".", str(tmp_path / "out"), open_browser=False)
    assert "project=my-plate" in url


def test_review_resolves_a_dotdot_input_dir_to_the_real_parent_folder_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    input_dir = tmp_path / "my-plate"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    nested = input_dir / "sub"
    nested.mkdir()
    monkeypatch.chdir(nested)
    url = review("..", str(tmp_path / "out"), open_browser=False)
    assert "project=my-plate" in url


def test_review_respects_an_explicit_project_override(tmp_path: Path) -> None:
    input_dir = tmp_path / "my-plate"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    url = review(
        str(input_dir), str(tmp_path / "out"), project="Override", open_browser=False
    )
    assert "project=Override" in url
    assert "my-plate" not in url


def test_review_raises_clearly_when_no_images_are_found(tmp_path: Path) -> None:
    input_dir = tmp_path / "empty"
    input_dir.mkdir()
    with pytest.raises(FileNotFoundError):
        review(str(input_dir), str(tmp_path / "out"), open_browser=False)


def test_review_never_opens_a_browser_when_told_not_to(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    opened: list[str] = []
    monkeypatch.setattr("webbrowser.open", lambda url: opened.append(url))
    review(str(input_dir), str(tmp_path / "out"), open_browser=False)
    assert opened == []


def test_review_refuses_to_proceed_when_output_already_has_a_non_empty_csv(
    tmp_path: Path,
) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    output_dir = tmp_path / "out"
    output_dir.mkdir()
    (output_dir / "quality_labels.csv").write_text("image_path,project\na.png,p\n")
    with pytest.raises(FileExistsError, match="already has content"):
        review(str(input_dir), str(output_dir), open_browser=False)


def test_review_proceeds_over_an_existing_csv_when_force_is_set(tmp_path: Path) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    output_dir = tmp_path / "out"
    output_dir.mkdir()
    (output_dir / "quality_labels.csv").write_text("image_path,project\na.png,p\n")
    url = review(str(input_dir), str(output_dir), open_browser=False, force=True)
    assert "project=images" in url


def test_review_ignores_an_existing_but_empty_csv_without_force(tmp_path: Path) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    output_dir = tmp_path / "out"
    output_dir.mkdir()
    (output_dir / "quality_labels.csv").touch()  # zero bytes: nothing real to lose
    url = review(str(input_dir), str(output_dir), open_browser=False)
    assert "project=images" in url


def test_review_passes_enable_voice_notes_through_to_the_url(tmp_path: Path) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    url = review(
        str(input_dir),
        str(tmp_path / "out"),
        open_browser=False,
        enable_voice_notes=True,
    )
    assert "voice=1" in url


def test_build_app_url_merges_extra_params_without_a_project() -> None:
    url = build_app_url(
        "https://example.org/app/",
        "",
        extra_params={"segmentation": "cp-anywhere", "cpAnywhereMinDiameter": "10"},
    )
    assert url == (
        "https://example.org/app/?segmentation=cp-anywhere&cpAnywhereMinDiameter=10"
    )


def test_build_app_url_merges_extra_params_alongside_a_project() -> None:
    url = build_app_url(
        "https://example.org/app/",
        "Bandicoot",
        extra_params={"segmentation": "cp-anywhere"},
    )
    assert url == "https://example.org/app/?project=Bandicoot&segmentation=cp-anywhere"


def test_build_app_url_extra_params_replace_any_existing_same_key_value() -> None:
    url = build_app_url(
        "https://example.org/app/?segmentation=model",
        "",
        extra_params={"segmentation": "cp-anywhere"},
    )
    assert url == "https://example.org/app/?segmentation=cp-anywhere"


def test_review_passes_segmentation_and_cp_anywhere_params_through_to_the_url(
    tmp_path: Path,
) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    url = review(
        str(input_dir),
        str(tmp_path / "out"),
        open_browser=False,
        segmentation="cp-anywhere",
        cp_features=False,
        cp_anywhere_threshold="manual",
        cp_anywhere_threshold_value="0.3",
        cp_anywhere_unclump="shape",
        cp_anywhere_watershed="propagate",
        cp_anywhere_min_diameter=6,
        cp_anywhere_max_diameter=40,
    )
    assert "segmentation=cp-anywhere" in url
    assert "cpFeatures=false" in url
    assert "cpAnywhereThreshold=manual" in url
    assert "cpAnywhereThresholdValue=0.3" in url
    assert "cpAnywhereUnclump=shape" in url
    assert "cpAnywhereWatershed=propagate" in url
    assert "cpAnywhereMinDiameter=6" in url
    assert "cpAnywhereMaxDiameter=40" in url


def test_review_rejects_an_unknown_segmentation_backend(tmp_path: Path) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    with pytest.raises(ValueError, match="segmentation must be one of"):
        review(
            str(input_dir),
            str(tmp_path / "out"),
            open_browser=False,
            segmentation="not-a-backend",
        )


def test_review_rejects_an_unknown_cp_anywhere_threshold_method(tmp_path: Path) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    with pytest.raises(ValueError, match="cp_anywhere_threshold must be one of"):
        review(
            str(input_dir),
            str(tmp_path / "out"),
            open_browser=False,
            cp_anywhere_threshold="not-a-method",
        )


def test_review_rejects_max_diameter_smaller_than_min_diameter(tmp_path: Path) -> None:
    input_dir = tmp_path / "images"
    input_dir.mkdir()
    (input_dir / "a.png").write_bytes(b"x")
    with pytest.raises(ValueError, match="cp_anywhere_max_diameter must be"):
        review(
            str(input_dir),
            str(tmp_path / "out"),
            open_browser=False,
            cp_anywhere_min_diameter=20,
            cp_anywhere_max_diameter=5,
        )

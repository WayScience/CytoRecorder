"""
Helps a human complete a CytoRecorder whole-image QC review run: discovers
the images under a local folder (recursively) and opens the hosted
GitHub Pages app so a person can drag that folder in, review and label the
images there, and export the resulting CSV into the output folder
themselves. No local HTTP server, no network upload of the images — the
images never leave the machine except through the browser's own existing
local-folder upload, which already runs entirely client-side.

Also optionally preconfigures the app's object-segmentation pipeline
settings (used when the opened browser tab is later pointed at an
OME-Zarr image, not the whole-image QC flow itself) via the same URL
query-parameter keys the web app's own Settings object reads generically
(src/core.ts's ``parseSettings``/``settingsUrl``) — so a value set here
round-trips through the URL exactly the way the in-app settings sidebar
would set it.
"""

from __future__ import annotations

import webbrowser
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

from cytorecorder.images import discover_images

DEFAULT_APP_URL = "https://wayscience.github.io/CytoRecorder/"

# Mirrors src/core.ts's SegmentBackend/CpAnywhere*Method unions exactly —
# kept in sync by hand since this is a thin CLI with no shared schema.
SEGMENTATION_BACKENDS = ("labels", "model", "classical", "cp-anywhere")
CP_ANYWHERE_THRESHOLD_METHODS = ("auto", "otsu", "otsu3", "manual", "robust-background")
CP_ANYWHERE_UNCLUMP_METHODS = ("none", "intensity", "shape")
CP_ANYWHERE_WATERSHED_METHODS = ("none", "intensity", "shape", "propagate")


def build_app_url(
    app_url: str,
    project: str,
    enable_voice_notes: bool = False,
    extra_params: dict[str, str] | None = None,
) -> str:
    """
    Builds the CytoRecorder URL to open, carrying the project name
    (prefilled into the whole-image QC panel's Project field), an optional
    voice-notes opt-in, and any extra app Settings query params (e.g. the
    object-segmentation pipeline's cp-anywhere knobs) — there is no server
    behind this URL to fetch images from or export to.

    Args:
        app_url (str):
            Base URL of the hosted CytoRecorder app.
        project (str):
            Project name to prefill in the browser. Pass "" to leave it
            and voice-notes behavior untouched (e.g. when only setting
            segmentation/cp-anywhere params).
        enable_voice_notes (bool):
            A project hint makes CytoRecorder skip its default public-demo
            behavior (automatic BioImage Archive fetch, per-object voice
            notes) and wait for a folder to be dragged in instead. Set this
            to opt back into that default demo behavior anyway. Has no
            effect when ``project`` is empty, since the demo already runs
            by default in that case.
        extra_params (dict[str, str] | None):
            Additional app Settings query params to set verbatim (already
            string-serialized), e.g. ``{"segmentation": "cp-anywhere"}``.
            Any existing value for the same key in ``app_url`` is replaced.

    Returns:
        str:
            The full CytoRecorder URL to open.
    """

    if not project and not extra_params:
        return app_url
    url = urlsplit(app_url)
    reserved = {"project", "voice"} | set(extra_params or {})
    params = [
        (key, value)
        for key, value in parse_qsl(url.query, keep_blank_values=True)
        if key not in reserved
    ]
    if project:
        params.append(("project", project))
        if enable_voice_notes:
            params.append(("voice", "1"))
    params.extend((extra_params or {}).items())
    return url._replace(
        path=f"{url.path.rstrip('/')}/", query=urlencode(params)
    ).geturl()


def _validate_segmentation_params(  # noqa: PLR0913 (one kwarg per Settings field, mirrors review())
    segmentation: str,
    cp_anywhere_threshold: str,
    cp_anywhere_unclump: str,
    cp_anywhere_watershed: str,
    cp_anywhere_min_diameter: int | None,
    cp_anywhere_max_diameter: int | None,
) -> None:
    """Raises ValueError on the first invalid argument; see review()'s docstring."""

    if segmentation and segmentation not in SEGMENTATION_BACKENDS:
        raise ValueError(
            f"segmentation must be one of {SEGMENTATION_BACKENDS}, got {segmentation!r}"
        )
    if (
        cp_anywhere_threshold
        and cp_anywhere_threshold not in CP_ANYWHERE_THRESHOLD_METHODS
    ):
        raise ValueError(
            "cp_anywhere_threshold must be one of "
            f"{CP_ANYWHERE_THRESHOLD_METHODS}, got {cp_anywhere_threshold!r}"
        )
    if cp_anywhere_unclump and cp_anywhere_unclump not in CP_ANYWHERE_UNCLUMP_METHODS:
        raise ValueError(
            f"cp_anywhere_unclump must be one of {CP_ANYWHERE_UNCLUMP_METHODS}, "
            f"got {cp_anywhere_unclump!r}"
        )
    if (
        cp_anywhere_watershed
        and cp_anywhere_watershed not in CP_ANYWHERE_WATERSHED_METHODS
    ):
        raise ValueError(
            f"cp_anywhere_watershed must be one of {CP_ANYWHERE_WATERSHED_METHODS}, "
            f"got {cp_anywhere_watershed!r}"
        )
    if cp_anywhere_min_diameter is not None and cp_anywhere_min_diameter < 0:
        raise ValueError("cp_anywhere_min_diameter must be >= 0")
    if cp_anywhere_max_diameter is not None and cp_anywhere_max_diameter < 0:
        raise ValueError("cp_anywhere_max_diameter must be >= 0 (0 means unbounded)")
    if (
        cp_anywhere_min_diameter is not None
        and cp_anywhere_max_diameter is not None
        and cp_anywhere_max_diameter > 0
        and cp_anywhere_max_diameter < cp_anywhere_min_diameter
    ):
        raise ValueError(
            "cp_anywhere_max_diameter must be >= cp_anywhere_min_diameter "
            "(or 0 for unbounded)"
        )


def _segmentation_params(  # noqa: PLR0913 (one kwarg per Settings field, mirrors review())
    segmentation: str,
    cp_features: bool | None,
    cp_anywhere_threshold: str,
    cp_anywhere_threshold_value: str,
    cp_anywhere_unclump: str,
    cp_anywhere_watershed: str,
    cp_anywhere_min_diameter: int | None,
    cp_anywhere_max_diameter: int | None,
) -> dict[str, str]:
    """
    Validates and serializes the subset of these arguments that were
    actually set (non-default/non-empty/non-None) into the app's own URL
    query-param keys and string formats — booleans as lowercase
    ``"true"``/``"false"`` (matching JavaScript's ``String(bool)``, not
    Python's capitalized ``str(bool)``), everything else as plain strings.
    """

    _validate_segmentation_params(
        segmentation,
        cp_anywhere_threshold,
        cp_anywhere_unclump,
        cp_anywhere_watershed,
        cp_anywhere_min_diameter,
        cp_anywhere_max_diameter,
    )
    params: dict[str, str] = {}
    if segmentation:
        params["segmentation"] = segmentation
    if cp_features is not None:
        params["cpFeatures"] = "true" if cp_features else "false"
    if cp_anywhere_threshold:
        params["cpAnywhereThreshold"] = cp_anywhere_threshold
    if cp_anywhere_threshold_value:
        params["cpAnywhereThresholdValue"] = cp_anywhere_threshold_value
    if cp_anywhere_unclump:
        params["cpAnywhereUnclump"] = cp_anywhere_unclump
    if cp_anywhere_watershed:
        params["cpAnywhereWatershed"] = cp_anywhere_watershed
    if cp_anywhere_min_diameter is not None:
        params["cpAnywhereMinDiameter"] = str(cp_anywhere_min_diameter)
    if cp_anywhere_max_diameter is not None:
        params["cpAnywhereMaxDiameter"] = str(cp_anywhere_max_diameter)
    return params


def review(  # noqa: PLR0913 (CLI config surface: one kwarg per launch option)
    input_dir: str,
    output_dir: str,
    project: str = "",
    app_url: str = DEFAULT_APP_URL,
    open_browser: bool = True,
    force: bool = False,
    enable_voice_notes: bool = False,
    segmentation: str = "",
    cp_features: bool | None = None,
    cp_anywhere_threshold: str = "",
    cp_anywhere_threshold_value: str = "",
    cp_anywhere_unclump: str = "",
    cp_anywhere_watershed: str = "",
    cp_anywhere_min_diameter: int | None = None,
    cp_anywhere_max_diameter: int | None = None,
) -> str:
    """
    Validates the input folder, prints the steps a human takes to complete
    the review in the browser, and (by default) opens CytoRecorder.

    Args:
        input_dir (str):
            Folder of whole images to review; scanned recursively for
            ``.png``/``.tif``/``.tiff`` files to confirm there is something
            to review before opening a browser tab.
        output_dir (str):
            Folder the human should save the exported quality_labels.csv
            into, from the browser's "Export quality labels (CSV)" button.
        project (str):
            Project name; defaults to the input folder's own name.
        app_url (str):
            Base URL of the hosted CytoRecorder app to open.
        open_browser (bool):
            Whether to open the system browser automatically.
        force (bool):
            Proceed even if output_dir already has a non-empty
            quality_labels.csv (which the browser export would overwrite).
            Defaults to False: refuse and raise instead.
        enable_voice_notes (bool):
            Opened with a project name, CytoRecorder normally skips its
            default public-demo behavior (automatic BioImage Archive
            fetch, per-object voice notes) and just waits for the folder
            to be dragged in. Set this to open with that default demo
            behavior (including voice notes) instead. Defaults to False.
        segmentation (str):
            Preconfigures the opened app's object-segmentation backend
            (used if/when the browser tab is later pointed at an OME-Zarr
            image, not the whole-image QC flow itself): one of "labels",
            "model", "classical", "cp-anywhere". Leave "" (default) to
            leave the app's own default untouched.
        cp_features (bool | None):
            Preconfigures whether the app computes CellProfiler-compatible
            object/image features (cp-anywhere's measure()) alongside any
            segmentation backend's own output. Leave None (default) to
            leave the app's own default (enabled) untouched.
        cp_anywhere_threshold (str):
            Preconfigures cp-anywhere's own threshold method: one of
            "auto" (this app's own default — tries several real
            threshold/declump/watershed combinations per tile and keeps
            the best-scoring one; not upstream's Python-only AutoSegment
            module), "otsu", "otsu3", "manual" (use with
            cp_anywhere_threshold_value), or "robust-background". Leave
            "" to leave the app default.
        cp_anywhere_threshold_value (str):
            Manual threshold value; only used when cp_anywhere_threshold
            is "manual". Leave "" to leave the app default (auto Otsu).
        cp_anywhere_unclump (str):
            Preconfigures cp-anywhere's method for declumping touching
            nuclei: one of "intensity" (CellProfiler's commonly
            recommended nuclei setting and this app's own default),
            "shape", or "none" (clumps stay one object). Leave "" to leave
            the app default.
        cp_anywhere_watershed (str):
            Preconfigures cp-anywhere's watershed method for drawing
            dividing lines between declumped nuclei: one of "intensity"
            (this app's own default), "shape", "propagate", or "none".
            Leave "" to leave the app default.
        cp_anywhere_min_diameter (int | None):
            Preconfigures cp-anywhere's minimum nucleus diameter in
            pixels; objects smaller than this are discarded. Leave None
            to leave the app default (0: no cp-anywhere-side size filter,
            relying on the app's own separate min/max area sliders).
        cp_anywhere_max_diameter (int | None):
            Preconfigures cp-anywhere's maximum nucleus diameter in
            pixels; objects larger than this are discarded. 0 means
            unbounded. Leave None to leave the app default (unbounded).

    Returns:
        str:
            The CytoRecorder URL that was (or would be) opened.
    """

    segmentation_params = _segmentation_params(
        segmentation,
        cp_features,
        cp_anywhere_threshold,
        cp_anywhere_threshold_value,
        cp_anywhere_unclump,
        cp_anywhere_watershed,
        cp_anywhere_min_diameter,
        cp_anywhere_max_diameter,
    )
    image_count = len(discover_images(input_dir))
    if image_count == 0:
        raise FileNotFoundError(
            f"No PNG/TIFF images found under {input_dir} (recursively)."
        )
    # .resolve() first: Path(".").name and Path("..").name are "" and ".."
    # respectively (pathlib treats them as literal path segments, not the
    # real directory they refer to), which would silently make the CLI's
    # own project-hint suppression mechanism never kick in for "review
    # --input_dir=. ...".
    project_name = project or Path(input_dir).resolve().name
    output_path = Path(output_dir) / "quality_labels.csv"
    if output_path.exists() and output_path.stat().st_size > 0 and not force:
        raise FileExistsError(
            f"{output_path} already has content and would be overwritten by a new "
            "export. Pass force=True to proceed anyway, move/rename the existing "
            "file first, or choose a different output_dir."
        )
    url = build_app_url(app_url, project_name, enable_voice_notes, segmentation_params)
    # flush=True: stdout is fully buffered (not line-buffered) once it is a
    # pipe rather than a terminal, so a caller reading these lines live
    # (e.g. this package's own CLI tests) would otherwise block waiting on
    # data still sitting in this process's buffer.
    print(f"Found {image_count} image(s) under {input_dir} (recursively).", flush=True)
    if output_path.exists() and output_path.stat().st_size > 0:
        print(
            f"Warning: {output_path} already has content and will be overwritten.",
            flush=True,
        )
    print(f"1. Open: {url}", flush=True)
    print(
        f"2. In CytoRecorder, drag the folder {input_dir} onto the mosaic", flush=True
    )
    print(
        "   (or use its Upload folder button) and switch to Single image mode.",
        flush=True,
    )
    print(
        "3. Review and label each image with the whole-image quality buttons.",
        flush=True,
    )
    print(
        f"4. Click 'Export quality labels (CSV)' and save it to {output_path}.",
        flush=True,
    )
    if open_browser:
        webbrowser.open(url)
    return url

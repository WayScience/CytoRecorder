"""
CLI for cytorecorder
"""

import fire
from fire.decorators import SetParseFn

from cytorecorder.main import DEFAULT_APP_URL, review


class cytorecorderCLI:
    @SetParseFn(
        str,
        "input_dir",
        "output_dir",
        "project",
        "app_url",
        "segmentation",
        "cp_anywhere_threshold",
        "cp_anywhere_threshold_value",
        "cp_anywhere_unclump",
        "cp_anywhere_watershed",
    )
    def review(  # noqa: PLR0913 (CLI config surface: one kwarg per launch option)
        self,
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
    ) -> None:
        """
        Help a human complete a CytoRecorder whole-image quality review:
        confirms real images exist under input_dir (recursively, including
        subdirectories) and opens the hosted CytoRecorder app. The human
        then drags input_dir into the app themselves and, when done,
        exports quality_labels.csv into output_dir from the browser.

        Args:
            input_dir (str):
                Folder of whole images to review, scanned recursively.
            output_dir (str):
                Folder to save the exported quality_labels.csv into.
            project (str):
                Project name recorded on every label.
                Defaults to the input folder's own name.
            app_url (str):
                Base URL of the hosted CytoRecorder app to open.
            open_browser (bool):
                Whether to open the system browser automatically.
                Defaults to True.
            force (bool):
                Proceed even if output_dir already has a non-empty
                quality_labels.csv. Defaults to False: raise instead.
            enable_voice_notes (bool):
                Opened with a project name, CytoRecorder normally skips
                its default public-demo behavior (automatic BioImage
                Archive fetch, per-object voice notes) and just waits for
                the folder to be dragged in. Set this to open with that
                default demo behavior (including voice notes) instead.
                Defaults to False.
            segmentation (str):
                Preconfigures the app's object-segmentation backend (used
                if the opened tab is later pointed at an OME-Zarr image):
                "labels", "model", "classical", or "cp-anywhere". Leave
                "" (default) to leave the app's own default untouched.
            cp_features (bool):
                Preconfigures whether the app computes CellProfiler
                object/image features alongside any segmentation
                backend's output. Leave unset to leave the app's own
                default (enabled) untouched.
            cp_anywhere_threshold (str):
                Preconfigures cp-anywhere's threshold method: "auto"
                (default — tries several real configs, keeps the
                best-scoring one), "otsu", "otsu3", "manual" (use with
                cp_anywhere_threshold_value), or "robust-background".
            cp_anywhere_threshold_value (str):
                Manual threshold value; only used when
                cp_anywhere_threshold is "manual".
            cp_anywhere_unclump (str):
                Preconfigures cp-anywhere's declumping method for
                touching nuclei: "intensity" (default), "shape", or
                "none".
            cp_anywhere_watershed (str):
                Preconfigures cp-anywhere's watershed method: "intensity"
                (default), "shape", "propagate", or "none".
            cp_anywhere_min_diameter (int):
                Preconfigures cp-anywhere's minimum nucleus diameter in
                pixels; smaller objects are discarded. Leave unset for
                no cp-anywhere-side size filter (default).
            cp_anywhere_max_diameter (int):
                Preconfigures cp-anywhere's maximum nucleus diameter in
                pixels; larger objects are discarded. 0 means unbounded
                (default).
        """
        review(
            input_dir=input_dir,
            output_dir=output_dir,
            project=project,
            app_url=app_url,
            open_browser=open_browser,
            force=force,
            enable_voice_notes=enable_voice_notes,
            segmentation=segmentation,
            cp_features=cp_features,
            cp_anywhere_threshold=cp_anywhere_threshold,
            cp_anywhere_threshold_value=cp_anywhere_threshold_value,
            cp_anywhere_unclump=cp_anywhere_unclump,
            cp_anywhere_watershed=cp_anywhere_watershed,
            cp_anywhere_min_diameter=cp_anywhere_min_diameter,
            cp_anywhere_max_diameter=cp_anywhere_max_diameter,
        )


def trigger() -> None:
    """
    Trigger the CLI to run.
    """
    fire.Fire(cytorecorderCLI)

"""Prepare local word-level ASR data for three CC BY YouTube lessons."""

import json
import subprocess
import sys
import time
from pathlib import Path

SOURCES = {
    "hTz_rGP4v9Y": ("NIBIB", "How Do X-rays Work?"),
    "iaauRiRX4do": (
        "MITK12Videos",
        "MIT Physics: Spinning Bike Wheel and Conservation of Angular Momentum",
    ),
    "0efXaBr_JcU": (
        "FuseSchool - Global Education",
        "Newton's Second Law | Forces & Motion | Physics | FuseSchool",
    ),
}


def prepare(folder):
    import numpy as np
    from faster_whisper import WhisperModel

    folder.mkdir(parents=True, exist_ok=True)
    model = WhisperModel("small.en", device="cpu", compute_type="int8", cpu_threads=8)
    for video in SOURCES:
        path = folder / f"{video}.mp4"
        if not path.exists():
            subprocess.run(
                [
                    "yt-dlp",
                    "--ignore-config",
                    "--js-runtimes",
                    "node",
                    "--no-playlist",
                    "--match-filters",
                    "license^=Creative Commons & playable_in_embed",
                    "-f",
                    "18",
                    "-o",
                    str(path),
                    f"https://www.youtube.com/watch?v={video}",
                ],
                check=True,
            )
        start = time.monotonic()
        audio = subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(path),
                "-ar",
                "16000",
                "-ac",
                "1",
                "-f",
                "f32le",
                "-",
            ]
        )
        segments, info = model.transcribe(
            np.frombuffer(audio, dtype="<f4"),
            language="en",
            word_timestamps=True,
            beam_size=5,
        )
        words = []
        for s in segments:
            print(video, int(s.start), s.text, flush=True)
            words.extend([round(w.start, 2), round(w.end, 2), w.word] for w in s.words)
        (folder / f"{video}.json").write_text(
            json.dumps(
                {
                    "words": words,
                    "duration": info.duration,
                    "asr_seconds": round(time.monotonic() - start, 2),
                    "size": path.stat().st_size,
                }
            )
        )


if __name__ == "__main__":
    prepare(Path(sys.argv[1]))

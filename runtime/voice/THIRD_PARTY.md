# Speech components and model licenses

Model weights and dictionaries retain their own terms. The license of an
inference library does not relicense a model loaded by that library.

| Component | Delivery | License and source |
| --- | --- | --- |
| sherpa-onnx 1.13.8 | APK | Apache-2.0 source; the Android native build also links GPL-3.0-or-later eSpeak NG and other separately licensed components. [Source](https://github.com/k2-fsa/sherpa-onnx/tree/v1.13.8). |
| ONNX Runtime 1.28.2 | APK, through the sherpa-onnx AAR | MIT and bundled third-party notices. [Source](https://github.com/microsoft/onnxruntime/tree/v1.28.2), [Android binary distribution](https://github.com/csukuangfj/onnxruntime-libs/releases/tag/v1.28.2). |

The Android native libraries include eSpeak NG/ucd-tools, Piper, Kaldi, OpenFst,
Eigen and other static dependencies. Their full notices and fixed sources are
listed in APK assets `licenses/sherpa-static/sources.json`. Matching source and
build materials are available in the
[sherpa source attachment](https://github.com/moonoops/Droy/releases/download/v0.0.2/sherpa-source-materials-v0.0.2.tar.gz).

The retained AAR version, byte length and SHA-256 are pinned in [prepare_audio.py](../../tools/prepare_audio.py). Historical speech model notices are not a list of bundled weights.

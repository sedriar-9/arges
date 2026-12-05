# OCR language models

Bundled with the extension so passport reading works offline (no CDN).

| File | Source | License |
|---|---|---|
| `eng.traineddata` | Tesseract `tessdata_fast` English model (4,113,088 bytes, sha256 `7d4322bd…70b2`), as shipped in IVAC Autofiller Pro v4.8 | Apache-2.0 (tesseract-ocr/tessdata_fast) |
| `mrz.traineddata` | DoubangoTelecom tesseractMRZ, `tessdata_fast` MRZ model (sha256 `ece2a54f…5f01`), as shipped in IVAC Autofiller Pro v4.8 | BSD-3-Clause, see `MRZ-MODEL-LICENSE.txt` |

The Tesseract worker and WebAssembly core are not copied here: the build takes
them from the pinned npm packages `tesseract.js@7.0.0` and `tesseract.js-core`
(see `wxt.config.ts`). Their bytes were checked against the IVAC copies and are
identical.

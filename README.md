# docscan-trial

docscan 문서 스캐너의 시험판입니다. 촬영 뒤 기기 안에서 MobileSAM으로 모서리를 다시 분석합니다.
사진은 기기 밖으로 보내지 않습니다. 시험판은 저장 데이터와 캐시를 원래 앱과 따로 씁니다.

## 오픈소스 라이선스
- OpenCV.js (Apache-2.0), jscanify (MIT), Tesseract.js & tessdata (Apache-2.0), pdf-lib (MIT)
- DocCornerNet LEAN (scanic-ml 0.2.0, MIT) — `models/LICENSE.txt`
- ONNX Runtime Web (MIT) — `lib/ort/LICENSE.txt`
- MobileSAM (Apache-2.0), ONNX 변환본 (MIT) — `models/MobileSAM-NOTICE.txt`
- PP-OCRv5 mobile (Apache-2.0) — `models/PP-OCRv5-NOTICE.txt`

모델 학습 데이터 DocCornerDataset에는 연구용 표시 자료가 포함됩니다. 개인·비상업 용도로만 공개합니다.

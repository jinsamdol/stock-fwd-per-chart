# Global Valuation Radar (MVP)

KOSPI 50 · KOSDAQ 50 · NASDAQ 50 · DOW 30 종목의 **가격 변동성 대신 가치(12M Forward PER / TTM PER / PBR) 대비 현재 주가의 위치와 이격도**를 시계열로 파악할 수 있는 MVP 대시보드입니다.

## 주요 기능
- **4개 시장 스크리너 (KOSPI / KOSDAQ / NASDAQ / DOW)**: 저평가 순(이격도 낮은 순), 고평가 순, 시총 순위, 12M Forward PER 순, PBR 순 정렬 및 검색
- **PER 밴드 / PBR 밴드 토글**:
  - 3년 일봉 캔들차트 위에 **적정주가선(역사적 중앙 PER 또는 PBR × EPS/BPS)** 및 **고평가(80%) / 저평가(20%) 밴드** 표시
  - PER 모드에서는 12M Forward EPS 추정치가 존재하는 종목에 **12M Forward 적정주가 수평선** 함께 표시
- **가치 이격도(%) 시계열 서브차트**: 메인 차트와 시간축·크로스헤어가 동기화되며, 0% 미만(저평가) / 초과(고평가) 구간을 직관적으로 시각화
- **보안/의존성 최소화**: 프론트엔드 빌드 도구나 수백 개의 npm 패키지 없이 순수 HTML/CSS/JS + 로컬 벤더링된 **TradingView Lightweight Charts** (외부 런타임 의존성 0개, Apache-2.0) + 엄격한 CSP 헤더 적용

## 환경 구성 (conda-forge / Miniforge)

```bash
conda env create -f environment.yml
conda activate stock-fwd-per
```

## 데이터 수집 및 실행

1. **KOSPI 50 / KOSDAQ 50 데이터 수집**
   ```bash
   python scripts/fetch_data.py
   ```
   - `data/index.json` 및 `data/stocks/{종목코드}.json` 파일이 생성됩니다.

2. **로컬 웹서버 실행**
   ```bash
   python -m http.server 8000
   ```
   - 브라우저에서 `http://localhost:8000/web/` 접속

## 면책 조항
본 프로젝트는 공개 시장 데이터를 기반으로 역사적 PER 밴드와 통계적 이격도를 시각화하는 정보 도구입니다. 투자 자문이나 매매 추천이 아니며, 모든 투자 판단의 책임은 본인에게 있습니다.

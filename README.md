# 경남대 오늘 뭐 먹지? (GitHub Pages + Supabase)

## 1. Supabase 준비
1. https://supabase.com 에서 새 프로젝트를 생성합니다.
2. SQL Editor에 `schema.sql` 전체를 붙여 넣고 실행합니다.
3. Authentication > Users에서 **Add user**로 관리자 이메일/비밀번호 사용자를 생성합니다. 관리자 이메일은 실제 수신 가능한 주소를 사용하세요.
4. Users에서 해당 사용자의 **User UID**를 복사합니다. SQL Editor에서 아래 문장을 UUID를 바꿔 실행합니다.
   ```sql
   insert into public.restaurant_admins(user_id) values ('실제-관리자-UUID');
   ```
5. Authentication > Providers에서 Email 로그인을 활성화합니다. 공개 가입을 원하지 않으면 신규 사용자 가입을 비활성화합니다. 관리자 계정은 대시보드에서 만듭니다.
6. Project Settings > API 또는 Connect 화면에서 Project URL과 **publishable key**(또는 레거시 `anon` key)를 확인합니다.
7. `config.js`의 두 값을 교체합니다. **service_role/secret key, DB 비밀번호는 절대 웹파일에 넣지 마세요.** 공개 키는 노출되어도 되지만 RLS를 반드시 유지해야 합니다.

## 2. GitHub Pages 배포
1. GitHub에 새 **public** 저장소를 만듭니다 (예: `kyungnam-food`).
2. `index.html`, `app.js`, `config.js`, `schema.sql`, `README.md` 파일을 저장소 **최상위**에 업로드하고 커밋합니다. (`schema.sql`에는 비밀값을 넣지 마세요.)
3. 저장소 Settings > Pages > Build and deployment에서 **Deploy from a branch**, `main`, `/ (root)`를 선택하고 Save합니다.
4. 배포 주소는 일반적으로 `https://사용자명.github.io/kyungnam-food/` 입니다. Pages 설정에 실제 주소가 표시됩니다.
5. 배포된 주소로 접속해 식당 목록 조회, 관리자 로그인, 추가, 삭제, 새로고침 후 유지 여부를 확인합니다.

## 3. 보안 및 운영
- 식당은 모두 조회할 수 있지만 등록/삭제는 `restaurant_admins` 테이블에 등록된 사용자만 가능합니다. 관리자 여부는 프런트엔드 표시뿐 아니라 **DB RLS**에서 강제됩니다.
- 관리자 추가/제거는 Supabase SQL Editor에서 `restaurant_admins` 행을 관리하세요.
- 최근 추천 기록은 개인 브라우저의 localStorage에 저장됩니다. 식당 목록만 모든 사용자에게 공유됩니다.
- 룰렛에는 음식 종류·예산·추천 범위에 맞는 식당이 모두 참여합니다. 후보가 12곳을 넘으면 룰렛 아래에서 전체 이름을 볼 수 있습니다. '다른 식당 추천받기'는 직전 식당을 제외하고 돌립니다.

## 4. 식당 영업시간 (v2.4.1)

- Supabase SQL Editor에서 [restaurant_hours.sql](restaurant_hours.sql)을 기존 식당·관리자 테이블이 있는 환경에 한 번 적용합니다. 기존 식당별 영업시간은 미등록으로 시작합니다.
- 관리 메뉴의 `영업시간 관리`에서 요일별 일정을 한 요일, 평일 전체 또는 주말 전체에 저장할 수 있습니다. 예를 들어 월요일 일정을 열고 평일 전체를 선택하면 월–금에 같은 일정이 적용됩니다. 일괄 저장 전에 덮어쓰는 요일을 확인합니다.
- 관리자용 `영업시간 미등록 식당만 보기`는 주간 일정이 하나도 없는 식당을 표시합니다. 공휴일과 임시 일정은 날짜별로 저장하며, 해당 날짜의 주간 일정과 전날부터 이어지는 영업시간보다 우선합니다.
- 휴무는 영업 구간 없이 저장합니다. 미등록으로 되돌리면 주간 요일은 정보 없음으로 표시되고, 날짜 예외는 기존 주간 일정으로 돌아갑니다.
- 시간은 한국 표준시를 사용합니다. `영업 중인 식당만 추천`을 켜면 해당 시각에 영업하는 것으로 등록된 후보만 랜덤 추천과 룰렛에 참여합니다.
- GitHub Pages는 정적 호스팅이며 Supabase가 데이터 저장과 인증을 처리합니다.
- 사이트에 실제 가게 정보가 없는 초기 상태는 정상입니다. 관리자 로그인 후 등록하세요.


## 5. Apple 디자인 테마

- GetDesign의 [Apple 디자인](https://getdesign.md/apple/design-md)을 바탕으로 KU Food의 용도에 맞게 재구성했습니다.
- `DESIGN.md`에 디자인 기준, `design-tokens.css`에 디자인 토큰, `styles.css`에 실제 UI 스타일을 관리합니다.
- 기존 랜덤 추천, 룰렛, 재추천, 즐겨찾기, 영업시간 필터, 관리자 기능은 계속 사용합니다. Supabase 설정 및 SQL은 이 테마 업데이트에서 변경하지 않습니다.
- 배포 전 변경 브랜치에서 데스크톱/모바일 화면과 관리자 기능을 확인하고, `main`에 병합하면 기존 GitHub Pages 배포 주소에 반영됩니다.

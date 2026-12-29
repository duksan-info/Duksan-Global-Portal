// 공개되는 참고 설정입니다. 비밀번호, 토큰, DB 연결 정보는 넣지 마세요.
// 실제 로그인 후 권한별 접속 주소는 서버(/api/auth/me) 및 .env(PORTAL_URL, BI_URL, WMS_URL)에서 제어됩니다.
window.DUKSAN_CONFIG = {
  portal: "http://192.168.200.65:3000/",
  bi: "http://192.168.200.65:3000",
  wms: "http://220.88.54.66:28080/"
};

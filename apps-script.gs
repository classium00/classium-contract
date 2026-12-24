/* ============================================================================
   클래시움 전자계약서 — 3중 본인 확인 + 서명 완료 시 구글 시트 자동 저장  (v3.0 · 2026.12)
   ----------------------------------------------------------------------------
   붙여넣는 곳:  원본 시트([클래시움] 계약서 서명 원본)에서
                 확장 프로그램 → Apps Script → 이 파일 전체를 붙여넣고 저장(Ctrl+S)
                 → 함수 setup 을 한 번 실행 (아래 '계약 코드 발급' 탭이 자동으로 만들어집니다)
   배포:         배포 → 새 배포 → 유형 '웹 앱'
                 · 설명: 클래시움 계약서 저장
                 · 다음 사용자로서 실행: 나(classium00@gmail.com)
                 · 액세스 권한: 모든 사용자
                 → 배포 → (권한 승인 화면이 한 번 뜨면 고급 → 허용) → 웹 앱 URL(/exec) 복사
   연결:         계약서 앱(index.html)의 CONFIG.endpoint 값에 그 /exec 주소를 넣으면 끝.
   확인:         브라우저에 /exec 주소를 열어 "정상 동작 중" 문구가 보이면 배포 성공.

   저장 구조 (v3.0)
   · 원본 시트  [클래시움] 계약서 서명 원본 (단님 전용)
        ├─ '계약서' 탭          … 25칸 (주민번호·주소·서명·팀명·팀원·공연 구분·공연명 포함)
        └─ '계약 코드 발급' 탭   … 10칸 (코드·성함·연락처·상태·실패횟수·공연 구분·일정·연주료 JSON·발급일시·서명완료일시·잠금해제일시)
   · 정산 시트  [클래시움] 계약서 정산·세금용 (주민번호 제외) … 21칸 (주민번호·주소·서명 없음)

   본인 확인 (3중 잠금 — 탄티 전용 앱 index.html)
   · 게이트 화면에서 성함 + 휴대전화 번호 + 랜덤 6자리 코드를 받아
     GET /exec?action=verifyContractCode&name=…&phone=…&code=…&callback=… (JSONP)로 확인합니다.
   · 세 값이 모두 '계약 코드 발급' 탭의 같은 줄과 정확히 맞고 상태가 '미사용'일 때만
     그 연주자의 일정·연주료 JSON(payload)을 돌려줍니다.
   · 틀리면 실패횟수를 올리고, 5회 실패하면 10분 동안 잠급니다(시트의 실패횟수·잠금해제일시 + CacheService).
   · 계약 제출(POST) 시 코드를 다시 확인한 뒤 상태를 '서명완료'로 바꿔 코드를 자동 만료시킵니다.
   · general.html(일반·외부 공연)은 코드 없이도 그대로 저장됩니다(기존 동작 유지).
   ============================================================================ */

var CONFIG = {
  /* 시트 ID (이미 채워져 있습니다. 시트를 새로 만들지 않는 한 그대로 두세요.) */
  ORIGINAL_ID:   "1dosrVC1GvosKFqNuwUqpGoFQAEOXEc3MqZHXxNCjJSU",   // 원본 (단님 전용)
  SETTLEMENT_ID: "1qFUQHLw5-dXpXk5fYElYWmclU6Hi3-xKNaECpUqlcb4",   // 정산·세금용 (주민번호 제외)

  SHEET_NAME: "계약서",
  CODE_SHEET_NAME: "계약 코드 발급",
  CODE_FAIL_LIMIT: 5,          // 본인 확인 실패 허용 횟수
  CODE_LOCK_MINUTES: 10,        // 5회 실패 시 잠금 시간(분)
  TIMEZONE: "Asia/Seoul",

  /* 셀 하나에 들어갈 수 있는 글자 수 한도(50,000)보다 조금 작게 잡은 안전선.
     서명 이미지(Base64)가 이보다 길면 드라이브에 PNG 파일로 저장하고 링크를 남깁니다. */
  MAX_CELL_CHARS: 49000,
  SIGNATURE_FOLDER: "[클래시움] 계약서 서명 이미지",
  PROFILE_FOLDER: "[클래시움] 연주자 프로필 사진"
};

/* ---------- 헤더 (setup() 실행 시 시트에 다시 채워 넣습니다) ---------- */
var HEADERS_ORIGINAL = [
  "제출일시", "계약번호", "계약월", "성명", "악기", "연락처", "주민등록번호", "주소",
  "은행", "계좌번호", "예금주", "일정건수", "세전합계", "원천징수(3.3%)", "실지급액",
  "초상권동의", "개인정보동의", "검증값(해시)", "서명이미지(Base64)",
  "프로필 약력", "프로필 사진 URL", "팀명", "팀원(성함·악기)", "공연 구분", "공연명"
];
var HEADERS_SETTLEMENT = [
  "제출일시", "계약번호", "계약월", "성명", "악기", "연락처", "은행", "계좌번호",
  "예금주", "일정건수", "세전합계", "원천징수(3.3%)", "실지급액", "초상권동의", "검증값(해시)",
  "프로필 약력", "프로필 사진 URL", "팀명", "팀원(성함·악기)", "공연 구분", "공연명"
];

/* v3.0 — 본인 확인 코드 탭 (원본 시트 안, A~J 10칸) */
var CODE_HEADERS = [
  "코드(6자리)", "성함", "연락처", "상태", "실패횟수", "공연 구분",
  "일정·연주료 JSON", "발급일시", "서명완료일시", "잠금해제일시"
];
var CODE_COL = {
  CODE: 1, NAME: 2, PHONE: 3, STATUS: 4, FAILS: 5, SOURCE: 6,
  PAYLOAD: 7, ISSUED: 8, SIGNED: 9, LOCKED_UNTIL: 10
};
var CODE_FAIL_MSG = "입력한 정보가 일치하지 않습니다. 성함·연락처·본인 확인 코드를 다시 확인해 주세요.";

/* 앞자리 0 이 사라지지 않도록 '텍스트' 서식으로 쓰는 칸 / 천 단위 쉼표로 쓰는 칸 */
var TEXT_COLS_ORIGINAL = [6, 7, 10];      // 연락처 · 주민등록번호 · 계좌번호
var MONEY_COLS_ORIGINAL = [13, 14, 15];   // 세전합계 · 원천징수 · 실지급액
var TEXT_COLS_SETTLEMENT = [6, 8];        // 연락처 · 계좌번호
var MONEY_COLS_SETTLEMENT = [11, 12, 13];

/* ============================================================================
   1) 웹 앱 진입점
   ============================================================================ */

/* 브라우저로 /exec 주소를 열었을 때(파라미터 없음): 배포가 살아 있는지 확인하는 화면
   웹페이지의 JSONP 호출(/exec?callback=...&action=verifyContractCode&...) → callback(JSON) 응답 */
function doGet(e){
  var params = (e && e.parameter) ? e.parameter : {};
  var callback = sanitizeCallback(params.callback);
  if(callback || params.action){
    var result;
    try{
      var action = String(params.action || "ping");
      if(action === "ping") result = ping();
      else if(action === "verifyContractCode") result = verifyContractCode(params);
      else result = { ok: false, error: "알 수 없는 요청입니다. (" + action + ")" };
    }catch(err){
      result = { ok: false, error: "요청 처리 중 문제가 생겼습니다. 잠시 후 다시 시도해 주세요." };
    }
    return output(result, callback);
  }
  var msg = "클래시움 계약서 저장 서버 — 정상 동작 중입니다.";
  try{
    var ss = SpreadsheetApp.openById(CONFIG.ORIGINAL_ID);
    var sh = getSheet(ss);
    msg += "\n저장된 계약서: " + Math.max(0, sh.getLastRow() - 1) + "건";
  }catch(err){
    msg += "\n(시트 확인 실패: " + err + ")";
  }
  return ContentService.createTextOutput(msg).setMimeType(ContentService.MimeType.TEXT);
}

function output(result, callback){
  var json = JSON.stringify(result);
  if(callback){
    return ContentService.createTextOutput(callback + "(" + json + ")")
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function sanitizeCallback(cb){
  var s = String(cb || "");
  return /^[A-Za-z_$][A-Za-z0-9_$.]{0,80}$/.test(s) ? s : "";
}

function ping(){
  var out = { ok: true, app: "클래시움 계약서 저장 서버", time: nowKst(), message: "정상 동작 중입니다." };
  try{
    var ss = SpreadsheetApp.openById(CONFIG.ORIGINAL_ID);
    var sh = getSheet(ss);
    out.contracts = Math.max(0, sh.getLastRow() - 1);
  }catch(err){
    out.sheet = false;
    out.message = "정상 동작 중입니다. (시트 확인 실패)";
  }
  return out;
}

/* 앱이 서명 완료 시 보내는 요청 (text/plain JSON) */
function doPost(e){
  var lock = LockService.getScriptLock();
  try{
    lock.waitLock(30000);            // 동시에 여러 명이 서명해도 한 줄씩 차례로 기록
  }catch(lockErr){
    return respond({ ok: false, error: "다른 저장이 진행 중입니다. 잠시 뒤 다시 시도해 주세요." });
  }
  try{
    if(!e || !e.postData || !e.postData.contents){
      return respond({ ok: false, error: "빈 요청입니다." });
    }
    var data;
    try{
      data = JSON.parse(e.postData.contents);
    }catch(parseErr){
      return respond({ ok: false, error: "JSON 형식이 아닙니다." });
    }
    if(!data || !data.contractNo){
      return respond({ ok: false, error: "계약번호가 없습니다." });
    }
    return respond(saveContract(data));
  }catch(err){
    return respond({ ok: false, error: String(err && err.message ? err.message : err) });
  }finally{
    try{ lock.releaseLock(); }catch(ignore){}
  }
}

/* ============================================================================
   1-2) v3.0 — 본인 확인 코드 (3중 잠금: 성함 · 연락처 · 6자리 코드)
   ============================================================================ */
function normName(v){ return String(v == null ? "" : v).trim().replace(/\s+/g, "").toLowerCase(); }
function normPhone(v){
  var d = String(v == null ? "" : v).replace(/\D/g, "");
  if(d.indexOf("82") === 0 && d.length >= 12 && d.charAt(2) === "1") d = "0" + d.slice(2);
  return d;
}
function normCode(v){ return String(v == null ? "" : v).toUpperCase().replace(/[^A-Z0-9]/g, ""); }

function nowKst(){ return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy-MM-dd HH:mm:ss"); }
function parseKstMs(v){
  if(!v) return 0;
  if(v instanceof Date) return v.getTime();
  var s = String(v).trim();
  if(!s) return 0;
  var t = Date.parse(s.replace(" ", "T") + "+09:00");
  if(isNaN(t)) t = Date.parse(s);
  return isNaN(t) ? 0 : t;
}
function hashKey(s){
  try{
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
    var out = "";
    for(var i = 0; i < bytes.length; i++){
      var b = (bytes[i] + 256) % 256;
      out += (b < 16 ? "0" : "") + b.toString(16);
    }
    return out.slice(0, 40);
  }catch(err){
    return String(s).replace(/[^0-9A-Za-z가-힣]/g, "").slice(0, 100);
  }
}
function cacheFailKey(name, phone){ return "ccm_fl_" + hashKey(name + "|" + phone); }
function cacheLockKey(name, phone){ return "ccm_lk_" + hashKey(name + "|" + phone); }
function cacheGetJson(cache, key){
  try{ var raw = cache.get(key); return raw ? JSON.parse(raw) : null; }catch(e){ return null; }
}
function lockedResult(seconds){
  seconds = Math.max(1, Math.ceil(Number(seconds) || CONFIG.CODE_LOCK_MINUTES * 60));
  return { ok: false, locked: true, retryAfter: seconds,
           error: "본인 확인에 " + CONFIG.CODE_FAIL_LIMIT + "회 실패하여 잠시 잠겼습니다. " + Math.ceil(seconds / 60) + "분 후에 다시 시도해 주세요." };
}

function getCodeSheet(ss){
  var sh = ss.getSheetByName(CONFIG.CODE_SHEET_NAME);
  var fresh = false;
  if(!sh){ sh = ss.insertSheet(CONFIG.CODE_SHEET_NAME); fresh = true; }
  if(fresh || sh.getLastRow() === 0) writeCodeHeaders(sh);
  return sh;
}

function writeCodeHeaders(sh){
  var h = CODE_HEADERS;
  var rng = sh.getRange(1, 1, 1, h.length);
  rng.setValues([h]).setFontWeight("bold").setVerticalAlignment("middle").setHorizontalAlignment("center").setWrap(true);
  rng.setBackground("#141414").setFontColor("#ffffff");
  sh.setFrozenRows(1);
  try{
    sh.setColumnWidth(CODE_COL.CODE, 90);
    sh.setColumnWidth(CODE_COL.NAME, 90);
    sh.setColumnWidth(CODE_COL.PHONE, 130);
    sh.setColumnWidth(CODE_COL.STATUS, 80);
    sh.setColumnWidth(CODE_COL.FAILS, 70);
    sh.setColumnWidth(CODE_COL.SOURCE, 100);
    sh.setColumnWidth(CODE_COL.PAYLOAD, 420);
    sh.setColumnWidth(CODE_COL.ISSUED, 150);
    sh.setColumnWidth(CODE_COL.SIGNED, 150);
    sh.setColumnWidth(CODE_COL.LOCKED_UNTIL, 150);
  }catch(ignore){}
  var maxRows = sh.getMaxRows();
  if(maxRows > 1){
    try{ sh.getRange(2, 1, maxRows - 1, h.length).setNumberFormat("@"); }catch(ignore){}
  }
}

function findCodeRow(sh, code){
  var last = sh.getLastRow();
  if(last < 2) return 0;
  var vals = sh.getRange(2, CODE_COL.CODE, last - 1, 1).getValues();
  for(var i = vals.length - 1; i >= 0; i--){
    if(normCode(vals[i][0]) === code) return i + 2;
  }
  return 0;
}

function readCodeRow(sh, row){
  var v = sh.getRange(row, 1, 1, CODE_HEADERS.length).getValues()[0];
  function g(col){ return v[col - 1]; }
  return {
    code: normCode(g(CODE_COL.CODE)),
    displayName: str(g(CODE_COL.NAME)),
    name: normName(g(CODE_COL.NAME)),
    phone: normPhone(g(CODE_COL.PHONE)),
    status: str(g(CODE_COL.STATUS)),
    fails: Number(g(CODE_COL.FAILS)) || 0,
    source: str(g(CODE_COL.SOURCE)),
    payloadRaw: str(g(CODE_COL.PAYLOAD)),
    issued: str(g(CODE_COL.ISSUED)),
    signed: str(g(CODE_COL.SIGNED)),
    lockUntil: str(g(CODE_COL.LOCKED_UNTIL)),
    lockUntilMs: parseKstMs(g(CODE_COL.LOCKED_UNTIL))
  };
}

function findCodeRowByNamePhone(sh, name, phone){
  var last = sh.getLastRow();
  if(last < 2) return 0;
  var vals = sh.getRange(2, 1, last - 1, CODE_HEADERS.length).getValues();
  var any = 0;
  for(var i = vals.length - 1; i >= 0; i--){
    if(!normCode(vals[i][CODE_COL.CODE - 1])) continue;
    if(normName(vals[i][CODE_COL.NAME - 1]) === name && normPhone(vals[i][CODE_COL.PHONE - 1]) === phone){
      if(str(vals[i][CODE_COL.STATUS - 1]) === "미사용") return i + 2;
      if(!any) any = i + 2;
    }
  }
  return any;
}

function clearRowLock(sh, row){
  sh.getRange(row, CODE_COL.FAILS).setValue(0);
  sh.getRange(row, CODE_COL.LOCKED_UNTIL).setValue("");
}

function parsePayload(raw){
  var s = str(raw);
  if(!s) return null;
  try{
    var o = JSON.parse(s);
    if(!o || typeof o !== "object" || Object.prototype.toString.call(o) === "[object Array]") return null;
    return o;
  }catch(e){ return null; }
}

function failRow(sh, row, prevFails, name, phone){
  var fails = (Number(prevFails) || 0) + 1;
  sh.getRange(row, CODE_COL.FAILS).setValue(fails);
  if(fails >= CONFIG.CODE_FAIL_LIMIT){
    var until = Date.now() + CONFIG.CODE_LOCK_MINUTES * 60000;
    sh.getRange(row, CODE_COL.LOCKED_UNTIL).setValue(Utilities.formatDate(new Date(until), CONFIG.TIMEZONE, "yyyy-MM-dd HH:mm:ss"));
    return lockedResult(CONFIG.CODE_LOCK_MINUTES * 60);
  }
  return { ok: false, error: CODE_FAIL_MSG, remaining: CONFIG.CODE_FAIL_LIMIT - fails };
}

function failCache(cache, name, phone){
  var fk = cacheFailKey(name, phone);
  var cur = Number(cache.get(fk) || 0) + 1;
  if(cur >= CONFIG.CODE_FAIL_LIMIT){
    cache.remove(fk);
    var until = Date.now() + CONFIG.CODE_LOCK_MINUTES * 60000;
    cache.put(cacheLockKey(name, phone), JSON.stringify({ until: until }), CONFIG.CODE_LOCK_MINUTES * 60);
    return lockedResult(CONFIG.CODE_LOCK_MINUTES * 60);
  }
  cache.put(fk, String(cur), CONFIG.CODE_LOCK_MINUTES * 60);
  return { ok: false, error: CODE_FAIL_MSG, remaining: CONFIG.CODE_FAIL_LIMIT - cur };
}

/* 본인 확인 게이트가 부르는 JSONP 엔드포인트 (GET)
   — 성함 · 연락처 · 6자리 코드가 모두 같고 상태가 '미사용'일 때만 그 사람의 일정·연주료를 돌려준다. */
function verifyContractCode(p){
  p = p || {};
  var name = normName(p.name);
  var phone = normPhone(p.phone);
  var code = normCode(p.code);
  if(!name || !phone || !code){
    return { ok: false, error: "성함·연락처·본인 확인 코드를 모두 입력해 주세요." };
  }
  var lock = LockService.getScriptLock();
  try{ lock.waitLock(15000); }catch(lockErr){
    return { ok: false, error: "확인 요청이 많아 잠시 지연되고 있습니다. 잠시 후 다시 시도해 주세요." };
  }
  try{
    var cache = CacheService.getScriptCache();
    var lk = cacheGetJson(cache, cacheLockKey(name, phone));
    if(lk && lk.until > Date.now()){
      return lockedResult(Math.ceil((lk.until - Date.now()) / 1000));
    }
    if(lk) cache.remove(cacheLockKey(name, phone));

    var sh = getCodeSheet(SpreadsheetApp.openById(CONFIG.ORIGINAL_ID));
    var row = /^[A-Z0-9]{6}$/.test(code) ? findCodeRow(sh, code) : 0;
    if(row > 0){
      var r = readCodeRow(sh, row);
      var now = Date.now();
      if(r.lockUntilMs > now) return lockedResult(Math.ceil((r.lockUntilMs - now) / 1000));
      if(r.lockUntilMs > 0 && r.lockUntilMs <= now) clearRowLock(sh, row);
      if(r.status !== "미사용"){
        return { ok: false, expired: true,
                 error: r.status === "서명완료" ? "이미 서명이 완료되어 만료된 코드입니다." : "만료된 코드입니다." };
      }
      if(r.name === name && r.phone === phone){
        if(r.fails > 0) sh.getRange(row, CODE_COL.FAILS).setValue(0);
        cache.remove(cacheFailKey(name, phone));
        var payload = parsePayload(r.payloadRaw);
        if(!payload) return { ok: false, error: "등록된 계약 정보를 불러오지 못했습니다. 클래시움에 문의해 주세요." };
        return { ok: true, name: r.displayName || str(payload.name) || String(p.name || "").trim(),
                 phone: phone, code: code, payload: payload };
      }
      return failRow(sh, row, r.fails, name, phone);
    }
    /* 코드가 없음 — 같은 성함·연락처의 발급 줄이 있으면 그 줄의 실패횟수를 올린다. */
    var pr = findCodeRowByNamePhone(sh, name, phone);
    if(pr > 0){
      var r2 = readCodeRow(sh, pr);
      var now2 = Date.now();
      if(r2.lockUntilMs > now2) return lockedResult(Math.ceil((r2.lockUntilMs - now2) / 1000));
      if(r2.status === "미사용") return failRow(sh, pr, r2.fails, name, phone);
    }
    return failCache(cache, name, phone);
  }catch(err){
    return { ok: false, error: "확인 중 문제가 생겼습니다. 잠시 후 다시 시도해 주세요." };
  }finally{
    try{ lock.releaseLock(); }catch(ignore){}
  }
}

/* 계약 제출(POST) 시 코드 재확인 — 서명 전(미사용) 코드만 통과, 실패하면 저장하지 않는다. */
function verifyCodeForSubmission(ssOriginal, data){
  var p = data.performer || {};
  var name = normName(p.name);
  var phone = normPhone(p.phone);
  var code = normCode(data.code);
  var generic = "본인 확인 정보를 확인하지 못했습니다. 계약서를 다시 열어 본인 확인을 진행해 주세요.";
  if(!code || !name || !phone) return { ok: false, error: generic };
  var sh = getCodeSheet(ssOriginal);
  var row = findCodeRow(sh, code);
  if(row < 1) return { ok: false, error: generic };
  var r = readCodeRow(sh, row);
  if(r.status === "서명완료") return { ok: false, error: "이미 서명이 완료되어 만료된 코드입니다." };
  if(r.status !== "미사용") return { ok: false, error: "만료된 코드입니다." };
  if(r.name !== name || r.phone !== phone) return { ok: false, error: generic };
  if(r.lockUntilMs > Date.now()) return { ok: false, error: "본인 확인이 잠시 잠겨 있습니다. 잠시 후 다시 시도해 주세요." };
  return { ok: true, sh: sh, row: row };
}

function markCodeSigned(sh, row){
  sh.getRange(row, CODE_COL.STATUS).setValue("서명완료");
  sh.getRange(row, CODE_COL.SIGNED).setValue(nowKst());
  sh.getRange(row, CODE_COL.FAILS).setValue(0);
  sh.getRange(row, CODE_COL.LOCKED_UNTIL).setValue("");
}

/* ============================================================================
   2) 저장 본체
   ============================================================================ */
function saveContract(data){
  var ssOriginal = SpreadsheetApp.openById(CONFIG.ORIGINAL_ID);
  var shOriginal = getSheet(ssOriginal);
  var ssSettle = SpreadsheetApp.openById(CONFIG.SETTLEMENT_ID);
  var shSettle = getSheet(ssSettle);

  /* 같은 계약번호가 이미 있으면 다시 쓰지 않습니다(재전송·새로고침 중복 방지).
     줄을 만들기 전에 먼저 확인해, 프로필 사진·서명 파일이 중복 저장되지 않게 합니다. */
  var dupRow = findContractRow(shOriginal, str(data.contractNo));
  if(dupRow > 0){
    return { ok: true, duplicate: true, contractNo: str(data.contractNo), row: dupRow,
             message: "이미 저장된 계약번호입니다." };
  }

  /* v3.0 — 코드가 함께 온 계약(탄티 3중 잠금 앱)은 저장 전에 성함·연락처·코드를 다시 맞춰 보고,
     통과한 뒤 저장이 끝나면 그 코드를 '서명완료'로 바꿔 자동 만료시킵니다. */
  var codeSh = null, codeRow = 0;
  var requiresCode = !!str(data.code) || str(data.source) === "tanti";
  if(requiresCode){
    var chk = verifyCodeForSubmission(ssOriginal, data);
    if(!chk.ok) return { ok: false, error: chk.error };
    codeSh = chk.sh; codeRow = chk.row;
  }

  var row = buildRow(data);

  /* 안전장치: 정산용 줄에 주민등록번호가 섞여 들어가면 저장을 멈춥니다. */
  assertNoPrivateData(row.settlement, data);

  var r1 = appendRow(shOriginal, row.original, TEXT_COLS_ORIGINAL, MONEY_COLS_ORIGINAL);
  var r2 = appendRow(shSettle, row.settlement, TEXT_COLS_SETTLEMENT, MONEY_COLS_SETTLEMENT);

  if(codeSh && codeRow > 0) markCodeSigned(codeSh, codeRow);

  return { ok: true, contractNo: row.contractNo, name: row.name,
           originalRow: r1, settlementRow: r2, codeUsed: !!(codeSh && codeRow > 0) };
}

/* 앱이 보낸 JSON → 두 시트에 넣을 줄 (칸 순서는 헤더와 1:1) */
function buildRow(data){
  var p = data.performer || {};
  var tax = data.tax || {};
  var fee = num(data.fee);
  var taxTotal = (tax.total != null) ? num(tax.total) : Math.round(fee * 0.033);
  var net = (tax.net != null) ? num(tax.net) : Math.round(fee - taxTotal);
  var schedule = data.schedule || [];
  var period = data.period || [];
  var month = data.month || (period[0] ? String(period[0]).slice(0, 7) : "");
  var submittedAt = formatKst(data.signedAt || data.issuedAt || new Date());
  var consentPortrait = isYes((data.consents || {}).portrait);
  var consentPrivacy = isYes((data.consents || {}).privacy);
  var holder = p.accountHolder || p.name || "";       // 예금주(앱이 따로 받지 않으면 성명)
  var signature = storeSignature(data.signature, data.contractNo, p.name);
  var payModeRaw = str((data.performer || {}).payMode);
  var payModesRaw = Array.isArray(p.payModes) ? p.payModes : (payModeRaw ? [payModeRaw] : []);
  var payMode = payModesRaw.map(function(m){
    return m === "team" ? "팀 대표 일괄 수령(대표자)"
         : (m === "member" ? "팀원(대표 수령)" : "개인 수령(본인 직접 입금)");
  }).join(" + ") || "개인 수령(본인 직접 입금)";
  var instText = str(p.instrumentLabel) || str(p.instrument);   // v1.9 — 악기 여러 개는 쉼표로
  var teamName = str(p.teamName);
  var teamLeader = str(p.teamLeader);
  var teamMembers = teamListText(p.teamMembers);
  var profileBio = data.profileExisting ? "(이미 제출함 — 이번 계약에선 생략)" : str(data.profileBio);
  /* 공연 구분 — 일반·외부 공연용 앱은 source="general" 을 보낸다.
     탄티 전용 앱은 이 값을 보내지 않으므로 '탄티 공연'으로 기록한다. */
  var sourceLabel = str(data.sourceLabel) || (str(data.source) === "general" ? "일반·외부 공연" : "탄티 공연");
  var showName = str(data.show);
  var profileUrl = storeProfilePhoto(data.profilePhotoBase64, data.profilePhotoName,
                                     p.name, instText, month, data.contractNo);
  var payNote = "[수령 방식] " + payMode;
  if(teamName) payNote += " · 팀명: " + teamName;
  if(teamLeader) payNote += " · 대표: " + teamLeader;
  if(teamMembers) payNote += " · 팀원: " + teamMembers;
  if(str(p.payMixedNote)) payNote += " · 팀 일정: " + str(p.payMixedNote);
  var schedNote = scheduleSummary(schedule);
  profileBio = (profileBio ? profileBio + "\n" : "") + payNote +
    (schedNote ? "\n[일정별 악기·수령] " + schedNote : "");

  var original = [
    submittedAt,                          // 제출일시
    str(data.contractNo),                 // 계약번호
    str(month),                           // 계약월
    str(p.name),                          // 성명
    instText,                             // 악기(v1.9 — 여러 개는 쉼표로)
    str(p.phone),                         // 연락처
    str(p.rrn),                           // 주민등록번호
    str(p.address),                       // 주소
    str(p.bank),                          // 은행
    str(p.account),                       // 계좌번호
    str(holder),                          // 예금주
    schedule.length,                      // 일정건수
    fee,                                  // 세전합계
    taxTotal,                             // 원천징수(3.3%)
    net,                                  // 실지급액
    consentPortrait,                      // 초상권동의
    consentPrivacy,                       // 개인정보동의
    str(data.hash),                       // 검증값(해시)
    signature,                            // 서명이미지(Base64)
    profileBio,                           // 프로필 약력
    profileUrl,                           // 프로필 사진 URL
    teamName,                             // 팀명
    teamMembers,                          // 팀원(성함·악기)
    sourceLabel,                          // 공연 구분(탄티 공연 / 일반·외부 공연)
    showName                              // 공연명
  ];

  var settlement = [
    submittedAt,
    str(data.contractNo),
    str(month),
    str(p.name),
    instText,
    str(p.phone),
    str(p.bank),
    str(p.account),
    str(holder),
    schedule.length,
    fee,
    taxTotal,
    net,
    consentPortrait,
    str(data.hash),
    profileBio,
    profileUrl,
    teamName,
    teamMembers,
    sourceLabel,
    showName
  ];

  return {
    contractNo: str(data.contractNo),
    name: str(p.name),
    original: original,
    settlement: settlement
  };
}

/* ============================================================================
   3) 시트 쓰기 도우미
   ============================================================================ */
function getSheet(ss){
  var sh = ss.getSheetByName(CONFIG.SHEET_NAME);
  if(!sh){
    sh = ss.insertSheet(CONFIG.SHEET_NAME);
  }
  if(sh.getLastRow() === 0){
    var headers = (ss.getId() === CONFIG.SETTLEMENT_ID) ? HEADERS_SETTLEMENT : HEADERS_ORIGINAL;
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.getRange(1, 1, 1, headers.length).setFontWeight("bold").setVerticalAlignment("middle");
    sh.setFrozenRows(1);
  }
  return sh;
}

function appendRow(sh, values, textCols, moneyCols){
  var maxRows = sh.getMaxRows();
  if(sh.getLastRow() >= maxRows) sh.insertRowAfter(maxRows);
  var rowIndex = sh.getLastRow() + 1;

  var range = sh.getRange(rowIndex, 1, 1, values.length);
  range.setNumberFormat("@");                     // 일단 전부 텍스트로 받아 앞자리 0 보존
  range.setValues([values]);
  range.setVerticalAlignment("middle").setWrap(false);

  /* 금액 칸만 숫자 서식으로 */
  for(var i = 0; i < moneyCols.length; i++){
    var c = moneyCols[i];
    if(c <= values.length) sh.getRange(rowIndex, c).setNumberFormat("#,##0").setHorizontalAlignment("right");
  }
  /* 식별번호 칸은 텍스트 유지 */
  for(var j = 0; j < textCols.length; j++){
    var t = textCols[j];
    if(t <= values.length) sh.getRange(rowIndex, t).setNumberFormat("@");
  }
  return rowIndex;
}

function findContractRow(sh, contractNo){
  if(!contractNo) return 0;
  var last = sh.getLastRow();
  if(last < 2) return 0;
  var values = sh.getRange(2, 2, last - 1, 1).getValues();   // B열 = 계약번호
  for(var i = 0; i < values.length; i++){
    if(str(values[i][0]) === contractNo) return i + 2;
  }
  return 0;
}

function assertNoPrivateData(settlementRow, data){
  var p = data.performer || {};
  var rrn = String(p.rrn || "").replace(/\D/g, "");
  var joined = settlementRow.join(" ");
  /* 하이픈이 있어도 잡히도록 숫자만 남긴 형태로 한 번 더 확인 */
  var digitsOnly = settlementRow.map(function(v){ return String(v == null ? "" : v).replace(/\D/g, ""); }).join("|");
  if(rrn.length >= 7 && (joined.indexOf(String(p.rrn)) !== -1 || digitsOnly.indexOf(rrn) !== -1)){
    throw new Error("정산용 시트에 주민등록번호가 들어갈 뻔해 저장을 중단했습니다.");
  }
  if(data.signature && joined.indexOf(String(data.signature).slice(0, 40)) !== -1){
    throw new Error("정산용 시트에 서명 이미지가 들어갈 뻔해 저장을 중단했습니다.");
  }
}

/* 서명 이미지: 보통은 셀에 그대로(Base64), 너무 길면 드라이브 PNG + 링크 */
function storeSignature(dataUrl, contractNo, name){
  if(!dataUrl) return "";
  var s = String(dataUrl);
  if(s.length <= CONFIG.MAX_CELL_CHARS) return s;
  try{
    var b64 = s.indexOf(",") >= 0 ? s.split(",")[1] : s;
    var blob = Utilities.newBlob(Utilities.base64Decode(b64), "image/png",
                                 str(contractNo || "계약서") + "_" + str(name || "연주자") + "_서명.png");
    var folder = getOrCreateFolder(CONFIG.SIGNATURE_FOLDER);
    var file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    return "파일 저장(용량 큼): " + file.getUrl();
  }catch(err){
    return "서명 이미지 용량 초과(" + s.length + "자) — 연주자가 저장한 PDF/JSON을 확인해 주세요.";
  }
}

function getOrCreateFolder(name){
  var it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

/* v1.8 — 팀 정보(팀명·팀원)를 시트에 넣을 한 줄 문구로 만든다.
   teamMembers 는 [{name, inst, label}] 배열(새 버전) 또는 문자열(옛 버전) 모두 받는다. */
function teamListText(list){
  if(!list) return "";
  if(typeof list === "string") return str(list);
  if(!Array.isArray(list)) return str(list);
  return list.filter(function(m){ return m && (str(m.name) || str(m.inst)); })
    .map(function(m){
      var inst = str(m.label) || str(m.inst) || "악기 미정";
      return inst + " " + str(m.name);
    }).join(", ");
}

/* v2.0 — 일정별 악기·수령 방식·연주료(팀원 수령은 0원)를 한 줄 요약으로 만든다.
   앱이 보내는 schedule[] 의 inst/instLabel, payMode, effectiveFee, origFee 를 그대로 읽는다. */
function scheduleSummary(schedule){
  if(!Array.isArray(schedule) || !schedule.length) return "";
  function money(n){
    n = num(n);
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  return schedule.map(function(s){
    var d = str(s.date);
    var dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
    var day = dm ? (+dm[2]) + "/" + (+dm[3]) : d;
    var inst = str(s.instLabel) || str(s.inst) || "악기 미정";
    var m = str(s.payMode);
    var payLabel = m === "member" ? "팀원 수령(0원)" : (m === "team" ? "팀 대표 일괄 수령" : "개인 수령");
    var eff = (s.effectiveFee != null) ? num(s.effectiveFee) : num(s.fee);
    var orig = (s.origFee != null) ? num(s.origFee) : num(s.fee);
    var out = day + " " + inst + " · " + payLabel + " · " + money(eff) + "원";
    if(m === "member") out += " (원 " + money(orig) + "원, 팀 대표 일괄 수령)";
    return out;
  }).join(" / ");
}

/* 프로필 사진의 MIME·확장자 정리 — jpg/png/webp/heic 등 받은 그대로 저장한다. */
function photoMimeExt(mime, origName){
  var map = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp",
              "image/heic": "heic", "image/heif": "heif", "image/gif": "gif", "image/bmp": "bmp",
              "image/tiff": "tiff", "image/avif": "avif" };
  mime = String(mime || "").toLowerCase();
  var m = String(origName || "").match(/\.([a-z0-9]{2,5})$/i);
  var nameExt = m ? m[1].toLowerCase() : "";
  var ext = map[mime] || nameExt || "jpg";
  if(nameExt && !map[mime]) ext = nameExt;
  var outMime = map[mime] ? mime : ("image/" + (ext === "jpg" ? "jpeg" : ext));
  return { ext: ext, mime: outMime };
}

/* v1.7 — 신규 연주자 프로필 사진: 드라이브 폴더에 저장하고 URL을 시트에 남긴다.
   v1.8 — 받은 mimeType·확장자(jpg/png/webp/heic…) 그대로 저장(원본 화질 유지). */
function storeProfilePhoto(dataUrl, origName, name, instrument, month, contractNo){
  if(!dataUrl) return "";
  try{
    var s = String(dataUrl);
    var m = s.match(/^data:([^;,]+)[;,]base64,/i);
    var mime = m ? m[1] : "";
    var info = photoMimeExt(mime, origName);
    var b64 = s.indexOf(",") >= 0 ? s.split(",")[1] : s;
    var ym = str(month).replace(/[^0-9]/g, "").slice(0, 6);
    var fname = safeName(name || "연주자") + "_" + safeName(instrument || "악기") + "_" +
                (ym || "000000") + "." + info.ext;
    var blob = Utilities.newBlob(Utilities.base64Decode(b64), info.mime, fname);
    var folder = getOrCreateFolder(CONFIG.PROFILE_FOLDER);
    var file = folder.createFile(blob);
    try{ file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); }catch(ignore){}
    return file.getUrl();
  }catch(err){
    return "사진 저장 실패: " + String(err && err.message ? err.message : err);
  }
}

function safeName(v){
  return str(v).replace(/[\\/:*?"<>|\s]/g, "") || "무제";
}

/* ============================================================================
   4) 처음 한 번(또는 헤더를 날렸을 때) 실행하는 정리 함수
      Apps Script 편집기에서 setup 을 선택해 실행 → 시트 헤더·서식·열 너비를 다시 맞춥니다.
      저장된 데이터 줄은 지우지 않습니다.
   ============================================================================ */
function setup(){
  [[CONFIG.ORIGINAL_ID, HEADERS_ORIGINAL, TEXT_COLS_ORIGINAL, MONEY_COLS_ORIGINAL],
   [CONFIG.SETTLEMENT_ID, HEADERS_SETTLEMENT, TEXT_COLS_SETTLEMENT, MONEY_COLS_SETTLEMENT]]
  .forEach(function(spec){
    var ss = SpreadsheetApp.openById(spec[0]);
    var sh = ss.getSheetByName(CONFIG.SHEET_NAME) || ss.insertSheet(CONFIG.SHEET_NAME);
    var headers = spec[1];
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight("bold").setVerticalAlignment("middle").setHorizontalAlignment("center").setWrap(true);
    sh.getRange(1, 1, 1, headers.length).setBackground("#7d2b3f").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    for(var i = 0; i < spec[2].length; i++) sh.getRange(2, spec[2][i], sh.getMaxRows() - 1, 1).setNumberFormat("@");
    for(var k = 0; k < spec[3].length; k++) sh.getRange(2, spec[3][k], sh.getMaxRows() - 1, 1).setNumberFormat("#,##0");
  });
  /* v3.0 — 원본 시트 안에 본인 확인 코드 탭('계약 코드 발급')을 만든다.
     이미 있으면 헤더·서식만 다시 맞추고 발급된 코드 줄은 지우지 않는다. */
  var ssOrig = SpreadsheetApp.openById(CONFIG.ORIGINAL_ID);
  var codeSh = ssOrig.getSheetByName(CONFIG.CODE_SHEET_NAME) || ssOrig.insertSheet(CONFIG.CODE_SHEET_NAME);
  writeCodeHeaders(codeSh);
  SpreadsheetApp.getActive();   // (원본 시트에 붙여 둔 경우 바로 그 시트가 열린 상태로 남도록)
}

/* ============================================================================
   5) 작은 도구들
   ============================================================================ */
function respond(obj){
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function str(v){
  return (v == null) ? "" : String(v).trim();
}

function num(v){
  var n = Number(String(v == null ? 0 : v).replace(/[^0-9.\-]/g, ""));
  return isNaN(n) ? 0 : Math.round(n);
}

function isYes(v){
  if(v === true) return "동의";
  var s = String(v == null ? "" : v).toLowerCase();
  if(s === "true" || s === "agree" || s === "동의" || s === "y" || s === "yes") return "동의";
  if(s === "disagree" || s === "미동의" || s === "n" || s === "no") return "미동의";
  return v ? "동의" : "미동의";
}

function formatKst(value){
  var d = (value instanceof Date) ? value : new Date(value);
  if(isNaN(d.getTime())) d = new Date();
  return Utilities.formatDate(d, CONFIG.TIMEZONE, "yyyy-MM-dd HH:mm:ss");
}

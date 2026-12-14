import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js';
import {getAuth,onAuthStateChanged,setPersistence,browserLocalPersistence,signInWithEmailAndPassword,signOut} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js';
import {getFirestore,doc,collection,getDocFromServer,getDocsFromServer,runTransaction,serverTimestamp} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js';

const config={apiKey:"AIzaSyApeefuSiVDDt2u_hw9T3ta8GWBiH4v03U",authDomain:"hidden-world-db3d3.firebaseapp.com",projectId:"hidden-world-db3d3",storageBucket:"hidden-world-db3d3.firebasestorage.app",messagingSenderId:"979878691979",appId:"1:979878691979:web:e1b06783367df3fbfb408e"};
const allowedUid="t0hYUni5LKPE5IfvM0hmVjJ4krm1";
const metaKey="hidden-world-cloud-v1";
const MAX_BYTES=750000;
const encoder=new TextEncoder();
async function hash(payload){
 const bytes=await crypto.subtle.digest("SHA-256",encoder.encode(payload));
 return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
}
export function decideSync(local,remote,meta){
 if(remote&&local.payload===remote.payload)return "equal";
 if(!remote)return "choice";
 if(!meta||remote.rev<meta.remoteRev)return "choice";
 if(local.rev<meta.localRev)return "download";
 if(local.rev===meta.localRev&&local.hash!==meta.hash)return "choice";
 if(local.hash===meta.hash)return "download";
 if(local.rev>meta.localRev&&remote.rev===meta.remoteRev)return "upload";
 return "choice";
}
function getMeta(){
 try{const m=JSON.parse(localStorage.getItem(metaKey)||"null");return m&&m.uid===allowedUid&&Number.isSafeInteger(m.remoteRev)&&m.remoteRev>0&&Number.isSafeInteger(m.localRev)&&m.localRev>0&&typeof m.hash==="string"?m:null}catch{return null}
}
function putMeta(local,rev){
 localStorage.setItem(metaKey,JSON.stringify({uid:allowedUid,remoteRev:rev,localRev:local.rev,hash:local.hash}));
}
function sameLocal(a,b){return a.rev===b.rev&&a.payload===b.payload}
function sameRemote(a,b){return (!a&&!b)||!!a&&!!b&&a.rev===b.rev&&a.payload===b.payload}
function checkPayload(payload,game){
 if(typeof payload!=="string"||encoder.encode(payload).length>MAX_BYTES)throw Object.assign(new Error("Invalid or oversized save"),{code:"save-size"});
 const data=JSON.parse(payload);if(!game.valid(data))throw Object.assign(new Error("Invalid save"),{code:"save-invalid"});return data;
}
function errorText(e){
 let c=e?.code||"";
 if(c==="permission-denied")return "클라우드 권한을 확인해 주세요. Firestore 규칙이 게시되었는지 확인하세요.";
 if(c.startsWith("auth/"))return c==="auth/network-request-failed"?"인터넷 연결을 확인해 주세요.":"로그인할 수 없어요. 등록한 이메일과 비밀번호를 확인해 주세요.";
 if(c==="cloud-conflict")return "저장 중 최신 기록이 변경되었어요. 다시 확인해 주세요.";
 if(c==="save-size")return "저장 데이터 크기 한도를 초과했어요. 기기 기록은 유지됩니다.";
 if(c==="save-invalid")return "클라우드 기록의 형식이 올바르지 않아요. 기존 기록은 변경하지 않았어요.";
 return "연결 또는 저장에 문제가 있어요. 기기 기록은 그대로 유지됩니다.";
}
export function startCloud(game){
 const app=initializeApp(config),auth=getAuth(app),db=getFirestore(app);
 const current=doc(db,"players",allowedUid,"save","current");
 const archives=collection(db,"players",allowedUid,"history");
 let authorized=false,authReady=false,busy=false,timer=null,choice=null,history=null,closed=false;
 let label="클라우드 연결 전",detail="부모 계정으로 연결하면 자동으로 저장합니다.";
 const modal=document.createElement("dialog");modal.className="cloudModal";modal.setAttribute("aria-label","클라우드 저장");document.body.append(modal);
 const add=(p,tag,value,fn)=>{const e=document.createElement(tag);if(value!==undefined)e.textContent=value;if(fn)e.onclick=fn;p.append(e);return e};
 const button=(p,title,fn,disabled=false)=>{let b=add(p,"button",title,fn);b.disabled=disabled;return b};
 const status=(a,b="")=>{label=a;detail=b;game.status(a,b);if(modal.open)paint()};
 const displayTime=t=>t?new Date(t).toLocaleString("ko-KR"):"시간 확인 중";
 function record(snapshot){
  if(!snapshot.exists())return null;
  const d=snapshot.data();if(!Number.isSafeInteger(d.rev)||d.rev<1)throw Object.assign(new Error("Invalid revision"),{code:"save-invalid"});
  const data=checkPayload(d.payload,game);
  return {rev:d.rev,payload:d.payload,time:d.savedAt?.toMillis?.()||0,data};
 }
 async function readRemote(){return record(await getDocFromServer(current))}
 async function localSnapshot(){let v=game.snapshot();checkPayload(v.payload,game);return {...v,hash:await hash(v.payload)}}
 async function commit(local,expected){
  if(!authorized||auth.currentUser?.uid!==allowedUid)throw Error("Not authenticated");
  checkPayload(local.payload,game);
  const rev=(expected?.rev||0)+1;
  await runTransaction(db,async tx=>{
   const actual=record(await tx.get(current));
   if(!sameRemote(actual,expected))throw Object.assign(new Error("Cloud revision changed"),{code:"cloud-conflict"});
   const data={rev,payload:local.payload,savedAt:serverTimestamp()};
   tx.set(current,data);tx.set(doc(archives,String(rev%30)),data);
  });
  return rev;
 }
 async function ack(local,rev){
  putMeta(local,rev);choice=null;
  status("클라우드 저장 완료","저장 확인: "+displayTime(Date.now())+" · 기록 #"+rev);
  if(!sameLocal(game.snapshot(),local))schedule(300);
 }
 async function download(local,remote){
  if(!sameLocal(game.snapshot(),local)){schedule(300);return}
  const applied=game.apply(remote.data);
  const check={...applied,hash:await hash(applied.payload)};
  try{putMeta(check,remote.rev);choice=null;status("클라우드 복구 완료","클라우드 기록을 이 기기에 복구했습니다.");}
  finally{game.reload()}
 }
 function schedule(delay=500){
  if(!authorized)return;
  clearTimeout(timer);timer=setTimeout(()=>{timer=null;sync()},delay);
 }
 async function guarded(fn){
  if(busy||closed)return;
  busy=true;
  try{await fn()}catch(e){console.warn("Cloud operation failed",e?.code||e?.name);status("클라우드 저장 대기",errorText(e));if(e?.code==="cloud-conflict")schedule(800)}
  finally{busy=false;if(modal.open)paint()}
 }
 async function sync(){
  if(!authorized||busy||closed)return;
  if(!navigator.onLine){status("오프라인 · 기기 저장","연결되면 다시 자동 저장합니다.");return}
  await guarded(async()=>{
   status("클라우드 확인 중","기기와 클라우드의 최신 기록을 비교합니다.");
   const local=await localSnapshot(),remote=await readRemote(),meta=getMeta();
   if(!sameLocal(game.snapshot(),local)){schedule(300);return}
   const action=decideSync(local,remote,meta);
   if(action==="equal"){await ack(local,remote.rev);return}
   if(action==="download"){await download(local,remote);return}
   if(action==="upload"){status("클라우드 저장 중","이 기기의 새 기록을 저장합니다.");await ack(local,await commit(local,remote));return}
   choice={local,remote};
   status(remote?"클라우드 기록 선택 필요":"첫 클라우드 저장 필요",remote?"기기와 클라우드 기록이 달라 자동 덮어쓰기를 중단했어요. 부모 모드에서 선택해 주세요.":"부모 모드에서 현재 기기의 기록을 확인하고 첫 저장을 승인해 주세요.");
  });
 }
 async function choose(useRemote){
  if(!game.canManage()||!choice||busy)return;
  const c=choice;
  if(!confirm(useRemote?"클라우드 기록을 이 기기에 복구할까요? 현재 기기 기록은 먼저 백업됩니다.":c.remote?"현재 기기 기록을 클라우드에 새 버전으로 저장할까요? 이전 클라우드 기록은 백업에 남습니다.":"현재 아이패드 기록을 클라우드에 처음 저장할까요?"))return;
  await guarded(async()=>{
   const local=await localSnapshot(),remote=await readRemote();
   if(!sameLocal(local,c.local)||!sameRemote(remote,c.remote)){choice={local,remote};status("기록 다시 확인","선택한 기록이 바뀌었어요. 비교한 뒤 다시 선택해 주세요.");return}
   status("클라우드 저장 중","기록을 안전하게 반영합니다.");
   if(useRemote){if(!remote)throw Error("Missing remote");await download(local,remote)}
   else await ack(local,await commit(local,remote));
  });
 }
 async function loadHistory(){
  if(!game.canManage()||!authorized)return;
  await guarded(async()=>{const data=await getDocsFromServer(archives);history=data.docs.map(record).filter(Boolean).sort((a,b)=>b.rev-a.rev).slice(0,30);});
 }
 async function restoreHistory(r){
  if(!game.canManage()||!authorized||busy||!confirm("이 클라우드 백업으로 복구할까요? 현재 기기 및 클라우드 기록은 이전 백업으로 남습니다."))return;
  await guarded(async()=>{
   const local=await localSnapshot(),remote=await readRemote();
   if(!sameLocal(game.snapshot(),local))throw Object.assign(new Error("Local changed"),{code:"cloud-conflict"});
   // Commit the selected backup as a newer cloud revision, never lower the revision.
   const restored={payload:r.payload,rev:local.rev,hash:await hash(r.payload)};
   const newRev=await commit(restored,remote);
   if(!sameLocal(game.snapshot(),local)){choice={local:await localSnapshot(),remote:await readRemote()};status("기록 다시 확인","클라우드 복구 중 기기 기록이 바뀌었어요. 직접 선택해 주세요.");return}
   await download(local,{...r,rev:newRev});
  });
 }
 async function login(email,password){
  if(!game.canManage()||!email||!password||busy)return;
  await guarded(async()=>{
   status("로그인 중","부모 계정을 확인합니다.");
   await setPersistence(auth,browserLocalPersistence);
   const result=await signInWithEmailAndPassword(auth,email,password);
   if(result.user.uid!==allowedUid){await signOut(auth);status("허용되지 않은 계정","등록한 부모 계정으로 로그인해 주세요.");return}
   authorized=true;choice=null;history=null;schedule(50);
  });
 }
 async function disconnect(){
  if(!game.canManage()||busy||!confirm("클라우드 연결을 해제할까요? 기기와 클라우드의 기존 데이터는 삭제하지 않습니다."))return;
  await guarded(async()=>{await signOut(auth);authorized=false;choice=null;history=null;clearTimeout(timer);localStorage.removeItem(metaKey);status("클라우드 연결 전","기기 기록과 클라우드 기록은 유지됩니다.")});
 }
 function summary(p,title,x){
  let line=add(p,"article","");add(line,"strong",title);add(line,"p",game.describe(x.data||JSON.parse(x.payload)));if(x.rev)add(line,"small",x.time?displayTime(x.time)+" · 기록 #"+x.rev:"기록 #"+x.rev);return line;
 }
 function paint(){
  if(!modal.open)return;
  modal.replaceChildren();add(modal,"h3","클라우드 저장");add(modal,"strong",label);if(detail)add(modal,"p",detail);
  if(!game.canManage()){button(modal,"닫기",()=>modal.close());return}
  if(!authReady){add(modal,"small","로그인 상태 확인 중…");}
  else if(!authorized){
   const form=add(modal,"form");form.className="cloudLogin";
   const email=add(form,"input"),pw=add(form,"input");email.type="email";email.placeholder="부모 계정 이메일";email.autocomplete="username";email.required=true;pw.type="password";pw.placeholder="비밀번호";pw.autocomplete="current-password";pw.required=true;
   const b=add(form,"button","로그인");b.type="submit";b.disabled=busy;
   form.onsubmit=e=>{e.preventDefault();const address=email.value.trim(),secret=pw.value;pw.value="";login(address,secret)};
  }else{
   if(choice){
    summary(modal,"현재 아이패드 기록",choice.local);
    if(choice.remote)summary(modal,"클라우드 기록",choice.remote);
    button(modal,choice.remote?"아이패드 기록을 클라우드에 저장":"현재 기록을 처음 저장",()=>choose(false),busy);
    if(choice.remote)button(modal,"클라우드 기록을 이 기기에 복구",()=>choose(true),busy);
   }
   button(modal,"지금 동기화",()=>sync(),busy);
   button(modal,"클라우드 백업 보기",()=>loadHistory(),busy);
   if(history){let area=add(modal,"div");area.className="cloudHistory";if(!history.length)add(area,"p","아직 클라우드 백업이 없어요.");for(const item of history){let row=summary(area,"백업 #"+item.rev,item);button(row,"이 기록 복구",()=>restoreHistory(item),busy)}}
   button(modal,"클라우드 연결 해제",()=>disconnect(),busy);
  }
  button(modal,"닫기",()=>modal.close());
 }
 onAuthStateChanged(auth,user=>{
  authReady=true;authorized=user?.uid===allowedUid;
  if(user&&!authorized){signOut(auth).catch(()=>{});status("허용되지 않은 계정","등록한 부모 계정만 연결할 수 있어요.");return}
  if(authorized){status("클라우드 연결 중","최신 저장 기록을 확인합니다.");schedule(150)}
  else {choice=null;history=null;clearTimeout(timer);status("클라우드 연결 전","부모 계정으로 연결하면 자동 백업합니다.")}
 },()=>{authReady=true;authorized=false;status("클라우드 연결 실패","기기의 저장 기록은 유지됩니다.")});
 window.addEventListener("online",()=>schedule(0));window.addEventListener("focus",()=>schedule(100));document.addEventListener("visibilitychange",()=>schedule(document.hidden?0:100));
 setInterval(()=>{if(!document.hidden&&authorized)schedule(0)},60000);
 return {
  changed(){if(!authorized)return;if(!busy)game.status("클라우드 저장 대기","기기 저장 완료 · 동기화 예정");schedule(450)},
  show(){if(!game.canManage())return;if(!modal.open)modal.showModal();paint();if(authorized&&!choice)schedule(0)},
  linked(){return authorized||!!getMeta()}
 };
}
